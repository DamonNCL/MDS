# Accessibility Rules for Shopify Theme Work (WCAG 2.1 AA)

> Drop this into your theme working directory as `CLAUDE.md` (or append to an existing one). Claude Code loads it automatically, so every new page, section or feature is built compliant instead of retrofitted.
>
> Prevention is dramatically cheaper than remediation. A section built to these rules never needs an audit finding written about it.

Every change to the theme — every new page, section, snippet, block or app integration — must conform to WCAG 2.1 Level AA. When a requested design conflicts with these rules, say so and propose a compliant alternative; do not silently ship the violation.

## Semantics and structure

- Native HTML first. Anything clickable is a `<button>` or `<a>`. Never a `div`/`span` with a click handler. `<a>` navigates, `<button>` acts.
- One `<h1>` per page. Heading levels never skip. Headings describe structure, not styling — use CSS classes for visual size.
- Landmarks on every template: `<header>`, `<nav aria-label>`, `<main id="MainContent">`, `<footer>`. The skip link in `theme.liquid` targets `#MainContent`; never remove it.
- Data in tables uses `<table>` with `<th scope>` and a `<caption>`. Never use tables, or ARIA table roles, for layout.
- No positive `tabindex`. Use `tabindex="0"` only for a legitimate custom widget, `-1` only for programmatic focus targets.
- `lang` set on `<html>`; a `lang` attribute on any foreign-language passage.
- Ids must be unique. Watch section snippets rendered twice on one page (a form in both a page section and the footer is the classic collision) — scope ids with `{{ section.id }}`.

## Images and media

- Every `<img>` and `image_tag` render has deliberate alt handling. Meaningful images get descriptive alt; decorative images get `alt=""`. Never omit the attribute, never use a filename or "image" as alt.
- Badges spell out their meaning: `alt="Certified vegan badge"`, not `alt="badge"`.
- **No images of text (SC 1.4.5).** Spec tables, ingredient or nutrition panels, size charts, certificates and promo claims must exist as real text or an HTML table. If marketing supplies a graphic containing text, render the text in HTML alongside or instead of it.
- Icon-only buttons get an `aria-label` or visually-hidden text. Linked logos name the destination.
- Beware: `{{ image | image_tag: alt: image.alt | default: product.title }}` does **not** do what it looks like — the `|` terminates the filter argument list, so `default` applies to the tag output, not to the alt. Compute the alt into a variable first.
- Video needs captions; audio needs a transcript. No autoplaying media with sound.

## Keyboard and focus

- Every interaction completes with the keyboard alone. Tab through any new component before calling it done.
- Custom option pickers (bundles, sizes, frequencies) are native radio/checkbox inputs inside `<fieldset><legend>`, or a full ARIA radiogroup with arrow-key support. Options must never be skipped by Tab.
- Menus and disclosures never expand on focus or hover alone. The trigger is a `<button aria-expanded>`; it opens on Enter/Space, closes on Escape; collapsed content is out of the tab order.
- Dialogs and drawers (cart drawer, search overlay, popups, upsell modals): on open focus moves inside and is trapped, Escape closes, focus returns to the trigger. Marked `role="dialog" aria-modal="true"` with `aria-labelledby`.
- Anchor links that scroll must also move focus to the target (`tabindex="-1"` + `.focus()`).
- Visible focus indicator on every interactive element, at least 3:1 against its surroundings. Never `outline: none` without an equal-or-better replacement.
- Don't make the same destination reachable twice within one card. If you remove the duplicate from the tab order, preserve any text it carried (see SKILL.md).
- Only apply `tabindex="0"` to a scroll container when it holds no focusable children; otherwise you add a pointless stop.

## Forms and controls

- Every input has a programmatically associated `<label>` (or `aria-label` where a visible label is genuinely impossible). A placeholder is never a label.
- Related inputs are grouped with `<fieldset><legend>`, and the group label is announced.
- Accessible names carry full context in list contexts: "Add Blue Cotton Shirt to cart", never a bare "Add" or "+".
- When sale and regular prices appear together, the accessible text distinguishes them:
  `<span class="visually-hidden">Sale price</span> $18.95 <span class="visually-hidden">Regular price</span> <s>$20.95</s>`
- Errors are identified in text, associated with the field via `aria-describedby`, and focus moves to the first error. Use `autocomplete` on personal-data fields (SC 1.3.5).
- A disabled-looking control must actually be disabled. Dimming a checkout button with opacity while leaving it focusable and clickable fails 4.1.2.

## Dynamic content

- State changes are announced: cart updates, quantity and price changes, search suggestions, filter results, multi-step progress. Use a polite `aria-live` region or move focus deliberately. Silent DOM swaps fail SC 4.1.3.
- Accordions: `<button aria-expanded>` wired to the panel with `aria-controls`, state updated on toggle. `<details>/<summary>` is a good default.
- Star ratings and review summaries expose a text equivalent: "Rated 4.8 out of 5 stars, 213 reviews".
- Carousels: keyboard-operable controls, no auto-advance without a pause control, slides announced.

## Visual

- Text contrast at least 4.5:1 (3:1 for large text); UI components and focus indicators at least 3:1. Check any new colour pairing before shipping.
- Layout survives 200% zoom and a 320px-wide viewport without loss of content or horizontal scrolling (SC 1.4.4, 1.4.10).
- Colour is never the only signal — errors, sale flags and active states get text or an icon too.
- Respect `prefers-reduced-motion` for any animation, including auto-scrolling marquees.
- Merchant-editable colour settings cannot be contrast-guaranteed in code. Re-check contrast after brand colours are chosen, and prefer accessible defaults in the schema.

## Apps and third parties

- Before integrating any app that renders storefront UI, evaluate its output against this document. If an app injects inaccessible DOM, flag it and prefer an accessible alternative.
- Any temporary override of app markup is commented `/* A11Y OVERRIDE - remove when {app} fixes {issue} */` and logged in the register.
- App-proxy pages (`/a/<app>/…`) are rendered entirely by the vendor; your theme CSS and JS do not load there. Those are vendor escalations, not theme fixes.

## Definition of done for any storefront change

Do not present work as complete until all of these pass:

1. axe-core scan of the affected pages: zero new violations.
2. Keyboard-only walkthrough of the changed component: fully operable, logical focus order, visible focus.
3. Headings, landmarks and labels verified in the **rendered DOM**, not just in Liquid.
4. Sale/regular prices, product-context button names, and live-region announcements verified where relevant.
5. Visual parity against pre-change — accessibility work should not alter the design.

If a request cannot meet these rules, stop and explain the conflict instead of shipping it.
