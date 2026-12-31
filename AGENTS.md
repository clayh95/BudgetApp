# Repository instructions

- Keep this file light and limited to general repository guidance. Store feature context, requirements, decisions, progress, and implementation notes in `.scratch/<feature-slug>/`, never in `AGENTS.md`.

## UI

- Always use Angular Material components. Reuse the shared compact theme and existing date picker and table patterns for consistent spacing, control sizes and row heights.
- Give every new route a responsive mobile layout.
- Match the Import History item in `main-nav.component.html` for sidebar links. Use a `mat-icon-button` with a `mat-icon`, disabled ripple, an accessible label and a right-side tooltip. Let the shared theme size and align icons without per-item CSS.
- Inherit the density settings in `src/styles.sass` (`-4` by default, `-2` for coarse pointers or screens up to 700px wide).

### Table pages

- Follow Transactions and reuse `src/app/shared/_editable-table.scss`. Keep the Material table in a scrollable card with the controls visible below it. Stack rows on mobile and keep filters and pagination usable without horizontal scrolling.
- Align the search field with the card’s left edge and use `<mat-icon matPrefix>search</mat-icon>`. Place the paginator to its right and, when adding records is supported, a green plus-only `mat-icon-button` at the far right with a tooltip and accessible label.
- Open editable rows and the add action in the standard side drawer. Support keyboard activation and reuse the unsaved-changes guard.

## Firebase and data access

- Before changing the Firestore database, indexes or Cloud Functions, estimate the effect on monthly spend, explain the assumptions and get explicit user confirmation. Keep total Firebase spend at or below **$0.03 per month**.
- Reuse data for the user’s selected month. By default, read and subscribe only to `monthsPK/{monthPK}/transactions` for that selection (`MMYYYY`). Access other months only when the action requires it. Limit reads, listeners and writes to the months or records needed.
- Never load or subscribe to all transaction history on sign-in or startup. Avoid unbounded collection-group scans.

## Verification

- Always run `npm run lint` from the repository root. For Cloud Functions changes, also run `npm --prefix functions run lint`.
- Run the relevant test suites only after major changes. Skip tests for small UI edits. Cover month and year boundaries when testing date-dependent behavior.
  - Run `npm test` for the Angular app (Vitest) or `npm run test:coverage` for coverage.
  - Run `npm run test:amazon-collector` for the Amazon Collector extension.
  - Run `npm --prefix functions run build && node --test functions/test/*.test.cjs` for Cloud Functions.

## Commits and deployment

- Commit only when the user explicitly requests it.
- Never deploy changes or trigger a deployment, including by pushing a `v*` tag.

## Feature planning and grilling sessions

- Keep feature planning documents in `.scratch/<feature-slug>/` at the repository root. Do not create a `features/` folder for planning.
- Record settled decisions in `.scratch/<feature-slug>/decisions.md` and domain terminology in `.scratch/<feature-slug>/glossary.md`. Use these lowercase filenames.
- Do not create ADRs for this workflow. These instructions override the default document locations and ADR guidance in `grill-with-docs` and `domain-modeling`.
- Keep candidate topics, issue drafts and issue tracking in `.scratch/<feature-slug>/issues/`. Draft issues after the grilling session has concluded and the user has confirmed shared understanding; do not publish issues without authorization.
- After writing issue drafts, iterate on UI mockups before implementing this feature. Record accepted visual changes in the decisions and affected issues; mockup variations are proposals until accepted.
- Keep mockups focused on visual design and representative interactions. Record complete functionality and edge cases in issues instead of making the mockup reproduce the whole application.
- Distinguish confirmed decisions from proposals. Update the documents as decisions and terms are settled.
- During a grilling session, inspect the existing code to establish facts and ask the user for product decisions. Do not implement the feature until the user confirms shared understanding and authorizes implementation.
