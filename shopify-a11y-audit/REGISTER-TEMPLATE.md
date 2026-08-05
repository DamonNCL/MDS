# Accessibility — Standing Open-Items Register

> Copy this to `REGISTER.md` and fill it in as you go. This is the most important file in the kit.

**Purpose:** the persistent ledger of known, accepted-as-open accessibility items. Each scan reports **regressions** and **new surfaces**; anything listed here is already known and must not be re-reported as a new finding. Without this file, every run re-lists the same exposure and people stop reading.

**Store:**
**Last reviewed:**
**Owner of this register:**

**Rules for keeping it honest:**
- When an item closes, move it to *Closed* with the date and the evidence path. **Do not delete rows** — this file is the good-faith paper trail, and its history is the point.
- Every item names an owner and what it is **blocked on**. "Open" with no owner is how items rot for a year.
- Record withdrawn findings too, with the root cause. A false positive you silently delete is one you will rediscover and act on next time.

---

## OPEN — ranked by risk

### R-1 · <title>
**WCAG:** <SC> · **Severity:** CRITICAL / HIGH / MEDIUM / LOW · **Owner:** <who>
**Status:** <what is true today, with a count and the date it was measured>
**Blocked on:** <the specific decision or input needed — say plainly if it is not a tooling problem>
**Fix class:** stageable (zero visual change) / proposal only (visible change) / vendor escalation / content decision
**Evidence:** <path to scan output or report>

### R-2 · <title>
…

---

## Common items worth tracking explicitly

Delete the ones that don't apply; most commerce stores have several of these.

| Item | Why it belongs here |
|---|---|
Images of text with no HTML equivalent (spec tables, ingredient or nutrition panels, size charts, certificates) | Usually the highest-risk item on a commerce site, and completely invisible to a screen reader. Publishing a theme does not touch it — it is product content. |
Colour contrast below 4.5:1 | Every fix changes a visible colour, so it needs a design decision, not a code change. Group by colour pair, not by node count. |
Product image alt text | Catalogue content, not theme code. Recurs as new products are added. |
Body-HTML defects in pages and blog posts | Authored content — recurs continuously, which is the argument for a periodic sweep. |
Third-party app barriers | Not fixable in theme code. Track the vendor, the date you escalated, and the response. |
Human screen-reader pass | Automation covers only 30–40% of success criteria. Track the cadence and when it was last done. |

---

## WITHDRAWN — findings that turned out not to be real

Keep these. They are the cheapest lesson in the file.

| Item | Root cause | Date |
|---|---|---|
| | | |

---

## CLOSED — verified fixed (retain as evidence)

| Item | WCAG | Closed | Evidence |
|---|---|---|---|
| | | | |
