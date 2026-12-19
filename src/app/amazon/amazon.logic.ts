import {
  AmazonImport,
  AmazonOrder,
  AmazonPayment,
  BankGroup,
  BankRecord,
  amazonOrderUrl,
  paymentIds,
} from './amazon.models';

const invalid = () => {
  throw new Error('This file is not a supported BudgetApp Amazon collection.');
};
const object = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : invalid();
const string = (value: unknown, max = 4000): string =>
  typeof value === 'string' && value.length <= max ? value : invalid();
const integer = (value: unknown, minimum = 0): number =>
  Number.isSafeInteger(value) && Number(value) >= minimum ? Number(value) : invalid();
const array = (value: unknown, max = 5000): any[] => (Array.isArray(value) && value.length <= max ? value : invalid());
const nullableString = (value: unknown, max = 200) => (value === null ? null : string(value, max));
function calendarDate(value: unknown): string {
  const date = string(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) invalid();
  return date;
}

function orderId(value: unknown): string {
  const id = string(value, 19);
  if (!/^\d{3}-\d{7}-\d{7}$/.test(id)) invalid();
  return id;
}

function productUrl(value: unknown): string | null {
  if (value === null) return null;
  const url = new URL(string(value));
  if (url.origin !== 'https://www.amazon.com') invalid();
  return url.origin + url.pathname;
}

export function observationText(payment: Omit<AmazonPayment, 'id'> | AmazonPayment): string {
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
async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Validate and rebuild the payload; never store arbitrary properties received from a file/page. */
export async function validateAmazonImport(value: unknown): Promise<AmazonImport> {
  const raw = object(value);
  if (
    raw.schemaVersion !== 1 ||
    raw.source !== 'amazon.com-wallet-dom' ||
    !['complete', 'partial', 'cancelled'].includes(raw.status)
  )
    invalid();
  const orders: AmazonOrder[] = array(raw.orders).map((value) => {
    const order = object(value);
    const id = orderId(order.orderId);
    if (order.currency !== 'USD') invalid();
    const items = array(order.items, 1000).map((value) => {
      const item = object(value);
      const title = string(item.title);
      if (!title.trim() || ![null, 'refunded'].includes(item.refundStatus)) invalid();
      return {
        title,
        quantity: item.quantity === null ? null : integer(item.quantity, 1),
        unitPriceMinorUnits: item.unitPriceMinorUnits === null ? null : integer(item.unitPriceMinorUnits),
        productUrl: productUrl(item.productUrl),
        refundStatus: item.refundStatus as 'refunded' | null,
      };
    });
    if (!items.length) invalid();
    const summary: Record<string, number> = {};
    for (const [key, amount] of Object.entries(object(order.summary))) {
      if (
        !['subtotal', 'shipping', 'beforeTax', 'tax', 'total', 'refund', 'promotion', 'giftCard', 'giftWrap'].includes(
          key,
        )
      )
        invalid();
      summary[key] = integer(amount, -Number.MAX_SAFE_INTEGER);
    }
    if (!Number.isSafeInteger(summary['total'])) invalid();
    return {
      orderId: id,
      orderUrl: amazonOrderUrl(id),
      orderDate: calendarDate(order.orderDate),
      currency: 'USD',
      items,
      summary,
      otherTotals: array(order.otherTotals || [], 100).map((value) => ({
        label: string(object(value).label, 160),
        amountMinorUnits: integer(object(value).amountMinorUnits, -Number.MAX_SAFE_INTEGER),
      })),
      itemAllocation: 'full-order-unconfirmed',
    } as AmazonOrder;
  });
  if (new Set(orders.map((order) => order.orderId)).size !== orders.length) invalid();
  const payments: AmazonPayment[] = [];
  const slots = new Set<string>();
  for (const value of array(raw.payments)) {
    const row = object(value);
    if (
      row.marketplace !== 'amazon.com' ||
      row.currency !== 'USD' ||
      row.dateSource !== 'wallet' ||
      row.status !== 'completed' ||
      !['charge', 'refund'].includes(row.type) ||
      !['card', 'gift-card', 'unknown'].includes(row.instrumentKind)
    )
      invalid();
    const lastFour = nullableString(row.lastFour, 4);
    if (lastFour && !/^\d{4}$/.test(lastFour)) invalid();
    const fingerprint = string(row.observationFingerprint, 64);
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) invalid();
    const occurrence = integer(row.occurrence);
    if (occurrence > 5000) invalid();
    const id = `${fingerprint}-${occurrence}`;
    if (slots.has(id)) invalid();
    slots.add(id);
    const orders = array(row.orders, 100).map((value) => {
      const id = orderId(object(value).orderId);
      return { orderId: id, orderUrl: amazonOrderUrl(id) };
    });
    const payment: AmazonPayment = {
      id,
      marketplace: 'amazon.com',
      currency: 'USD',
      dateSource: 'wallet',
      date: calendarDate(row.date),
      type: row.type,
      status: 'completed',
      amountMinorUnits: integer(row.amountMinorUnits),
      orders,
      instrumentKind: row.instrumentKind,
      instrumentName: nullableString(row.instrumentName),
      lastFour,
      merchant: nullableString(row.merchant),
      sourcePaymentId: null,
      observationFingerprint: fingerprint,
      occurrence,
      automaticBankMatchEligible: row.instrumentKind === 'card' && !!lastFour && orders.length > 0,
    };
    if ((await digest(observationText(payment))) !== fingerprint) invalid();
    payments.push(payment);
  }
  const occurrences = new Map<string, number[]>();
  payments.forEach((payment) =>
    occurrences.set(payment.observationFingerprint, [
      ...(occurrences.get(payment.observationFingerprint) || []),
      payment.occurrence,
    ]),
  );
  for (const values of occurrences.values())
    if (!values.sort((a, b) => a - b).every((value, i) => value === i)) invalid();
  return {
    schemaVersion: 1,
    payments,
    orders,
    complete: raw.status === 'complete' && raw.paymentCoverageComplete === true && raw.orderCoverageComplete === true,
  };
}

