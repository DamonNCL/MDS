#!/usr/bin/env node
/**
 * Shopify accessibility scanner — rendered-surface pass (WCAG 2.1 AA).
 *
 * Per URL, per viewport:
 *   1. axe-core, WCAG 2.0/2.1 Level A + AA rules only (no best-practice noise)
 *   2. Contrast failures with computed fg/bg/ratio, so a colour approval list
 *      carries real numbers instead of "some text is too light"
 *   3. Keyboard traversal — tab order, visible focus indicator, unnamed controls
 *   4. Structural signatures — skip link, lang, single h1, landmarks, duplicate
 *      ids, redundant links, alt coverage. These are the regression tripwires:
 *      once a store is remediated, these are what catch a fix being lost.
 *
 * Storefronts are usually behind a CDN/WAF that rate-limits. Hence: a real UA,
 * one browser context reused for the whole run, paced navigation, and backoff.
 *
 * Usage:
 *   node scan.mjs --out ../baseline/2026-01-01 --pace 30
 *   node scan.mjs --out /tmp/probe --only home,cart --desktop-only
 *   node scan.mjs --out ... --origin https://example.com
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const AXE_SOURCE = readFileSync(resolve(HERE, 'node_modules/axe-core/axe.min.js'), 'utf8');

const VIEWPORTS = {
  desktop: { width: 1280, height: 900 },
  mobile: { width: 390, height: 844 },
};

// A real Chrome UA. Playwright's default headless UA trips bot detection.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Between navigations. Counter-intuitively, a SLOWER steady pace finishes sooner
// than a fast one: staying under the rate limit avoids the backoff cascade that
// a throttled page pays. Measured on a real store: pace 5s ~= 2 min/page with
// pages lost outright; pace 30s ~= 60s/page with none lost. Override with --pace.
let PACE_MS = 30000;
const NAV_TIMEOUT = 45000;
const MAX_TABS = 250;
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [10000, 30000, 75000]; // on 429 / 503 / bot challenge

// Filename/alt patterns suggesting an IMAGE OF TEXT (WCAG 1.4.5) — spec tables,
// nutrition or ingredient panels, price lists, certificates, text infographics.
// These cannot be read by a screen reader and are a common, high-risk failure.
// Tune for your catalogue.
const IMAGE_OF_TEXT_PATTERN =
  /nutrition.?facts|ingredient|spec(ification)?s?.?(table|sheet|chart)|size.?(chart|guide)|price.?list|certificate|infographic|comparison.?(table|chart)|label.?panel|instructions/i;

function args() {
  const a = process.argv.slice(2);
  const get = (flag, def = null) => {
    const i = a.indexOf(flag);
    return i === -1 ? def : a[i + 1];
  };
  return {
    out: get('--out'),
    only: get('--only'),
    desktopOnly: a.includes('--desktop-only'),
    urlsFile: get('--urls', resolve(HERE, 'urls.json')),
    origin: get('--origin'),
    pace: get('--pace'),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Written after every page so an interrupted run is still usable. */
function writeSummary(out, started, cfg, targets, viewports, pages, complete) {
  const expected = targets.length * viewports.length;
  writeFileSync(
    join(out, '_summary.json'),
    JSON.stringify(
      {
        scannedAt: started,
        finishedAt: complete ? new Date().toISOString() : null,
        complete,
        expectedPageViews: expected,
        scannedPageViews: pages.length,
        // An incomplete run is NOT a clean run. Downstream tooling must surface
        // this rather than treating absent pages as absent problems.
        partialWarning: complete ? null : `INCOMPLETE: ${pages.length} of ${expected} page-views scanned. Unscanned pages are UNKNOWN, not clean.`,
        origin: cfg.origin,
        urlCount: targets.length,
        viewports,
        wcagTags: WCAG_TAGS,
        pages,
      },
      null,
      1
    )
  );
}

