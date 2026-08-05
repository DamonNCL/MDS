#!/usr/bin/env node
/**
 * Baseline diff. Turns two scan runs into the only three things worth reading
 * monthly: what REGRESSED, what is NEW and never audited, and what could not
 * be scanned at all.
 *
 * Design rule: a page that failed to scan is reported as UNKNOWN, never as
 * clean. A monthly compliance check that silently downgrades "we could not
 * look" into "nothing found" is worse than no check.
 *
 * Usage:
 *   node compare.mjs --baseline ../baseline/2026-01-01 --current ../reports/2026-02-01
 *   node compare.mjs --baseline ... --current ... --json     machine-readable
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function args() {
  const a = process.argv.slice(2);
  const get = (f, d = null) => { const i = a.indexOf(f); return i === -1 ? d : a[i + 1]; };
  return { baseline: get('--baseline'), current: get('--current'), json: a.includes('--json') };
}

const KB_TOLERANCE = 2; // absorb lazy-render drift in tab-stop counts

const load = (dir) => JSON.parse(readFileSync(join(dir, '_summary.json'), 'utf8'));
const key = (p) => `${p.slug}.${p.viewport}`;

// Signature fields where a WORSE value means a regression. `dir` is the
// direction that constitutes a regression.
const SIGNATURE_CHECKS = [
  { field: 'skipLink',          dir: 'becameFalse', label: 'skip link removed',                     wcag: '2.4.1' },
  { field: 'lang',             dir: 'becameNull',  label: 'html lang attribute lost',               wcag: '3.1.1' },
  { field: 'h1',               dir: 'notOne',      label: 'h1 count no longer exactly 1',           wcag: '1.3.1' },
  { field: 'untitledIframes',  dir: 'increased',   label: 'untitled iframes appeared',              wcag: '4.1.2' },
  { field: 'positiveTabindex', dir: 'increased',   label: 'positive tabindex appeared',             wcag: '2.4.3' },
  { field: 'dupIds',           dir: 'increased',   label: 'duplicate ids appeared',                 wcag: '4.1.1' },
  { field: 'redundantCardLinks', dir: 'increased', label: 'redundant card links increased',         wcag: '2.4.4' },
  { field: 'headingSkips',     dir: 'increased',   label: 'heading-level skips increased',          wcag: '1.3.1' },
  { field: 'imgMissingAlt',    dir: 'increased',   label: 'images without alt attribute appeared',  wcag: '1.1.1' },
  { field: 'imgJunkAlt',       dir: 'increased',   label: 'placeholder/junk alt text increased',    wcag: '1.1.1' },
  { field: 'emptyLinks',       dir: 'increased',   label: 'links with no accessible name increased', wcag: '2.4.4' },
  { field: 'inputsUnlabelled', dir: 'increased',   label: 'unlabelled form fields increased',       wcag: '3.3.2' },
  { field: 'navDisclosures',   dir: 'decreased',   label: 'nav disclosure buttons lost (submenus may expand on focus again)', wcag: '2.4.3' },
];

function regressed(check, before, after) {
  switch (check.dir) {
    case 'becameFalse': return before === true && after !== true;
    case 'becameNull':  return !!before && !after;
    case 'notOne':      return before === 1 && after !== 1;
    case 'increased':   return typeof after === 'number' && typeof before === 'number' && after > before;
    case 'decreased':   return typeof after === 'number' && typeof before === 'number' && after < before;
    default: return false;
  }
}

function main() {
  const { baseline, current, json } = args();
  if (!baseline || !current) { console.error('error: --baseline <dir> --current <dir> required'); process.exit(1); }

  const base = load(baseline), cur = load(current);

  // A partial run cannot be reported as coverage. Surface it loudly at the top
  // and again in the JSON, so no downstream report can quietly omit it.
  const coverageWarnings = [];
  for (const [label, s] of [['baseline', base], ['current', cur]]) {
    if (s.complete === false) {
      coverageWarnings.push(`${label} scan is INCOMPLETE: ${s.scannedPageViews}/${s.expectedPageViews} page-views. Missing pages are UNKNOWN, not clean.`);
    }
  }
  // Comparing across origins invalidates the diff — third-party apps and
  // domain-scoped scripts do not load identically across hostnames.
  if (base.origin !== cur.origin) {
    coverageWarnings.push(`ORIGIN MISMATCH: baseline scanned ${base.origin}, current scanned ${cur.origin}. Differences may be domain artifacts, not real changes. Re-scan on a matching origin before trusting this diff.`);
  }
  const baseMap = new Map(base.pages.map((p) => [key(p), p]));
  const curMap = new Map(cur.pages.map((p) => [key(p), p]));

  const out = {
    baselineScannedAt: base.scannedAt,
    currentScannedAt: cur.scannedAt,
    coverageWarnings,
    regressions: [],
    improvements: [],
    newSurfaces: [],
    droppedSurfaces: [],
    unscanned: [],
    persistentOpen: [],
  };

  // Pages that could not be scanned — reported as UNKNOWN, never as clean.
  for (const [k, p] of curMap) {
    if (p.blocked) out.unscanned.push({ page: k, reason: `rate-limited (HTTP ${p.status})` });
    else if (p.error) out.unscanned.push({ page: k, reason: `error: ${p.error}` });
    else if (p.status !== 200 && p.slug !== '404') out.unscanned.push({ page: k, reason: `HTTP ${p.status} — likely a wrong/unpublished handle in urls.json; a 404 renders the accessible 404 template and will otherwise look clean` });
    else if (p.axeBlocked) out.unscanned.push({ page: k, reason: `axe could not run: ${p.axeBlockedReason || 'blocked'} (structural checks still ran)` });
  }
  const unscannedSet = new Set(out.unscanned.map((u) => u.page));

  // New surfaces: shipped since the baseline, never previously audited.
  for (const [k, p] of curMap) {
    if (!baseMap.has(k)) out.newSurfaces.push({ page: k, template: p.template, critNodes: p.critNodes, seriousNodes: p.seriousNodes, rules: p.byRule });
  }
  for (const [k, p] of baseMap) if (!curMap.has(k)) out.droppedSurfaces.push({ page: k, template: p.template });

  for (const [k, after] of curMap) {
    const before = baseMap.get(k);
    if (!before || unscannedSet.has(k)) continue;

    // If the BASELINE side never produced data for this page (it errored, was
    // throttled, or axe was CSP-blocked), there is nothing to diff against.
    // Treating its absent byRule as "zero violations" would report every rule
    // found today as a brand-new regression. Flag it for re-baselining instead.
    const baselineUsable = !before.error && !before.blocked && !before.axeBlocked && before.byRule != null;
    if (!baselineUsable) {
      out.newSurfaces.push({
        page: k,
        template: after.template,
        critNodes: after.critNodes,
        seriousNodes: after.seriousNodes,
        rules: after.byRule,
        note: 'no usable baseline for this page (baseline run errored/blocked here) — first real measurement, not a regression',
      });
      continue;
    }

    // Structural fix signatures — the regression tripwires.
    if (before.sig && after.sig) {
      for (const check of SIGNATURE_CHECKS) {
        const b = before.sig[check.field], a = after.sig[check.field];
        if (regressed(check, b, a)) {
          out.regressions.push({ page: k, type: 'signature', wcag: check.wcag, what: check.label, before: b, after: a });
        }
      }
    }

    // axe: new rules firing, or existing rules firing on more nodes.
    const bRules = before.byRule || {}, aRules = after.byRule || {};
    for (const [rule, nodes] of Object.entries(aRules)) {
      if (!(rule in bRules)) {
        out.regressions.push({ page: k, type: 'axe-new-rule', what: `new axe violation: ${rule}`, before: 0, after: nodes });
      } else if (nodes > bRules[rule]) {
        out.regressions.push({ page: k, type: 'axe-worse', what: `${rule} affects more nodes`, before: bRules[rule], after: nodes });
      } else if (nodes < bRules[rule]) {
        out.improvements.push({ page: k, what: `${rule} affects fewer nodes`, before: bRules[rule], after: nodes });
      }
    }
    for (const rule of Object.keys(bRules)) {
      if (!(rule in aRules)) out.improvements.push({ page: k, what: `axe violation cleared: ${rule}`, before: bRules[rule], after: 0 });
      else if (aRules[rule] === bRules[rule]) out.persistentOpen.push({ page: k, rule, nodes: aRules[rule] });
    }

    // Keyboard: unnamed controls and missing focus indicators.
    //
    // Tab-stop counts drift by a couple between runs because lazy sections and
    // app widgets do not always render identically. Require a margin so that
    // nondeterminism does not manufacture a monthly regression.
    if (before.kb && after.kb) {
      if (after.kb.unnamedStops > before.kb.unnamedStops + KB_TOLERANCE)
        out.regressions.push({ page: k, type: 'keyboard', wcag: '4.1.2', what: 'unnamed keyboard-reachable controls increased', before: before.kb.unnamedStops, after: after.kb.unnamedStops });
      if (after.kb.noVisibleFocus > before.kb.noVisibleFocus + KB_TOLERANCE)
        out.regressions.push({ page: k, type: 'keyboard', wcag: '2.4.7', what: 'controls without a visible focus indicator increased', before: before.kb.noVisibleFocus, after: after.kb.noVisibleFocus });
    }
  }

  if (json) { console.log(JSON.stringify(out, null, 2)); return; }

  const H = (s) => `\n${s}\n${'-'.repeat(s.length)}`;
  console.log(`baseline ${out.baselineScannedAt}  →  current ${out.currentScannedAt}`);
  for (const w of coverageWarnings) console.log(`\n!! ${w}`);

  console.log(H(`REGRESSIONS (${out.regressions.length})`));
  if (!out.regressions.length) console.log('  none — every structural fix from the baseline is still in place.');
  for (const r of out.regressions) console.log(`  ${r.page}  [${r.wcag || r.type}]  ${r.what}: ${r.before} → ${r.after}`);

  console.log(H(`NEW SURFACES — never audited (${out.newSurfaces.length})`));
  if (!out.newSurfaces.length) console.log('  none.');
  for (const n of out.newSurfaces) console.log(`  ${n.page}  (${n.template})  critical=${n.critNodes} serious=${n.seriousNodes}`);

  console.log(H(`COULD NOT SCAN — treat as UNKNOWN, not clean (${out.unscanned.length})`));
  if (!out.unscanned.length) console.log('  none — full coverage.');
  for (const u of out.unscanned) console.log(`  ${u.page}  ${u.reason}`);

  console.log(H(`IMPROVEMENTS (${out.improvements.length})`));
  for (const i of out.improvements.slice(0, 20)) console.log(`  ${i.page}  ${i.what}: ${i.before} → ${i.after}`);
  if (out.improvements.length > 20) console.log(`  … and ${out.improvements.length - 20} more`);

  // Known-open items are deliberately last and collapsed. They belong in
  // REGISTER.md, not in the monthly headline.
  const byRule = {};
  for (const p of out.persistentOpen) byRule[p.rule] = (byRule[p.rule] || 0) + p.nodes;
  console.log(H('UNCHANGED / KNOWN-OPEN (see REGISTER.md)'));
  for (const [rule, nodes] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) console.log(`  ${rule}: ${nodes} nodes across pages`);

  if (out.regressions.length) process.exitCode = 1;
}

main();
