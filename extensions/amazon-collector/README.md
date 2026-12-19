# BudgetApp Amazon collector

An unpacked Manifest V3 Chrome extension that collects completed Amazon.com payments and their order details. BudgetApp now includes the `/amazon` table, authenticated app import, Firestore persistence, conservative automatic matching and reciprocal manual links.

## Run in Chrome

1. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
2. Select this directory (`extensions/amazon-collector`) inside the BudgetApp checkout.
3. Open Amazon.com **Your Payments → Transactions**, signed in, and click the extension's **Collect Amazon purchases** action. It opens a separate collector tab. Alternatively click **Open Amazon payments** in the collector, sign in there, then return to the collector.
4. Select the history range and click **Collect purchases**. Keep the collector and Amazon tabs open. The collector scrolls the payment list, then reads the referenced order pages sequentially.
5. Download the collected JSON when finished. Partial/cancelled results can also be downloaded. A new run retries collection; it does not silently call an incomplete run complete.

Results remain in memory and `chrome.storage.session` while Chrome is running. Reloading the collector restores its latest checkpoint and marks an interrupted run partial. Closing the collector stops its orchestration; it is not a background scheduled sync. Clear the local result with the dedicated button. A downloaded JSON file contains purchase/payment information and should be handled like other budget data.

The collector uses `scripting` and session `storage`, with host access restricted to `https://www.amazon.com/*`. It requests no cookies, debugger, downloads or all-sites permissions. It reads the signed-in Amazon session inside Amazon; passwords, cookies, page HTML, CSRF/pagination tokens and shipping addresses are not exported. The collector returns purchase data only to the originating BudgetApp tab through the explicit bridge described below. BudgetApp stores imported payment/order context in its existing Firebase project. No Amazon credentials are transferred and no remotely loaded extension scripts run.

## Collection and identity rules

- Default range: 30 calendar dates including today and the preceding 29 dates, calculated from the browser's local calendar date. Preserve Amazon's displayed date without timezone conversion. A source date ahead of the local date is retained rather than silently discarded.
- Read rendered payment rows: saved-page regression showed 40 DOM rows while initial `__NEXT_DATA__` remained at 20.
- Skip pending and declined Amazon payments entirely. Completed gift-card entries remain distinguishable and cannot auto-match bank transactions.
- Include all loaded entries on the cutoff date. Stop at a strictly older completed payment only when completed dates are in descending order. Unordered lists require a verified history end; a timeout or unchanged page is partial.
- Trigger a narrowly scoped **Load more transactions** button if present, otherwise scroll the actual payment-list container. Wait for increased row count. Source replacement, navigation, sign-in, verification, timeouts and the safety page limit all preserve partial records.
- Initial `hasMore=false` only proves end-of-history when the rendered row count still equals that initial payload. After growth, stale initial state does not prove completion.
- Preserve identical rows through per-snapshot occurrence counts. Export `observationFingerprint` and `occurrence` as observation metadata, **not immutable payment IDs**. Changed completed dates/amounts or ambiguous observations must not silently move manual links during app imports. Amazon's `transactionKey` is not used as a source payment ID.
- Fetch each referenced order once per collection using a same-origin request from the source tab. Unknown quantities/prices stay `null`; refunded-item context is separate from the original charge. Items are full-order context, not inferred allocation to a particular charge.
- `paymentCoverageComplete` and `orderCoverageComplete` are separate. `status=complete` requires both. Collecting some readable records does not establish full coverage.

## Export contract

`schemaVersion: 1` includes `runId`, timestamps, requested range, coverage flags, safe errors, `payments`, `orders` and `orderErrors`. Payment observations contain date/type/currency/integer-cent amounts, instrument kind/name/masked last four, order references, occurrence and fingerprint. Orders contain an order ID/link/date, embedded items and summary amounts. The app validates/rebuilds these records and derives deterministic local payment IDs from the observation fingerprint plus occurrence. Those are local observation identities, not Amazon-issued payment IDs.

## Tests

From repository root:

```sh
npm run test:amazon-collector
```

Synthetic tests cover cumulative paging, multiplicity, date-boundary continuation, no-progress/partial failure, cancellation, source replacement, session gates, order failure preservation, wrong-order protection, UI orchestration and data minimization. An optional local regression reads private saved captures under `.scratch/amazon-transaction-context/`; it skips when those inputs are absent. No private capture or extracted customer record is bundled with the extension.

## Connect to BudgetApp

1. Reload this extension after updating to version **0.3.0**.
2. In BudgetApp open **Amazon purchases** (`/amazon`). Choose **Import collection** to import a previously downloaded JSON immediately, or open the settings button to configure direct sync.
3. Copy this extension's ID from `chrome://extensions`, paste it into the app, and select **Connect collector**.
4. Choose 15, 30 or 60 days and **Sync Amazon**. Keep the collector/source tabs open. The collector starts automatically; the app imports its result only while signed in. Partial results are explicitly identified.
5. Repeated imports update the same observation records and preserve existing manual links. Corrected source observations with changed dates/amounts remain separate and never silently inherit manual links. Ambiguous payments remain available for manual linking.

The bridge accepts only `/amazon` on `http://localhost:4200`, `http://127.0.0.1:4200`, `https://budgetapp-fcb30.web.app`, and `https://budgetapp-fcb30.firebaseapp.com`. Other deployments need an explicit manifest/bridge origin change. Each request uses a random UUID, is bound to the originating tab and origin, and expires after one hour. Successful app imports acknowledge and clear the bridge result. Expired bridge records are pruned on a later start; collector checkpoints remain available for manual downloads during the Chrome session. Stopping app waiting does not cancel the separate collector; use its Stop button to stop collection.

The app shares the existing authenticated budget's scope. It adds only `amazonPayments` and `amazonOrders` collections; item details are embedded. Sign-in uses only the existing selected budget month. A sync reads the budget months that overlap the selected calendar dates. The seven-day match tolerance never expands that set. Saved files are limited to the selected lookback. Manual bank search covers this month and last month. Older linked details are fetched by document path on demand. Links store payment IDs/metadata on existing transactions and reserve their paths on the payment document atomically.

## Live verification

The user completed a live 90-day collection: 97 completed payments, 72 orders, 114 items, and no missing order references. The app importer also validates this saved export in an optional private regression. Direct app-to-extension sync and live Firebase writes still require a browser smoke check; unit/component tests do not establish that live handoff.

Automated tests and saved DOM validate the code paths, not a live Amazon session. The first live check must confirm the current page's lazy-load trigger, no missing records at the 90-day boundary, correct partial behavior when the account has less history than the window, and current order-detail layouts. An account with a short history and no explicit end signal will correctly report partial rather than infer completion from a stall.

The currently saved regression fixture supports the inspected US physical-order layout. Digital subscriptions, unsupported order layouts and newly changed selectors may produce partial order-detail results. Sign-in/verification steps must be completed by the user in Amazon; this extension does not solve or bypass them.