export function groupBanks(records: BankRecord[]): BankGroup[] {
  const groups = new Map<string, BankRecord[]>();
  for (const record of records) {
    const key = record.transaction.xId || record.transaction.id;
    groups.set(key, [...(groups.get(key) || []), record]);
  }
  return [...groups].map(([key, records]) => ({
    key,
    records: records.sort((a, b) => (a.transaction.xIndex || 0) - (b.transaction.xIndex || 0)),
    amountMinorUnits: records.reduce((sum, record) => sum + Math.round(Number(record.transaction.amount) * 100), 0),
  }));
}
export function bankDate(value: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value || '');
  const iso = m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return null;
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}
export const isPostedGroup = (group: BankGroup) =>
  group.records.every((record) => !record.transaction.status || record.transaction.status.toLowerCase() === 'posted');
export function automaticMatches(
  payments: AmazonPayment[],
  banks: BankRecord[],
): { payment: AmazonPayment; group: BankGroup }[] {
  const used = new Set(banks.flatMap((record) => paymentIds(record.transaction)));
  const semanticKey = (p: AmazonPayment) =>
    JSON.stringify([
      p.type,
      p.currency,
      p.amountMinorUnits,
      p.instrumentKind,
      p.instrumentName,
      p.lastFour,
      p.orders.map((o) => o.orderId).sort(),
    ]);
  const semanticCounts = new Map<string, number>();
  payments.forEach((p) => semanticCounts.set(semanticKey(p), (semanticCounts.get(semanticKey(p)) || 0) + 1));
  const available = payments.filter(
    (p) =>
      p.automaticBankMatchEligible &&
      !used.has(p.id) &&
      semanticCounts.get(semanticKey(p)) === 1 &&
      !p.linkedTransactionPaths?.length,
  );
  const options = groupBanks(banks)
    .filter(
      (group) =>
        isPostedGroup(group) &&
        group.records.some((r) => /amazon|amzn/i.test(r.transaction.description)) &&
        group.records.every((r) => !paymentIds(r.transaction).length && !r.transaction.amazonAutoMatchDisabled),
    )
    .map((group) => ({
      group,
      payments: available.filter(
        (p) =>
          group.amountMinorUnits === (p.type === 'charge' ? -1 : 1) * p.amountMinorUnits &&
          group.records.every((r) => {
            const date = bankDate(r.transaction.date);
            return date && Math.abs(Date.parse(date) - Date.parse(p.date)) <= 7 * 86400000;
          }),
      ),
    }));
  const candidateCounts = new Map<string, number>();
  options.forEach((option) =>
    option.payments.forEach((p) => candidateCounts.set(p.id, (candidateCounts.get(p.id) || 0) + 1)),
  );
  return options
    .filter((option) => option.payments.length === 1 && candidateCounts.get(option.payments[0].id) === 1)
    .map((option) => ({ payment: option.payments[0], group: option.group }));
}
export function mergeOrder(previous: AmazonOrder | undefined, incoming: AmazonOrder): AmazonOrder {
  if (!previous) return incoming;
  const sameItems =
    previous.items.length === incoming.items.length &&
    previous.items.every(
      (item, i) => item.title === incoming.items[i].title && item.productUrl === incoming.items[i].productUrl,
    );
  return {
    ...incoming,
    summary: { ...previous.summary, ...incoming.summary },
    items: incoming.items.map((item, i) =>
      sameItems
        ? {
            ...item,
            quantity: item.quantity ?? previous.items[i].quantity,
            unitPriceMinorUnits: item.unitPriceMinorUnits ?? previous.items[i].unitPriceMinorUnits,
            refundStatus: item.refundStatus ?? previous.items[i].refundStatus,
          }
        : item,
    ),
  };
}
export function amazonSearchText(payment: AmazonPayment, orders: AmazonOrder[]): string {
  const ids = new Set(payment.orders.map((o) => o.orderId));
  return [
    payment.date,
    (payment.amountMinorUnits / 100).toFixed(2),
    payment.type,
    payment.merchant,
    ...ids,
    ...orders.filter((order) => ids.has(order.orderId)).flatMap((order) => order.items.map((item) => item.title)),
  ]
    .filter(Boolean)
    .join(' ');
}