/** Bot-challenge interstitials are served as HTML 200s. Sniff for them. */
async function looksChallenged(page) {
  try {
    const t = await page.title();
    if (/just a moment|attention required|checking your browser|verify you are human/i.test(t)) return true;
    return await page.evaluate(
      () => !!document.querySelector('#challenge-running, #cf-challenge-running, [data-translate="checking_browser"]')
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * In-page probes. These run in the browser, so they must be
 * self-contained — no closure over Node scope.
 * ------------------------------------------------------------------ */

const probeSignatures = (imageOfTextSource) => {
  const IMAGE_OF_TEXT = new RegExp(imageOfTextSource, 'i');
  const q = (s) => Array.from(document.querySelectorAll(s));
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };

  // Skip link: an in-page anchor near the top of the tab order pointing at main.
  const main = document.querySelector('main, #MainContent, [role="main"]');
  const mainId = main?.id || null;
  const skipLink = q('a[href^="#"]').slice(0, 5).find((a) => {
    const href = a.getAttribute('href').slice(1);
    return href && (href === mainId || /main|content/i.test(href));
  });

  // Nav disclosure buttons. A common failure is submenus that open on focus;
  // the fix is a real <button aria-expanded>. Counting them detects the fix
  // being lost later.
  const navDisclosures = q('nav button[aria-expanded], header button[aria-expanded]').length;

  const iframes = q('iframe');
  const untitledIframes = iframes.filter(
    (f) => !f.getAttribute('title')?.trim() && !f.getAttribute('aria-label')?.trim() && f.getAttribute('aria-hidden') !== 'true'
  ).length;

  const positiveTabindex = q('[tabindex]').filter((el) => Number(el.getAttribute('tabindex')) > 0).length;

  // Duplicate ids (WCAG 4.1.1).
  //
  // Must use getAttribute('id'), never the .id property. On a <form>, DOM named
  // property access returns a CHILD CONTROL named "id" instead of the attribute
  // — and Shopify cart line-item forms contain <input name="id">. Using .id
  // stringifies those to "[object HTMLInputElement]" and reports a phantom
  // duplicate id on every cart page. This bit us; don't repeat it.
  const idCounts = {};
  for (const el of q('[id]')) {
    const id = el.getAttribute('id');
    if (!id) continue;
    idCounts[id] = (idCounts[id] || 0) + 1;
  }
  const duplicateIds = Object.entries(idCounts).filter(([, n]) => n > 1).map(([id, n]) => ({ id, count: n }));

  // Redundant links (SC 2.4.4): the same href reachable twice by keyboard inside
  // one card — typically an image link plus a title link. Links already removed
  // from the tab order are excluded.
  //
  // Only INNERMOST card containers are counted. Counting every card-like
  // ancestor multiplies one pair by its nesting depth — this read 101 on a
  // homepage whose true value was 11.
  const CARD_SEL = '[class*="card"], li, article';
  const innermostCards = q(CARD_SEL).filter((c) => !c.querySelector(CARD_SEL));
  let redundantCardLinks = 0;
  const redundantCardLinkSamples = [];
  for (const card of innermostCards) {
    const links = Array.from(card.querySelectorAll('a[href]')).filter(
      (a) => a.getAttribute('tabindex') !== '-1' && a.getAttribute('aria-hidden') !== 'true' && !a.closest('[aria-hidden="true"]')
    );
    const byHref = {};
    for (const a of links) byHref[a.getAttribute('href')] = (byHref[a.getAttribute('href')] || 0) + 1;
    for (const [href, n] of Object.entries(byHref)) {
      if (n <= 1) continue;
      redundantCardLinks++;
      if (redundantCardLinkSamples.length < 8) {
        redundantCardLinkSamples.push({
          href: href.slice(0, 70),
          count: n,
          container: card.tagName.toLowerCase() + '.' + (card.className || '').toString().split(/\s+/).slice(0, 2).join('.'),
          names: Array.from(card.querySelectorAll(`a[href="${CSS.escape(href)}"]`)).map((a) =>
            (a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 40)
          ),
        });
      }
    }
  }

  const headings = q('h1,h2,h3,h4,h5,h6').filter(visible).map((h) => ({
    level: Number(h.tagName[1]),
    text: (h.textContent || '').trim().slice(0, 80),
  }));
  let headingSkips = 0;
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level - headings[i - 1].level > 1) headingSkips++;
  }

  // Images of text (SC 1.4.5) cannot be detected with certainty from the DOM.
  // What IS detectable is the filename/alt signature of the usual offenders.
  // Treat as candidates for human review, not confirmed failures.
  const imageOfTextSuspects = q('img')
    .filter((i) => IMAGE_OF_TEXT.test((i.getAttribute('src') || '') + ' ' + (i.getAttribute('alt') || '')))
    .map((i) => ({ src: (i.getAttribute('src') || '').split('?')[0].slice(-90), alt: i.getAttribute('alt') || '' }));

  return {
    skipLink: !!skipLink,
    skipLinkTarget: skipLink?.getAttribute('href') || null,
    lang: document.documentElement.getAttribute('lang') || null,
    landmarks: {
      header: q('header, [role="banner"]').length,
      nav: q('nav, [role="navigation"]').length,
      main: q('main, [role="main"]').length,
      footer: q('footer, [role="contentinfo"]').length,
    },
    navUnlabelled: q('nav').filter((n) => !n.getAttribute('aria-label') && !n.getAttribute('aria-labelledby')).length,
    navDisclosures,
    h1Count: q('h1').filter(visible).length,
    h1Text: q('h1').filter(visible).map((h) => (h.textContent || '').trim().slice(0, 80)),
    headingSkips,
    headingOutline: headings,
    iframeCount: iframes.length,
    untitledIframes,
    positiveTabindex,
    duplicateIds,
    redundantCardLinks,
    redundantCardLinkSamples,
    imageOfTextSuspects,
    imgMissingAlt: q('img').filter((i) => !i.hasAttribute('alt')).length,
    imgJunkAlt: q('img')
      .filter((i) => /^(alt image|image|img|photo|picture|untitled|dsc[_-]?\d|\d+\.(jpg|png|webp))$/i.test((i.getAttribute('alt') || '').trim()))
      .map((i) => ({ alt: i.getAttribute('alt'), src: (i.getAttribute('src') || '').split('?')[0].slice(-70) })),
    emptyLinks: q('a[href]').filter(visible).filter((a) => {
      const name = (a.getAttribute('aria-label') || a.textContent || '').trim();
      const imgAlt = Array.from(a.querySelectorAll('img')).map((i) => i.getAttribute('alt') || '').join('').trim();
      return !name && !imgAlt && !a.querySelector('svg title');
    }).length,
    inputsUnlabelled: q('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')
      .filter(visible)
      .filter((el) => {
        if (el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby')) return false;
        if (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) return false;
        return !el.closest('label');
      }).length,
  };
};

const probeKeyboardStep = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect();

  // Cycle detection keys on the DOM node itself, not the accessible name.
  // Repeated link text (the same menu label in two menus) is normal and must
  // not read as the tab order having wrapped — that truncated one traversal at
  // 31 stops on a page with 120.
  const revisited = el.hasAttribute('data-a11y-seen');
  el.setAttribute('data-a11y-seen', '1');

  // SC 2.4.7 is "is there a visible change on focus", not "is there an outline".
  // Many themes indicate focus on form fields via border or box-shadow, so an
  // outline-only test produced 39 false failures on a single page. Snapshot
  // every property a design might use, focused vs resting, and diff them.
  const snap = (node) => {
    const cs = getComputedStyle(node);
    return {
      outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth,
      outlineColor: cs.outlineColor, outlineOffset: cs.outlineOffset,
      boxShadow: cs.boxShadow,
      borderColor: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor].join(','),
      borderWidth: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(','),
      backgroundColor: cs.backgroundColor, color: cs.color,
      textDecoration: cs.textDecorationLine,
    };
  };

  const focused = snap(el);
  let resting = null;
  try {
    el.blur();
    resting = snap(el);
    el.focus({ preventScroll: true });
  } catch { /* some app widgets refuse blur; fall through with resting=null */ }

  const changed = resting ? Object.keys(focused).filter((k) => focused[k] !== resting[k]) : [];
  const hasOutline = focused.outlineStyle !== 'none' && parseFloat(focused.outlineWidth) > 0;
  const hasShadow = !!focused.boxShadow && focused.boxShadow !== 'none';

  return {
    revisited,
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || null,
    type: el.getAttribute('type') || null,
    // Accessible name must include descendant img alt and svg title.
    //
    // Each candidate is trimmed BEFORE the fallback test. A plain `a || b` chain
    // picks whitespace-only textContent (which IS truthy) and then trims it to
    // "", so the img alt is never consulted. That reported every image-only
    // control — including the site logo, on every page — as unnamed. This was
    // the single most misleading bug in this scanner's history.
    name: [
      el.getAttribute('aria-label'),
      el.textContent,
      Array.from(el.querySelectorAll('img[alt]')).map((i) => i.getAttribute('alt')).join(' '),
      el.querySelector('svg title')?.textContent,
      el.getAttribute('title'),
    ].map((v) => (v || '').trim()).find((v) => v.length > 0)?.slice(0, 60) || '',
    href: el.getAttribute('href')?.slice(0, 60) || null,
    offscreen: r.width === 0 && r.height === 0,
    inViewport: r.top >= -2 && r.top < window.innerHeight,
    focusVisible: hasOutline || hasShadow || changed.length > 0,
    indicatedBy: hasOutline ? 'outline' : hasShadow ? 'box-shadow' : changed.length ? changed.join('+') : 'NONE',
    restingReadable: resting !== null,
    outline: `${focused.outlineStyle} ${focused.outlineWidth} ${focused.outlineColor}`,
  };
};

