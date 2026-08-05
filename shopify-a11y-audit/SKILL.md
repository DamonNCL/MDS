---
name: shopify-a11y-audit
description: Audit a Shopify storefront for WCAG 2.1 AA accessibility compliance — run a full-site scan, audit a single page or draft theme before publishing, diff against a baseline to catch regressions, or stage mechanical fixes into an unpublished theme. Use whenever the user mentions accessibility, ADA, WCAG, a11y, screen readers, colour contrast, alt text, keyboard navigation, an accessibility demand letter, or asks whether a page or theme is safe to publish.
---

# Shopify Accessibility Audit (WCAG 2.1 AA)

A repeatable accessibility monitoring programme for a Shopify storefront: establish a baseline, detect regressions, audit new surfaces before they ship, and produce a dated evidence trail.

**Two jobs, in order.** First, do not regress — accessibility fixes are routinely lost when themes are duplicated. Second, keep producing evidence that the programme is live and acted upon, because "we are working on it" is worth far more with dated artefacts behind it.

---

## Layout

```
shopify-a11y-audit/
├── SKILL.md      ← this file
├── RULES.md      ← the WCAG 2.1 AA build standard. Read before writing theme code.
├── REGISTER.md   ← standing open-items ledger (start from REGISTER-TEMPLATE.md)
├── tools/
│   ├── discover.mjs   build urls.json from the store's sitemap
│   ├── scan.mjs       rendered-surface scanner (Playwright + axe-core)
│   ├── compare.mjs    baseline diff → regressions / new surfaces / unscanned
│   └── merge.mjs      splice a targeted re-scan into an existing run
├── baseline/     reference scan; regressions are measured against this
└── reports/      dated runs + REPORT.md
```

## Setup (once)

```bash
cd tools
npm install
npx playwright install chromium
node discover.mjs --origin https://yourstore.com
node scan.mjs --out ../baseline/$(date +%F) --pace 30
cp ../REGISTER-TEMPLATE.md ../REGISTER.md
```

## Each run

```bash
cd tools
node scan.mjs --out ../reports/$(date +%F) --pace 30
node compare.mjs --baseline ../baseline/<date> --current ../reports/$(date +%F)
```

`compare.mjs` exits 1 when regressions exist, 2 when any page could not be scanned.

---

## Read REGISTER.md before reporting anything

`REGISTER.md` is the ledger of known-open items. **Anything on it is not a new finding.** Re-reporting known exposure every month destroys the signal and trains the reader to ignore the report.

The report order that works: **regressions** → **new surfaces never audited** → **register status** → raw counts last.

---

## Hard-won operational lessons

These cost real time to learn. Ignore them and you will rediscover them.

**A slower pace is faster.** Always pass `--pace 30`. Storefront CDNs rate-limit, and staying under the limit avoids the backoff cascade a throttled page pays. Measured: `--pace 5` ≈ 2 min/page *and* loses pages outright; `--pace 30` ≈ 60s/page and loses none. Expect 2–4 page-views throttled anyway on a large run; recover them with `scan --only` + `merge.mjs`, never a full re-run.

**A 404 is a silent blind spot, not a clean page.** A wrong URL renders the 404 template, which is usually accessible, so it reports zero violations while the real surface is never tested. Verify every URL — `discover.mjs` does this — and always read the non-200 list at the end of a run.

**Verify handles via the Admin API, not curl.** Rapid storefront probes get answered with 429s, so a failed check is indistinguishable from a wrong path. Also check publication status: unpublished drafts appear in Admin API listings but 404 on the storefront.

**Unscanned is never "clean".** If a page was throttled, errored, or had axe blocked by CSP, report it as UNKNOWN. A compliance check that quietly downgrades "we could not look" into "nothing found" is worse than no check.

**Hosted pages can block axe entirely.** Shopify's customer-accounts pages ship a CSP forbidding inline script. The scanner records `axeBlocked` with `rules: null` (never `0`) and still collects structural and keyboard data. Report as a known limitation; it is not fixable.

**Contrast counts are node counts.** One bad colour used on 30 elements is 30 nodes, not one finding. Never compare node counts against a previous audit that counted colour *pairs*. Group by colour pair before reporting.

**Trust the source, not the scanner.** Confirm every finding against theme source before staging a fix. Three separate false-positive classes were found in this scanner during its first week:

| Trap | Symptom |
|---|---|
`a \|\| b` accessible-name fallback | Whitespace-only `textContent` is **truthy**, so the chain stops there and trims to `""`. Every image-only control — including the site logo, on every page — reads as unnamed. Trim each candidate *before* the fallback test. |
`el.id` on a `<form>` | DOM named-property access returns a **child control** named `id`, not the attribute. Shopify cart forms contain `<input name="id">`, producing phantom `[object HTMLInputElement]` duplicate ids. Use `getAttribute('id')`. |
Outline-only focus check | Themes indicate focus via border or box-shadow too. An outline-only test produced 39 false failures on one page. Diff focused-vs-resting computed style instead. |

A false positive is more dangerous than a miss: acting on one means editing correct markup and adding redundant ARIA to already-named controls.

