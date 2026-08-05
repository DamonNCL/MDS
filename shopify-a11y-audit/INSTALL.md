# Install (about 3 minutes)

## What you need

- **Claude Code** — `npm i -g @anthropic-ai/claude-code` ([docs](https://docs.claude.com/en/docs/claude-code))
- **Node.js 18+** — `node -v` to check
- A Shopify storefront you're allowed to test. The store must be publicly reachable (not password-protected) for the scanner to reach it.

## 1. Put the skill where Claude Code can find it

**macOS / Linux**
```bash
mkdir -p ~/.claude/skills
mv shopify-a11y-audit ~/.claude/skills/
```

**Windows (PowerShell)**
```powershell
New-Item -ItemType Directory -Force "$HOME\.claude\skills"
Move-Item shopify-a11y-audit "$HOME\.claude\skills\"
```

That makes it available in every project. To scope it to one project instead, put it in `<your-project>/.claude/skills/`.

## 2. Install the scanner's dependencies

```bash
cd ~/.claude/skills/shopify-a11y-audit/tools
npm install
npx playwright install chromium
```

`npm install` pulls two packages: `axe-core` (the rule engine) and `playwright` (the headless browser). The `playwright install` step downloads a Chromium build — around 100MB, and the slowest part of setup.

## 3. Point it at your store

```bash
node discover.mjs --origin https://yourstore.com
```

This reads your public `sitemap.xml`, picks a representative page per template, verifies each URL returns 200, and writes `urls.json`. Open that file and adjust if you want more or fewer of any page type.

## 4. Take a baseline

```bash
node scan.mjs --out ../baseline/$(date +%F) --pace 30
```

Budget roughly **one minute per page-view** — a 30-URL store scanned at two viewports is about an hour. This is deliberate: see the pacing note below. Run it over lunch.

Then start your register:
```bash
cp ../REGISTER-TEMPLATE.md ../REGISTER.md
```

## 5. Use it

In Claude Code, just ask:

- "Audit my store for accessibility issues"
- "Is this page safe to publish?" — the cheapest use, before a change goes live
- "Scan my store and compare against the baseline"
- "What accessibility issues are on my product template?"

Claude loads the skill automatically when you mention accessibility, ADA, WCAG, contrast, alt text or screen readers.

Later runs:
```bash
node scan.mjs --out ../reports/$(date +%F) --pace 30
node compare.mjs --baseline ../baseline/<date> --current ../reports/$(date +%F)
```

## Optional: make it monthly

Ask Claude Code: *"Set up a monthly accessibility scan of my store on the 1st at 1am."* Point it at this skill. Have it email you the summary and commit each dated report — the dated artefacts are what make a remediation programme demonstrable rather than merely claimed.

---

## Two things that will confuse you otherwise

**`--pace 30` looks wrong and isn't.** Storefront CDNs rate-limit. A fast pace trips the limit and each throttled page then pays a 10s + 30s + 75s backoff — so a "fast" scan is both slower *and* loses pages. Measured on a real store: pace 5s ≈ 2 min/page with pages lost; pace 30s ≈ 60s/page with none lost.

**A 404 reports zero violations.** The 404 template is usually accessible, so a wrong URL looks like a clean page while the real surface is never tested. `discover.mjs` verifies URLs for this reason. Always read the non-200 list printed at the end of a run.

## Troubleshooting

| Problem | Fix |
|---|---|
`sitemap.xml returned 404` | Store is password-protected or not a Shopify storefront. Remove the password or add URLs to `urls.json` by hand. |
`Executable doesn't exist` | Run `npx playwright install chromium`. |
Many pages `429` | Raise the pace: `--pace 45`. Recover just the failures with `--only <slugs>` then `merge.mjs`. |
`account/login` shows `axeBlocked` | Expected and permanent. Shopify's hosted pages forbid inline script, so axe cannot run. Reported as UNKNOWN, never as clean. |
Scan interrupted | The summary is written after every page and marks itself INCOMPLETE. Re-run, or re-run the missing slugs and `merge.mjs` them in. |

## Scope and limits

Automated tooling covers roughly **30–40% of WCAG success criteria**. It cannot tell you whether alt text is *meaningful*, whether focus order is *logical*, or how a screen reader actually announces a widget. A periodic human screen-reader pass (NVDA on Windows, VoiceOver on macOS) is not optional, and nothing here replaces it.

This kit helps you find and fix real barriers and document a good-faith remediation effort. It is **not legal advice**, and passing an automated scan is neither a defence nor a certification. If you've received a demand letter, involve qualified counsel.