/* ------------------------------------------------------------------ */

async function scanOne(context, target, origin, viewportName) {
  const page = await context.newPage();
  await page.setViewportSize(VIEWPORTS[viewportName]);
  const url = origin + target.path;
  const result = { slug: target.slug, template: target.template, viewport: viewportName, url };

  try {
    // Storefront CDNs rate-limit (429) and challenge. Back off hard rather than
    // pressing on: a 429 recorded as a finding is a false regression, which is
    // worse than a slow scan.
    let resp = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let navError = null;
      try {
        resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      } catch (e) {
        navError = String(e.message || e).slice(0, 120);
      }
      const status = navError ? 0 : (resp?.status() ?? 0);
      const challenged = navError ? false : await looksChallenged(page);
      if (!navError && !challenged && status !== 429 && status !== 503) break;

      result.retries = (result.retries || []);
      result.retries.push({ attempt, status, challenged, navError });
      if (attempt === MAX_ATTEMPTS) break;
      const backoff = BACKOFF_MS[attempt - 1] + Math.floor(Math.random() * 3000);
      console.log(`    ${target.slug}.${viewportName}: ${challenged ? 'challenge' : status || navError} — backing off ${Math.round(backoff / 1000)}s`);
      await sleep(backoff);
    }
    result.status = resp?.status() ?? 0;
    if (result.status === 429 || result.status === 503) result.blocked = true;
    result.finalUrl = page.url();

    // Let lazy sections and app embeds settle. networkidle often never fires on
    // a storefront (marketing/review apps hold connections open), so time-box it.
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await sleep(1200);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    await sleep(900);
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await sleep(400);

    // ---- axe ----
    // Some hosted pages (e.g. Shopify's customer-accounts flow) ship a CSP that
    // forbids inline script, so axe cannot be injected. That must not abort the
    // page: the structural and keyboard probes still work. Record the gap
    // explicitly rather than letting the page look clean.
    try {
      await page.addScriptTag({ content: AXE_SOURCE });
    } catch (e) {
      result.axeBlocked = true;
      result.axeBlockedReason = /Content Security Policy|violates/i.test(String(e.message))
        ? 'page CSP forbids inline script — axe could not run (NOT a clean result)'
        : String(e.message || e).slice(0, 160);
    }
    const axe = result.axeBlocked ? { violations: [] } : await page.evaluate(async (tags) => {
      const r = await window.axe.run(document, {
        runOnly: { type: 'tag', values: tags },
        resultTypes: ['violations'],
      });
      return {
        violations: r.violations.map((v) => ({
          id: v.id, impact: v.impact, help: v.help,
          wcag: v.tags.filter((t) => /^wcag/.test(t)),
          nodeCount: v.nodes.length,
          nodes: v.nodes.slice(0, 12).map((n) => ({
            target: n.target.join(' '),
            html: (n.html || '').slice(0, 220),
            contrast: n.any?.[0]?.data?.contrastRatio
              ? {
                  ratio: n.any[0].data.contrastRatio, fg: n.any[0].data.fgColor,
                  bg: n.any[0].data.bgColor, fontSize: n.any[0].data.fontSize,
                  fontWeight: n.any[0].data.fontWeight, expected: n.any[0].data.expectedContrastRatio,
                }
              : undefined,
          })),
        })),
      };
    }, WCAG_TAGS);

    // null, not 0, when axe never ran — 0 would read as "no violations found".
    result.violationRules = result.axeBlocked ? null : axe.violations.length;
    result.critNodes = result.axeBlocked ? null : axe.violations.filter((v) => v.impact === 'critical').reduce((s, v) => s + v.nodeCount, 0);
    result.seriousNodes = result.axeBlocked ? null : axe.violations.filter((v) => v.impact === 'serious').reduce((s, v) => s + v.nodeCount, 0);
    result.byRule = result.axeBlocked ? null : Object.fromEntries(axe.violations.map((v) => [v.id, v.nodeCount]));
    result.violations = axe.violations;

    result.contrastFailures = (axe.violations.find((v) => v.id === 'color-contrast')?.nodes || [])
      .filter((n) => n.contrast)
      .map((n) => ({ target: n.target, html: n.html.slice(0, 120), ...n.contrast }));

    // ---- structure ----
    result.signatures = await page.evaluate(probeSignatures, IMAGE_OF_TEXT_PATTERN.source);

    // ---- keyboard traversal (desktop only; same DOM, and it is slow) ----
    if (viewportName === 'desktop') {
      const steps = [];
      let wrapped = false;
      await page.evaluate(() => (document.activeElement || document.body).blur?.());
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        document.querySelectorAll('[data-a11y-seen]').forEach((e) => e.removeAttribute('data-a11y-seen'));
      });
      for (let i = 0; i < MAX_TABS; i++) {
        await page.keyboard.press('Tab');
        const step = await page.evaluate(probeKeyboardStep).catch(() => null);
        if (!step) break;
        if (step.revisited) { wrapped = true; break; }
        steps.push(step);
      }
      await page.evaluate(() => document.querySelectorAll('[data-a11y-seen]').forEach((e) => e.removeAttribute('data-a11y-seen'))).catch(() => {});

      result.keyboard = {
        stops: steps.length,
        cycledBackToStart: wrapped,
        hitCeiling: steps.length >= MAX_TABS,
        noVisibleFocus: steps.filter((s) => !s.focusVisible && !s.offscreen).length,
        noVisibleFocusSamples: steps.filter((s) => !s.focusVisible && !s.offscreen).slice(0, 10)
          .map((s) => ({ tag: s.tag, role: s.role, name: s.name, outline: s.outline })),
        focusedOffscreen: steps.filter((s) => s.offscreen).length,
        // Unnamed controls (SC 4.1.2). Form fields excluded — their labelling is
        // checked by inputsUnlabelled/axe, and textContent is the wrong source.
        unnamedStops: steps.filter((s) => !s.name && !['input', 'select', 'textarea'].includes(s.tag)).length,
        unnamedStopSamples: steps.filter((s) => !s.name && !['input', 'select', 'textarea'].includes(s.tag))
          .slice(0, 10).map((s) => ({ tag: s.tag, role: s.role, href: s.href })),
        indicatedBy: steps.reduce((acc, s) => { acc[s.indicatedBy] = (acc[s.indicatedBy] || 0) + 1; return acc; }, {}),
        firstStop: steps[0] || null,
        trail: steps,
      };
    }
  } catch (err) {
    result.error = String(err.message || err).slice(0, 300);
  } finally {
    await page.close().catch(() => {});
  }
  return result;
}

