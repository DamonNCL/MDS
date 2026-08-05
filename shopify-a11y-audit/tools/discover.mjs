#!/usr/bin/env node
/**
 * Build urls.json for any Shopify store from its public sitemap.
 *
 * The point of the URL set is TEMPLATE COVERAGE, not page coverage. Every
 * product page shares one template, so scanning 400 of them tells you almost
 * nothing that scanning 4 does not — while costing 100x the runtime. This picks
 * a representative sample per template plus the fixed surfaces that matter
 * (home, cart, search, 404, policies).
 *
 * Catalogue-wide issues (alt text, images of text) are NOT found this way. Use
 * the Admin API content sweep described in SKILL.md for those.
 *
 * Usage:
 *   node discover.mjs --origin https://yourstore.com
 *   node discover.mjs --origin https://yourstore.com --per-type 6 --out urls.json
 *
 * Every URL is verified to return 200 before it is written, because a wrong path
 * renders the accessible 404 template and silently reports zero violations.
 */

import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function args() {
  const a = process.argv.slice(2);
  const get = (f, d = null) => { const i = a.indexOf(f); return i === -1 ? d : a[i + 1]; };
  return {
    origin: get('--origin'),
    perType: Number(get('--per-type', '5')),
    out: get('--out', resolve(HERE, 'urls.json')),
    verifyDelay: Number(get('--verify-delay', '1500')),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow' });
  return { status: res.status, text: res.status === 200 ? await res.text() : '' };
}

const locs = (xml) => Array.from(xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)).map((m) => m[1]);

/** Spread picks across the list instead of taking the first N (which are often
 *  all the same product family and share one section layout). */
function spread(list, n) {
  if (list.length <= n) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

function slugFor(kind, url) {
  const handle = url.split('?')[0].replace(/\/$/, '').split('/').pop() || kind;
  return `${kind}-${handle}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 54);
}

async function main() {
  const { origin: rawOrigin, perType, out, verifyDelay } = args();
  if (!rawOrigin) {
    console.error('error: --origin https://yourstore.com is required');
    process.exit(1);
  }
  const origin = rawOrigin.replace(/\/$/, '');
  console.log(`discovering templates from ${origin}/sitemap.xml`);

  const index = await get(`${origin}/sitemap.xml`);
  if (index.status !== 200) {
    console.error(`error: ${origin}/sitemap.xml returned ${index.status}. Is this a Shopify storefront, and is the store password-protected?`);
    process.exit(1);
  }

  const children = locs(index.text);
  const buckets = { product: [], collection: [], page: [], blog: [], article: [] };

  for (const child of children) {
    if (/sitemap_(products|collections|pages|blogs)/.test(child) === false) continue;
    const doc = await get(child);
    if (doc.status !== 200) continue;
    for (const u of locs(doc.text)) {
      const p = u.replace(origin, '');
      if (/^\/products\//.test(p)) buckets.product.push(p);
      else if (/^\/collections\//.test(p)) buckets.collection.push(p);
      else if (/^\/pages\//.test(p)) buckets.page.push(p);
      else if (/^\/blogs\/[^/]+\/[^/]+/.test(p)) buckets.article.push(p);
      else if (/^\/blogs\/[^/]+\/?$/.test(p)) buckets.blog.push(p);
    }
    await sleep(400);
  }

  for (const [k, v] of Object.entries(buckets)) console.log(`  found ${v.length} ${k}(s)`);

  const candidates = [
    { slug: 'home', path: '/', template: 'index' },
    { slug: 'cart', path: '/cart', template: 'cart' },
    { slug: 'search-results', path: '/search?q=a', template: 'search' },
    { slug: '404', path: '/this-path-should-not-exist-a11y-probe', template: '404', expect404: true },
    { slug: 'policy-privacy', path: '/policies/privacy-policy', template: 'policy' },
    { slug: 'policy-terms', path: '/policies/terms-of-service', template: 'policy' },
    ...spread(buckets.collection, perType).map((p) => ({ slug: slugFor('collection', p), path: p, template: 'collection' })),
    ...spread(buckets.product, perType).map((p) => ({ slug: slugFor('product', p), path: p, template: 'product' })),
    ...spread(buckets.page, perType).map((p) => ({ slug: slugFor('page', p), path: p, template: 'page' })),
    ...spread(buckets.blog, 2).map((p) => ({ slug: slugFor('blog', p), path: p, template: 'blog' })),
    ...spread(buckets.article, Math.min(perType, 3)).map((p) => ({ slug: slugFor('article', p), path: p, template: 'article' })),
  ];

  // Verify each URL. A wrong path renders the accessible 404 template and
  // reports zero violations, so an unverified list produces silent blind spots.
  console.log(`\nverifying ${candidates.length} URLs (paced, to avoid rate limiting)…`);
  const kept = [];
  const dropped = [];
  for (const c of candidates) {
    let status = 0;
    try { status = (await fetch(origin + c.path, { headers: { 'User-Agent': UA }, redirect: 'follow' })).status; }
    catch { status = 0; }
    const ok = c.expect404 ? status === 404 : status === 200;
    if (ok) { delete c.expect404; kept.push(c); }
    else dropped.push({ ...c, status });
    console.log(`  ${ok ? 'ok  ' : 'DROP'} ${String(status).padEnd(4)} ${c.path}`);
    await sleep(verifyDelay);
  }

  writeFileSync(out, JSON.stringify({
    origin,
    generatedAt: new Date().toISOString(),
    note: 'Template-representative URL set. Keep slugs STABLE across runs — the baseline diff keys on them. Add a slug when a new template ships; never rename an existing one. Re-run discover.mjs only when the store gains new template types.',
    urls: kept,
  }, null, 1));

  console.log(`\nwrote ${kept.length} URLs → ${out}`);
  if (dropped.length) console.log(`dropped ${dropped.length} (non-200): ${dropped.map((d) => `${d.path}(${d.status})`).join(', ')}`);
  console.log(`\nnext:  node scan.mjs --out ../baseline/$(date +%F) --pace 30`);
}

main().catch((e) => { console.error(e); process.exit(1); });
