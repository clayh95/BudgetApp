/** Domain and paging rules; deliberately independent of Chrome and Firestore. */
export class CollectorError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CollectorError';
    this.code = code;
  }
}

export function localCalendarDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function cutoffDate(today, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isInteger(days) || days < 1 || days > 3660) {
    throw new CollectorError('INVALID_RANGE', 'Choose between 1 and 3,660 days.');
  }
  const date = new Date(`${today}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== today) {
    throw new CollectorError('INVALID_RANGE', 'The collection start date is invalid.');
  }
  // Includes today and the preceding days-1 calendar dates.
  date.setUTCDate(date.getUTCDate() - days + 1);
  return date.toISOString().slice(0, 10);
}

export function observationKey(payment) {
  return JSON.stringify([
    payment.marketplace,
    payment.dateSource,
    payment.date,
    payment.type,
    payment.currency,
    payment.amountMinorUnits,
    payment.instrumentKind,
    payment.instrumentName?.toLowerCase() ?? null,
    payment.lastFour,
    [...payment.orders.map((order) => order.orderId)].sort(),
  ]);
}

export function observationCounts(payments) {
  const counts = new Map();
  for (const payment of payments) {
    const key = observationKey(payment);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function includesPrevious(previous, current) {
  for (const [key, count] of previous) {
    if ((current.get(key) ?? 0) < count) return false;
  }
  return true;
}

/** Combines cumulative snapshots, retaining repeated identical source observations. */
export function mergeSnapshot(existing, payments) {
  const merged = new Map(existing);
  const occurrences = new Map();
  for (const payment of payments) {
    const key = observationKey(payment);
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    // This is a per-collection observation slot, NOT an immutable Amazon payment ID.
    merged.set(JSON.stringify([key, occurrence]), { ...payment, occurrence });
  }
  return merged;
}

function checkCancelled(signal) {
  if (signal?.aborted) throw new CollectorError('CANCELLED', 'Collection stopped.');
}

function safeFailure(error) {
  if (error instanceof CollectorError) return { code: error.code, message: error.message };
  // Browser/network error strings can contain page URLs or session parameters.
  return { code: 'SOURCE_UNAVAILABLE', message: 'Amazon could not be read. Check the Amazon tab and retry.' };
}

/** Never treats an unchanged page or a timeout as proof of end-of-history. */
export async function collectPayments(
  adapter,
  { days = 30, today = localCalendarDate(), signal, onProgress = async () => {}, maxPages = 300 } = {},
) {
  const since = cutoffDate(today, days);
  let records = new Map();
  let previousCounts = new Map();
  let previousVisible = 0;
  let pages = 0;
  const result = (status, stopReason, error = null) => ({
    status,
    stopReason,
    since,
    today,
    pages,
    payments: [...records.values()].filter((payment) => payment.date >= since),
    paymentCoverageComplete: status === 'complete',
    error,
  });
  try {
    while (pages < maxPages) {
      checkCancelled(signal);
      const snapshot = await adapter.read();
      checkCancelled(signal);
      if (!Number.isInteger(snapshot.rowCount) || snapshot.rowCount < 0 || !Array.isArray(snapshot.payments)) {
        throw new CollectorError('SOURCE_CHANGED', 'Amazon’s payment layout could not be read.');
      }
      const completed = snapshot.payments.filter((payment) => payment.status === 'completed');
      if (completed.some((p) => !/^\d{4}-\d{2}-\d{2}$/.test(p.date))) {
        throw new CollectorError('SOURCE_CHANGED', 'An Amazon payment date could not be read.');
      }
      const currentCounts = observationCounts(completed);
      if (snapshot.rowCount < previousVisible || !includesPrevious(previousCounts, currentCounts)) {
        throw new CollectorError(
          'LIST_REPLACED',
          'Amazon’s loaded payments changed during collection. Retry from the top.',
        );
      }
      if (pages > 0 && snapshot.rowCount <= previousVisible) {
        throw new CollectorError(
          'PAGINATION_STALLED',
          'No additional Amazon payments loaded. Collected records have been kept.',
        );
      }
      records = mergeSnapshot(records, completed);
      pages += 1;
      await onProgress({
        phase: 'payments',
        pages,
        loadedRows: snapshot.rowCount,
        payments: [...records.values()].filter((p) => p.date >= since),
      });
      checkCancelled(signal);
      // Pending rows can be out of date order. Check completed rows independently.
      const ordered = completed.every((payment, index) => index === 0 || payment.date <= completed[index - 1].date);
      if (ordered && completed.length && completed.at(-1).date < since) {
        return result('complete', 'date-boundary');
      }
      if (snapshot.endOfHistory === true) return result('complete', 'end-of-history');
      if (!snapshot.rowCount)
        throw new CollectorError('SOURCE_NOT_READY', 'Amazon has not supplied readable payment history.');
      previousCounts = currentCounts;
      previousVisible = snapshot.rowCount;
      await adapter.advance(snapshot.rowCount);
    }
    throw new CollectorError('PAGE_LIMIT', 'The collection limit was reached before the date range was complete.');
  } catch (error) {
    const failure = signal?.aborted ? { code: 'CANCELLED', message: 'Collection stopped.' } : safeFailure(error);
    return result(failure.code === 'CANCELLED' ? 'cancelled' : 'partial', failure.code, failure);
  }
}

/** Order failures preserve successful purchases and never expose response HTML/tokens. */
export async function collectOrders(
  payments,
  adapter,
  { signal, onProgress = async () => {}, cachedOrders = [] } = {},
) {
  const references = [
    ...new Map(payments.flatMap((payment) => payment.orders).map((order) => [order.orderId, order])).values(),
  ];
  const orders = new Map(cachedOrders.map((order) => [order.orderId, order]));
  const errors = [];
  let cancelled = false;
  for (const reference of references) {
    try {
      checkCancelled(signal);
      if (!orders.has(reference.orderId)) {
        const order = await adapter.readOrder(reference.orderId);
        if (order.orderId !== reference.orderId)
          throw new CollectorError('WRONG_ORDER', 'An order page did not match its payment reference.');
        orders.set(reference.orderId, order);
      }
    } catch (error) {
      if (signal?.aborted || error?.code === 'CANCELLED') {
        cancelled = true;
        break;
      }
      const failure = safeFailure(error);
      errors.push({ orderId: reference.orderId, ...failure });
      if (['SIGN_IN_REQUIRED', 'CHALLENGE_REQUIRED', 'RUN_LOST', 'SOURCE_NAVIGATED'].includes(failure.code)) break;
    }
    await onProgress({
      phase: 'orders',
      completed: orders.size,
      total: references.length,
      orders: [...orders.values()],
      errors,
    });
  }
  return {
    orders: references.map((r) => orders.get(r.orderId)).filter(Boolean),
    errors,
    orderCoverageComplete: !cancelled && references.every((r) => orders.has(r.orderId)),
    cancelled,
  };
}
