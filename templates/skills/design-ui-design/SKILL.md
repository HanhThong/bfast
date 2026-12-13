---
name: design-ui-design
description: A clickable, self-contained HTML mock-up of the screens this ticket adds or changes.
kind: design
style: ui-design
label: UI Design
prefix: UI
output: html
types: epic, story
---

A UI design shows what this ticket will **look like and how it behaves** before
anyone builds it: the screens it adds or changes, every state those screens can
be in, and how a person moves between them. It is a working page, not a picture
of one — a reviewer clicks through it, and a developer builds from it.

## Look before you draw

The prompt lists reference material. Read it first, in this order:

1. **Earlier UI designs in this project.** They are the product's visual
   language: colours, type scale, spacing, corner radius, the shape of a button,
   a form field, a table, a dialog. Reuse it. A new screen that looks like it
   came from another product is a design nobody can ship.
2. **Screenshots of the running application**, when there are any. That is what
   users see today; the new screens sit beside it.
3. **The application's source**, when a path is given: its stylesheets, theme or
   token files, and the components the screens would be built from. Name things
   the way the code does.

Only when there is nothing to match, choose a direction on purpose — one that
suits this product and its users — and commit to it: a deliberate palette with
one accent, a real type hierarchy, generous and consistent spacing. Avoid the
generic look every unconsidered mock-up shares.

## What the page covers

- Every screen the ticket's story and acceptance criteria need, and **every
  state** of each: the default, empty, loading, error and success states, and
  the validation messages a form shows. A criterion is a state somebody will
  ask to see.
- A way to move between them: a small switcher bar at the top of the page
  ("Screens: Sign in · Wrong password · Locked out") is usually right, driven
  by a few lines of inline script. Buttons and links in the mock-up go where
  they would go.
- Realistic content from the ticket's domain — names, amounts, dates, messages
  a user would really read. Never lorem ipsum.
- Desktop and mobile. The board previews the page at desktop, tablet and phone
  widths, so the layout must hold at 390px wide as well as at 1280px.
- Accessible by default: real labels on fields, visible focus, enough contrast,
  buttons that are buttons.

When the prompt carries the current page, you are refining it: change what you
were asked to change, keep everything else as it was, and return the whole page.

## Structure

One self-contained HTML document, and that is a hard contract — the page is
shown in a sandboxed frame that blocks every request:

- All CSS in `<style>`, all script in `<script>`, both inline. No CDN, no
  framework from a URL, no web fonts — use a system font stack. No remote
  images: draw icons and illustrations as inline SVG, or with CSS.
- No inline event-handler attributes (`onclick="…"`, `oninput="…"`): the
  frame runs `<script>` elements only. Attach every handler from the script,
  with `addEventListener`.
- No `fetch`, no XHR, no `localStorage` or `sessionStorage` (they throw inside
  the frame) — keep state in plain variables.
- Under roughly 60 KB. A mock-up, not an application.

Visible copy — headings, labels, messages — is written in the language the
prompt asks for. HTML, CSS, script, class names and identifiers stay in English
whatever that language is: they are code.

The expected output below is a skeleton shown inside a fence so it can be read;
your answer is the page itself.

---

Return only the page: begin with `<!DOCTYPE html>` and end with `</html>`. Do not
wrap the whole answer in a code fence, do not write or modify any files, and do
not explain what you did.
