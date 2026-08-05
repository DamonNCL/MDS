# Shopify Accessibility Audit — a free Claude Code skill

Find the accessibility problems on your Shopify store, catch them coming back, and stop writing them in the first place. WCAG 2.1 AA. Runs locally against your own storefront. About three minutes to set up.

### **[→ Download and quickstart](https://damonncl.github.io/MDS/)**

Or install straight from this repo:

```bash
git clone https://github.com/DamonNCL/MDS.git /tmp/mds
cp -R /tmp/mds/shopify-a11y-audit ~/.claude/skills/
cd ~/.claude/skills/shopify-a11y-audit/tools
npm install && npx playwright install chromium
node discover.mjs --origin https://yourstore.com
node scan.mjs --out ../baseline/$(date +%F) --pace 30
```

Then ask Claude Code: *"audit my store for accessibility issues"* — or better, *"is this page safe to publish?"* before a change goes live. Full detail in [INSTALL.md](shopify-a11y-audit/INSTALL.md).

---

## What's in the kit

| | |
|---|---|
| [`SKILL.md`](shopify-a11y-audit/SKILL.md) | The method: ownership map (theme vs app vs Shopify), the fix boundary, and the operational lessons that cost real time to learn. |
| [`RULES.md`](shopify-a11y-audit/RULES.md) | A WCAG 2.1 AA build standard. Drop it into your theme as `CLAUDE.md` and new sections get built compliant instead of audited later. |
| [`REGISTER-TEMPLATE.md`](shopify-a11y-audit/REGISTER-TEMPLATE.md) | A standing open-items ledger — the thing that stops every scan re-reporting the same known exposure until people stop reading it. |
| `tools/discover.mjs` | Builds a template-representative URL set from your sitemap, verifying each URL returns 200 first. |
| `tools/scan.mjs` | axe-core + computed contrast + real keyboard traversal + structural regression tripwires. |
| `tools/compare.mjs` | Diffs a run against a baseline: regressions, never-audited surfaces, and pages it could not scan. |
| `tools/merge.mjs` | Splices a targeted re-scan into a run, so a couple of rate-limited pages don't cost you a full re-run. |

## Two counter-intuitive things

**`--pace 30` looks wrong and isn't.** Storefront CDNs rate-limit, and each throttled page then pays a 10s + 30s + 75s backoff — so a fast scan is slower *and* loses pages. Measured: 5s pacing ≈ 2 min/page and drops pages; 30s pacing ≈ 60s/page and drops none.

**A 404 reports zero violations.** The 404 template is usually accessible, so a mistyped URL looks like a clean page while the real surface is never tested. Unscanned is never "clean" — the tooling says so loudly, and so should you.

## Three traps already fixed for you

Each produced confident, wrong findings before it was caught. A false positive is worse than a miss: acting on one means editing correct markup.

- **`a || b` accessible-name fallback** — whitespace-only `textContent` is *truthy*, so the chain stops there and trims to `""`. Every image-only control, including the site logo on every page, reads as unnamed. Trim each candidate *before* the fallback test.
- **`el.id` on a `<form>`** — DOM named-property access returns a *child control* named `id`, not the attribute. Shopify cart forms contain `<input name="id">`, so you get phantom `[object HTMLInputElement]` duplicate ids on every cart page. Use `getAttribute('id')`.
- **Outline-only focus checks** — themes indicate focus with a border or box-shadow too. An outline-only test produced 39 false failures on one page. Diff focused-vs-resting computed style instead.

## Scope and limits

Automated tooling covers roughly **30–40% of WCAG success criteria**. It cannot judge whether alt text is *meaningful*, whether focus order is *logical*, or how a screen reader actually announces a widget. A periodic human pass with NVDA or VoiceOver is not optional, and nothing here replaces it.

This is a working tool for finding and fixing real barriers and documenting a good-faith remediation effort. It is **not legal advice**, and passing an automated scan is neither a defence nor a certification. If you have received a demand letter, involve qualified counsel.

MIT licensed — use it, change it, ship it.