async function main() {
  const { out, only, desktopOnly, urlsFile, origin, pace } = args();
  if (pace) PACE_MS = Number(pace) * 1000;
  if (!out) {
    console.error('error: --out <dir> is required');
    process.exit(1);
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(urlsFile, 'utf8'));
  } catch {
    console.error(`error: could not read ${urlsFile}\nRun:  node discover.mjs --origin https://yourstore.com`);
    process.exit(1);
  }
  if (origin) cfg.origin = origin.replace(/\/$/, '');

  let targets = cfg.urls;
  if (only) {
    const want = new Set(only.split(',').map((s) => s.trim()));
    targets = targets.filter((t) => want.has(t.slug));
    if (!targets.length) {
      console.error(`error: --only matched no slugs. Available: ${cfg.urls.map((u) => u.slug).join(', ')}`);
      process.exit(1);
    }
  }
  const viewports = desktopOnly ? ['desktop'] : ['desktop', 'mobile'];
  mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: UA, locale: 'en-US', viewport: VIEWPORTS.desktop,
  });

  // Storefront CDNs rate-limit per IP per minute, and a single page view can pull
  // 100+ subresources — enough for one page to trip the cap on its own. Block the
  // bytes that cannot affect any check we run.
  //
  // Safe to block: image/font/media BYTES. Alt text comes from HTML, and
  // font-size (which sets the contrast threshold) is CSS-declared, not
  // font-file dependent. Verified result-neutral: identical axe rules and
  // structural counts with and without blocking.
  // NEVER block: CSS (contrast + focus indicators are computed from it), theme
  // JS, or app bundles that render UI you need to audit.
  const BLOCKED_TYPES = new Set(['image', 'font', 'media']);
  const BLOCKED_HOSTS = [
    'googletagmanager.com', 'google-analytics.com', 'analytics.google.com',
    'doubleclick.net', 'facebook.net', 'facebook.com/tr',
    'bat.bing.com', 'snap.licdn.com',
  ];
  let blockedCount = 0;
  await context.route('**/*', (route) => {
    const req = route.request();
    if (BLOCKED_TYPES.has(req.resourceType()) || BLOCKED_HOSTS.some((h) => req.url().includes(h))) {
      blockedCount++;
      return route.abort();
    }
    return route.continue();
  });

  const summary = [];
  const started = new Date().toISOString();
  console.log(`scanning ${targets.length} URL(s) × ${viewports.length} viewport(s) → ${out}`);

  for (const target of targets) {
    for (const vp of viewports) {
      const r = await scanOne(context, target, cfg.origin, vp);
      writeFileSync(join(out, `${r.slug}.${vp}.json`), JSON.stringify(r, null, 1));
      summary.push({
        slug: r.slug, viewport: vp, template: r.template, status: r.status ?? 0,
        error: r.error, blocked: r.blocked, retries: r.retries?.length,
        axeBlocked: r.axeBlocked, axeBlockedReason: r.axeBlockedReason,
        violationRules: r.violationRules ?? null,
        critNodes: r.critNodes ?? null,
        seriousNodes: r.seriousNodes ?? null,
        byRule: r.byRule ?? null,
        sig: r.signatures
          ? {
              skipLink: r.signatures.skipLink, lang: r.signatures.lang,
              h1: r.signatures.h1Count, navDisclosures: r.signatures.navDisclosures,
              untitledIframes: r.signatures.untitledIframes,
              positiveTabindex: r.signatures.positiveTabindex,
              dupIds: r.signatures.duplicateIds.length,
              redundantCardLinks: r.signatures.redundantCardLinks,
              headingSkips: r.signatures.headingSkips,
              imgMissingAlt: r.signatures.imgMissingAlt,
              imgJunkAlt: r.signatures.imgJunkAlt.length,
              emptyLinks: r.signatures.emptyLinks,
              inputsUnlabelled: r.signatures.inputsUnlabelled,
              imageOfTextSuspects: r.signatures.imageOfTextSuspects.length,
              landmarks: r.signatures.landmarks,
            }
          : null,
        kb: r.keyboard
          ? { stops: r.keyboard.stops, noVisibleFocus: r.keyboard.noVisibleFocus, unnamedStops: r.keyboard.unnamedStops }
          : null,
      });
      const flag = r.error ? `ERROR ${r.error.slice(0, 60)}` : `${r.status} rules=${r.violationRules} crit=${r.critNodes} serious=${r.seriousNodes}`;
      console.log(`  ${r.slug}.${vp}  ${flag}  [${summary.length}/${targets.length * viewports.length}]`);
      writeSummary(out, started, cfg, targets, viewports, summary, false);
      await sleep(PACE_MS);
    }
  }

  writeSummary(out, started, cfg, targets, viewports, summary, true);
  console.log(`(blocked ${blockedCount} image/font/media/analytics requests to stay under the rate limit)`);
  await browser.close();

  const blocked = summary.filter((s) => s.blocked);
  const errs = summary.filter((s) => !s.blocked && (s.error || (s.status !== 200 && s.slug !== '404')));
  const crit = summary.reduce((n, s) => n + (s.critNodes || 0), 0);
  console.log(`\ndone. critical nodes=${crit}  errors/non-200=${errs.length}  rate-limited=${blocked.length}`);
  if (errs.length) {
    console.log('  errors: ' + errs.map((e) => `${e.slug}.${e.viewport}(${e.error ? 'err' : e.status})`).join(', '));
    console.log('  NOTE: a 404 renders the (accessible) 404 template and reports ZERO violations,');
    console.log('        so a wrong URL is a silent blind spot. Fix the path, do not ignore it.');
  }
  if (blocked.length) {
    console.log('  RATE-LIMITED (NOT SCANNED — do not read as clean): ' + blocked.map((b) => `${b.slug}.${b.viewport}`).join(', '));
    console.log('  Recover with:  node scan.mjs --out /tmp/retry --pace 45 --only <slugs>  &&  node merge.mjs --into <run> --from /tmp/retry');
    process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
