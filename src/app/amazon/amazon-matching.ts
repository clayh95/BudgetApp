import { AmazonOrder, AmazonPayment, BankGroup, BankRecord, paymentIds } from './amazon.models';

const toleranceDays = 7;
export function paymentWindow(month: string) {
  const year = Number(month.slice(2));
  const index = Number(month.slice(0, 2)) - 1;
  const iso = (m: number, d: number) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
  return { start: iso(index, 1 - toleranceDays), end: iso(index + 1, toleranceDays) };
}

export function bankLinkFields(ids: string[], method: 'manual' | 'automatic', searchText: string) {
  return {
    amazonPaymentIds: ids,
    amazonMatchMethod: method,
    amazonAutoMatchDisabled: method === 'manual',
    amazonSearchText: searchText,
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
  const used = new Set<string>();
  banks.forEach((record) => paymentIds(record.transaction).forEach((id) => used.add(id)));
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
            return date && Math.abs(Date.parse(date) - Date.parse(p.date)) <= toleranceDays * 86400000;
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
export function amazonSearchText(payment: AmazonPayment, orders: AmazonOrder[]): string {
  const ids = new Set(payment.orders.map((o) => o.orderId));
  return [
    payment.date,
    (payment.amountMinorUnits / 100).toFixed(2),
    payment.type,
    payment.merchant,
    ...ids,
    ...orders.filter((order) => ids.has(order.orderId)).map((order) => order.items.map((item) => item.title).join(' ')),
  ]
    .filter(Boolean)
    .join(' ');
}