**Keyboard tab-stop counts drift ±2–3 between runs** because lazy sections and app widgets do not render identically. `compare.mjs` applies a tolerance of 2. Do not tighten it.

---

## Ownership: theme vs app vs Shopify

Decide this before calling anything a defect, because it determines whether the fix is even possible.

| Surface | Owner |
|---|---|
Templates, sections, snippets, blocks, theme JS/CSS | **theme — yours to fix** |
Reviews, ratings, loyalty/rewards widgets | review/loyalty **app** |
Subscription or bundle-builder pages under `/a/<app>/…` | **app proxy** — theme CSS/JS does not even load there |
Email/SMS popups, back-in-stock | marketing **app** |
Checkout, `/account/*`, `/policies/*` chrome | **Shopify** — audit, document, escalate; do not attempt to fix |

App-owned barriers become vendor escalations in `REGISTER.md`. A theme-side override is acceptable only when marked `/* A11Y OVERRIDE - remove when {app} fixes {issue} */` and logged.

Widget markup often only *looks* like theme markup. Before editing, grep the theme for the offending string; if it is not there, an app is injecting it and a theme edit will do nothing.

---

## The fix boundary

**Stageable without approval** — mechanical, zero visual change:
missing/incorrect `alt`, `aria-label`, iframe `title`; table `scope` and `caption`; heading-level corrections; duplicate `id`; positive `tabindex`; focus-visible restoration; accessible-name additions; `aria-live` regions; removing a redundant duplicate link from the tab order.

**Always a proposal, never applied unilaterally:**
anything that changes a visible colour (all contrast fixes); any copy or layout change; anything inside third-party app markup; anything requiring a factual decision about product or legal content.

**Never** publish a theme, and never write to the live theme. Stage into an unpublished duplicate and let a human publish. Themes are capped (20 on most plans) — reuse one staging theme rather than creating one per run.

### Preserve information when removing duplicate links

The lazy fix for a redundant card link is `tabindex="-1" aria-hidden="true"` on the image link. Check what that link *contains* first. If it wraps a badge ("Best Seller", "Sold out"), hiding it deletes real information from screen-reader users. Move that text into the surviving link as visually-hidden text. Done properly the remaining link name is *richer* than either original:

```liquid
<a href="{{ product.url }}" class="card__image-link" tabindex="-1" aria-hidden="true"> … </a>

<a href="{{ product.url }}" class="card__title-link">
  {%- if badge != blank -%}<span class="visually-hidden">{{ badge }}: </span>{%- endif -%}
  <h3>{{ product.title }}</h3>
</a>
```

Reuse the theme's existing `.visually-hidden` utility if it has one rather than adding a second.

### Writing theme files safely

Use the Shopify Admin GraphQL API (`themeFilesUpsert`) against an **unpublished** theme.

- Inline full-file upsert **silently truncates files over roughly 45KB**. For large files: fetch verbatim → edit on disk → `stagedUploadsCreate` → HTTP PUT → `themeFilesUpsert` with `body.type: URL`. URL-body works for `.liquid` but not `.json`.
- **Always verify after writing.** Re-query `checksumMd5` and compare to the local file. A successful-looking mutation can return an empty payload.
- `checksumMd5` is also the cheap way to confirm a local copy matches the live theme *before* editing — no need to pull the file's contents at all.

## Catalogue content sweep (Admin API)

The rendered scan covers templates; it cannot see the hundreds of products, pages and articles sharing them. Sweep the catalogue via the Admin API for: images with missing or placeholder alt (`Alt Image`, `image`, bare filenames); **images of text** (spec tables, nutrition or ingredient panels, size charts, certificates) with no HTML equivalent — SC 1.4.5, and usually the highest-risk item on a commerce site; and body HTML with heading skips, empty links, duplicate `h1`, or `<ul>` containing non-`<li>` children.

Content defects recur as new content is published, which is why this is not a one-off.

## What automation cannot do

Automated tooling covers roughly **30–40% of WCAG success criteria**. It cannot judge whether alt text is *meaningful*, whether focus order is *logical*, or how a screen reader actually announces a widget. Say so in every report. A periodic human screen-reader pass (NVDA on Windows, VoiceOver on macOS/iOS) is required, and no crawl substitutes for it.

## Report format

Write `reports/<date>/REPORT.md`:

1. **Bottom line** — one paragraph. Did anything regress?
2. **Regressions** — page, WCAG SC, before → after, owner, fix class.
3. **New surfaces** — shipped since the last scan, never audited.
4. **Could not scan** — explicitly UNKNOWN, not clean.
5. **Staged fixes** — what went into the draft theme, preview URL, and an explicit nag if fixes from a prior run are still unpublished.
6. **Register status** — one line per open item.
7. **Caveats** — the coverage limit, the manual-SR gap, anything uncertain.

Never state a fix is verified without naming the evidence. Never round a partial scan up to full coverage.

---

## Legal note

This tooling helps you find and fix accessibility barriers and document a good-faith remediation programme. It is not legal advice, and passing an automated scan is not a defence or a certification. If you have received a demand letter or complaint, involve qualified counsel.
