#!/usr/bin/env node
/**
 * Splice a targeted re-scan into an existing run.
 *
 * Storefront CDNs throttle a few pages on most runs. Re-scanning every page-view
 * to recover two or three of them wastes an hour, so: re-run the failures with --only into
 * a temp directory, then merge them in.
 *
 *   node scan.mjs --out /tmp/retry --pace 45 --only <slug>,<slug>
 *   node merge.mjs --into ../baseline/2026-01-01 --from /tmp/retry
 *
 * Refuses to overwrite a good result with a worse one — if the retry was also
 * blocked, the existing entry stands. Merging is only ever an improvement.
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function args() {
  const a = process.argv.slice(2);
  const get = (f) => { const i = a.indexOf(f); return i === -1 ? null : a[i + 1]; };
  return { into: get('--into'), from: get('--from') };
}

const key = (p) => `${p.slug}.${p.viewport}`;
/** A page-view is "good" when it actually produced axe data. */
const usable = (p) => !p.error && !p.blocked && !p.axeBlocked && p.byRule != null && (p.status === 200 || p.slug === '404');

function main() {
  const { into, from } = args();
  if (!into || !from) { console.error('error: --into <dir> --from <dir> required'); process.exit(1); }

  const dst = JSON.parse(readFileSync(join(into, '_summary.json'), 'utf8'));
  const src = JSON.parse(readFileSync(join(from, '_summary.json'), 'utf8'));

  if (dst.origin !== src.origin) {
    console.error(`error: origin mismatch — ${dst.origin} vs ${src.origin}. Refusing to merge across origins.`);
    process.exit(1);
  }

  const dstIdx = new Map(dst.pages.map((p, i) => [key(p), i]));
  let replaced = 0, added = 0, skipped = 0;

  for (const p of src.pages) {
    const k = key(p);
    const i = dstIdx.get(k);
    if (i === undefined) {
      dst.pages.push(p);
      added++;
    } else if (usable(p) || !usable(dst.pages[i])) {
      // Replace when the retry is good, or when the existing entry was bad
      // anyway (a fresher failure is still more accurate than a stale one).
      if (!usable(p) && !usable(dst.pages[i])) { skipped++; continue; }
      dst.pages[i] = p;
      replaced++;
    } else {
      skipped++; // existing entry is good, retry is worse — keep the good one
      continue;
    }
    // Bring the detailed per-page file across too.
    const f = `${p.slug}.${p.viewport}.json`;
    if (existsSync(join(from, f))) copyFileSync(join(from, f), join(into, f));
  }

  dst.mergedAt = dst.mergedAt || [];
  dst.mergedAt.push({ from, pages: src.pages.map(key), replaced, added, skipped });

  // Recompute coverage honestly after the merge.
  const stillBad = dst.pages.filter((p) => !usable(p));
  dst.scannedPageViews = dst.pages.length;
  dst.complete = dst.pages.length >= dst.expectedPageViews;
  dst.partialWarning = dst.complete
    ? null
    : `INCOMPLETE: ${dst.pages.length} of ${dst.expectedPageViews} page-views scanned. Unscanned pages are UNKNOWN, not clean.`;

  writeFileSync(join(into, '_summary.json'), JSON.stringify(dst, null, 1));
  console.log(`merged ${from} → ${into}`);
  console.log(`  replaced=${replaced} added=${added} skipped(kept better existing)=${skipped}`);
  console.log(`  page-views now ${dst.pages.length}/${dst.expectedPageViews}`);
  if (stillBad.length) {
    console.log(`  STILL NOT USABLE (${stillBad.length}): ${stillBad.map(key).join(', ')}`);
    process.exitCode = 2;
  } else {
    console.log('  every page-view has usable data.');
  }
}

main();
