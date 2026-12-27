/* Runs only in Chrome's isolated content-script world. Never exports page HTML or session data. */
(() => {
  if (globalThis.BudgetAmazonPage?.version === 2) return;
  const origin = 'https://www.amazon.com';
  const paymentsPath = '/cpe/yourpayments/transactions';
  let lease = null;
  let requestController = null;
  const text = (element) => element?.textContent.trim().replace(/\s+/g, ' ') || '';
  const fail = (code, message) => {
    const error = new Error(message);
    error.code = code;
    throw error;
  };
  const orderIdsIn = (value) => value.match(/\b\d{3}-\d{7}-\d{7}\b/g) || [];

  function dateOnly(value) {
    const months = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    const match = value.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
    const month = match ? months.findIndex((m) => m === match[1] || m.slice(0, 3) === match[1]) : -1;
    if (month < 0) fail('SOURCE_CHANGED', 'An Amazon date could not be read.');
    const date = new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
    if (date.getUTCMonth() !== month || date.getUTCDate() !== Number(match[2]))
      fail('SOURCE_CHANGED', 'An Amazon date is invalid.');
    return date.toISOString().slice(0, 10);
  }

  function money(value) {
    const match = value.replace('−', '-').match(/^([+-]?)\$((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})$/);
    if (!match) fail('SOURCE_CHANGED', 'An Amazon USD amount could not be read.');
    const amount = Number(match[2].replaceAll(',', '')) * 100 + Number(match[3]);
    if (!Number.isSafeInteger(amount)) fail('SOURCE_CHANGED', 'An Amazon amount is outside the supported range.');
    return { amount, sign: match[1] === '-' ? -1 : 1 };
  }

  function detectGate(doc) {
    if (doc.querySelector('#captchacharacters, input[name="cvf_captcha_input"], form[action*="validateCaptcha"]')) {
      fail('CHALLENGE_REQUIRED', 'Amazon needs a verification step. Complete it in the Amazon tab, then retry.');
    }
    if (doc.querySelector('#ap_password, #ap_email, input[name="password"]')) {
      fail('SIGN_IN_REQUIRED', 'Sign in to Amazon in the source tab, then retry.');
    }
  }

  function assertSource(runId) {
    if (!lease || lease.id !== runId) fail('RUN_LOST', 'This collector no longer owns the Amazon tab.');
    if (lease.cancelled) fail('CANCELLED', 'Collection stopped.');
    if (location.origin !== origin || location.pathname !== paymentsPath) {
      fail('SOURCE_NAVIGATED', 'Keep the source tab on Amazon’s payment transactions page.');
    }
    lease.expires = Date.now() + 120_000;
    detectGate(document);
  }

  function initialEndState(doc, rowCount) {
    const node = doc.querySelector('script#__NEXT_DATA__');
    if (!node) return false;
    try {
      const state = JSON.parse(node.textContent).props?.pageProps?.state?.transactionResponseState;
      const list = state?.visibleTransactionResponse?.transactionList;
      // Initial state cannot prove completion of a list that has subsequently grown.
      return (
        state?.isDataReady !== false && state?.hasMore === false && Array.isArray(list) && list.length === rowCount
      );
    } catch {
      return false;
    }
  }

  function parsePayments(doc) {
    detectGate(doc);
    const rows = [...doc.querySelectorAll('[data-testid="transaction-link"]')];
    const endOfHistory = initialEndState(doc, rows.length);
    if (!rows.length && !endOfHistory) fail('SOURCE_NOT_READY', 'Amazon has not supplied readable payment history.');
    const payments = [];
    let skippedPending = 0;
    let skippedDeclined = 0;
    for (const row of rows) {
      const leaves = [...row.querySelectorAll('[data-testid="text"]')]
        .filter((node) => !node.querySelector('[data-testid="text"]'))
        .map(text);
      const dates = leaves.filter((value) => /^[A-Za-z]+ \d{1,2}, \d{4}$/.test(value));
      const amounts = leaves.filter((value) => /^[+−-]?\$[\d,]+\.\d{2}$/.test(value));
      const states = leaves.filter((value) => ['Pending', 'Charged', 'Refunded', 'Declined'].includes(value));
      if (dates.length !== 1 || amounts.length !== 1 || states.length !== 1) {
        fail('SOURCE_CHANGED', 'An Amazon payment row could not be read.');
      }
      if (states[0] === 'Pending') {
        skippedPending++;
        continue;
      }
      if (states[0] === 'Declined') {
        skippedDeclined++;
        continue;
      }
      const parsed = money(amounts[0]);
      const type = states[0] === 'Refunded' ? 'refund' : 'charge';
      if ((type === 'charge' && parsed.sign !== -1) || (type === 'refund' && parsed.sign !== 1)) {
        fail('SOURCE_CHANGED', 'An Amazon amount disagrees with its payment type.');
      }
      const ids = [...new Set(leaves.flatMap(orderIdsIn))];
      // Amazon renders the masked suffix either separately or inside the method name.
      const label = text(row.querySelector('[data-testid="method-details-name"]'));
      const number = text(row.querySelector('[data-testid="method-details-number"]'));
      const combined = label.match(/^(.+?)\s+•{4}\s*(\d{4})$/);
      if ((number && !/^\d{4}$/.test(number)) || (combined && number && combined[2] !== number))
        fail('SOURCE_CHANGED', 'An Amazon masked payment method could not be read.');
      const name = combined?.[1] || label || null;
      const lastFour = number || combined?.[2] || null;
      const instrumentKind = name === 'Amazon Gift Card' ? 'gift-card' : lastFour ? 'card' : 'unknown';
      const merchant =
        leaves.find(
          (value) =>
            value !== dates[0] &&
            value !== amounts[0] &&
            value !== states[0] &&
            value !== '·' &&
            !orderIdsIn(value).length,
        ) || null;
      payments.push({
        marketplace: 'amazon.com',
        currency: 'USD',
        dateSource: 'wallet',
        date: dateOnly(dates[0]),
        type,
        status: 'completed',
        amountMinorUnits: parsed.amount,
        orders: ids.map((orderId) => ({ orderId, orderUrl: `${origin}/your-orders/order-details?orderID=${orderId}` })),
        instrumentKind,
        instrumentName: name,
        lastFour,
        merchant,
        sourcePaymentId: null,
        itemAllocation: 'full-order-unconfirmed',
        automaticBankMatchEligible: instrumentKind === 'card' && ids.length > 0,
      });
    }
    return { payments, rowCount: rows.length, skippedPending, skippedDeclined, endOfHistory };
  }

  function parseOrder(doc, expectedId) {
    detectGate(doc);
    const root = doc.querySelector('#orderDetails, #ordersContainer, #odp-main-section');
    if (!root) fail('ORDER_UNAVAILABLE', 'An Amazon order did not provide readable details.');
    const ids = orderIdsIn(text(root.querySelector('[data-component="orderId"]')));
    if (ids.length !== 1 || ids[0] !== expectedId)
      fail('WRONG_ORDER', 'An order page did not match its payment reference.');
    const dateMatch = text(root.querySelector('[data-component="orderDate"]')).match(/[A-Za-z]+ \d{1,2}, \d{4}/);
    if (!dateMatch) fail('ORDER_UNAVAILABLE', 'An order date could not be read.');
    const items = [...root.querySelectorAll('[data-component="itemTitle"]')].map((node) => {
      const grid = node.closest('.a-fixed-left-grid');
      if (!grid || grid.querySelectorAll('[data-component="itemTitle"]').length !== 1 || !text(node)) {
        fail('ORDER_UNAVAILABLE', 'An order item could not be read.');
      }
      const priceNode = grid.querySelector('[data-component="unitPrice"] .a-offscreen');
      const parsedPrice = priceNode ? money(text(priceNode)) : null;
      if (parsedPrice?.sign === -1) fail('ORDER_UNAVAILABLE', 'An order item price could not be read.');
      const quantityText = text(grid.querySelector('[data-component="quantity"], .od-item-view-qty'));
      const quantityMatch = quantityText.match(/^(?:Quantity:|Qty:)?\s*(\d+)$/i);
      const quantity = quantityMatch && Number(quantityMatch[1]) > 0 ? Number(quantityMatch[1]) : null;
      const group = node.closest('[data-component="shipmentsLeftGrid"]');
      const refunded = /^Refunded\b/i.test(text(group?.querySelector('[data-component="shipmentStatus"]')));
      const link = node.querySelector('a[href]');
      let productUrl = null;
      if (link) {
        const url = new URL(link.getAttribute('href'), origin);
        if (url.origin !== origin) fail('ORDER_UNAVAILABLE', 'An order product link is unsupported.');
        productUrl = url.origin + url.pathname;
      }
      return {
        title: text(node),
        quantity,
        unitPriceMinorUnits: parsedPrice?.amount ?? null,
        productUrl,
        refundStatus: refunded ? 'refunded' : null,
      };
    });
    if (!items.length) fail('ORDER_UNAVAILABLE', 'An order has no readable item details.');
    const labels = new Map([
      ['Item(s) Subtotal', 'subtotal'],
      ['Shipping & Handling', 'shipping'],
      ['Total before tax', 'beforeTax'],
      ['Estimated tax to be collected', 'tax'],
      ['Grand Total', 'total'],
      ['Refund Total', 'refund'],
      ['Promotion applied', 'promotion'],
      ['Gift Card', 'giftCard'],
      ['Gift Wrap', 'giftWrap'],
    ]);
    const summary = {};
    const otherTotals = [];
    for (const row of root.querySelectorAll('[data-component="chargeSummary"] .od-line-item-row')) {
      const label = text(row.querySelector('.od-line-item-row-label')).replace(/:$/, '');
      const parsed = money(text(row.querySelector('.od-line-item-row-content')));
      const key = labels.get(label);
      if (key) {
        if (Object.hasOwn(summary, key)) fail('ORDER_UNAVAILABLE', 'An order total was ambiguous.');
        summary[key] = parsed.amount * parsed.sign;
      } else {
        otherTotals.push({ label: label.slice(0, 160), amountMinorUnits: parsed.amount * parsed.sign });
      }
    }
    if (!Number.isInteger(summary.total)) fail('ORDER_UNAVAILABLE', 'The order total could not be read.');
    return {
      orderId: expectedId,
      orderUrl: `${origin}/your-orders/order-details?orderID=${expectedId}`,
      orderDate: dateOnly(dateMatch[0]),
      currency: 'USD',
      items,
      summary,
      otherTotals,
      itemAllocation: 'full-order-unconfirmed',
    };
  }

  function triggerMore() {
    const rows = document.querySelectorAll('[data-testid="transaction-link"]');
    const last = rows[rows.length - 1];
    if (!last) fail('SOURCE_NOT_READY', 'Amazon has no payment rows to expand.');
    const scope = last.parentElement?.parentElement;
    const button = [...(scope?.querySelectorAll('button, [role="button"]') || [])].find((node) =>
      /^(load more|load more transactions|show more transactions)$/i.test(text(node)),
    );
    if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
      button.click();
      return;
    }
    let scrollParent = last.parentElement;
    while (scrollParent && scrollParent !== document.body) {
      const style = getComputedStyle(scrollParent);
      if (/(auto|scroll)/.test(style.overflowY) && scrollParent.scrollHeight > scrollParent.clientHeight) break;
      scrollParent = scrollParent.parentElement;
    }
    last.scrollIntoView({ block: 'end', behavior: 'instant' });
    if (scrollParent && scrollParent !== document.body) {
      const bottom = scrollParent.scrollHeight - scrollParent.clientHeight;
      scrollParent.scrollTop = Math.max(0, bottom - 1);
      scrollParent.scrollTop = bottom;
      scrollParent.dispatchEvent(new Event('scroll', { bubbles: true }));
    } else {
      window.scrollTo(0, document.documentElement.scrollHeight);
      window.dispatchEvent(new Event('scroll'));
    }
  }

  const api = {
    version: 2,
    claim(runId) {
      if (lease && lease.id !== runId && !lease.cancelled && lease.expires > Date.now()) {
        fail('RUN_BUSY', 'Another collector is already using this Amazon tab.');
      }
      lease = { id: runId, expires: Date.now() + 120_000, cancelled: false };
      assertSource(runId);
    },
    release(runId) {
      if (lease?.id === runId) lease = null;
    },
    cancel(runId) {
      if (lease?.id === runId) {
        lease.cancelled = true;
        requestController?.abort();
      }
    },
    snapshot(runId) {
      assertSource(runId);
      return parsePayments(document);
    },
    async loadMore(runId, previousCount, timeoutMs = 15_000) {
      assertSource(runId);
      const started = Date.now();
      triggerMore();
      while (Date.now() - started < timeoutMs) {
        assertSource(runId);
        if (document.querySelectorAll('[data-testid="transaction-link"]').length > previousCount) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      fail('PAGINATION_STALLED', 'Amazon did not load more payments. Collected records have been kept.');
    },
    async fetchOrder(runId, expectedId) {
      assertSource(runId);
      if (!/^\d{3}-\d{7}-\d{7}$/.test(expectedId)) fail('INVALID_ORDER', 'The order reference is unsupported.');
      requestController = new AbortController();
      const timer = setTimeout(() => requestController?.abort(), 15_000);
      try {
        const response = await fetch(`${origin}/your-orders/order-details?orderID=${expectedId}`, {
          credentials: 'same-origin',
          signal: requestController.signal,
        });
        assertSource(runId);
        const url = new URL(response.url);
        if (/\/ap\/|signin/i.test(url.pathname))
          fail('SIGN_IN_REQUIRED', 'Sign in to Amazon in the source tab, then retry.');
        if (url.origin !== origin || !response.ok)
          fail('ORDER_UNAVAILABLE', 'Amazon could not supply this order. Retry later.');
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        return parseOrder(doc, expectedId);
      } catch (error) {
        if (lease?.cancelled) fail('CANCELLED', 'Collection stopped.');
        if (error.code) throw error;
        fail('ORDER_UNAVAILABLE', 'Amazon could not supply this order. Retry later.');
      } finally {
        clearTimeout(timer);
        requestController = null;
      }
    },
    // Pure document parsers also support offline regression tests; no browser/page state access.
    parsePayments,
    parseOrder,
  };
  globalThis.BudgetAmazonPage = api;
})();
