import moment from 'moment';
import { ICategory, ITransaction } from '../core/dataTypes';
import { buildSummary, isPending } from '../summary/summary-model';

export function reportMonths(end: string, count: number) {
  const last = moment(end, 'YYYY-MM', true);
  if (!last.isValid() || ![3, 6, 12].includes(count)) return [];
  return Array.from({ length: count }, (_, i) => {
    const date = last.clone().subtract(count - i - 1, 'month');
    return { key: date.format('MMYYYY'), label: date.format('MMM YYYY'), complete: date.isBefore(moment(), 'month') };
  });
}

export function monthSpend(categories: ICategory[], transactions: ITransaction[]) {
  if (!categories.length && !transactions.length) return null;
  const values = new Map<string, number>();
  const names = new Set<string>();
  const labels = new Map<string, string>();
  // Resolve the exact monthly name like Summary, then group monthly copies by their persistent key.
  const summary = buildSummary(categories, transactions);
  for (const view of summary.reportCats) {
    const name = view.kind === 'uncategorized' ? '' : view.category.name;
    if (names.has(name)) continue;
    names.add(name);
    const key =
      view.kind === 'uncategorized'
        ? 'uncategorized'
        : view.category.categoryKey
          ? 'id:' + view.category.categoryKey
          : 'name:' + name.trim().toLowerCase();
    labels.set(key, view.category.name);
    values.set(key, (values.get(key) ?? 0) + Math.round(view.category.spent * 100));
  }
  const unmatched = transactions.filter(
    (t) => !isPending(t) && !names.has(t.category) && t.category?.toUpperCase() !== 'INCOME',
  );
  return { values, labels, income: Math.round(summary.actualIncome * 100), unmatched: unmatched.length };
}

export type Spend = ReturnType<typeof monthSpend>;

export function reportRows(months: ReturnType<typeof reportMonths>, data: Spend[], selected: Set<string>) {
  const labels = new Map<string, string>();
  for (const spend of data) {
    spend?.labels.forEach((name, key) => labels.set(key, name));
  }
  const completed = months.filter((m, i) => m.complete && data[i]).length;
  function row(key: string, name: string, amounts: number[]) {
    const total = amounts.reduce((sum, value) => sum + (value ?? 0), 0);
    const average = completed
      ? amounts.reduce((sum, value, i) => sum + (months[i].complete ? (value ?? 0) : 0), 0) / completed
      : null;
    return { key, name, amounts, total, average };
  }

  const rows = Array.from(labels, ([key, name]) =>
    row(
      key,
      name,
      data.map((d) => (d ? (d.values.get(key) ?? 0) : null)),
    ),
  ).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const picked = rows.filter((r) => selected.has(r.key));
  const spending = (items: typeof rows) =>
    data.map((d, i) => (d ? items.reduce((sum, r) => sum + r.amounts[i], 0) : null));
  const total = row('total', 'Total spending', spending(rows));
  const income = row(
    'income',
    'Income',
    data.map((d) => (d ? d.income : null)),
  );
  const selection = row('selection', 'Selected spending', spending(picked));
  const net = row(
    'net',
    picked.length ? 'Income minus selected spending' : 'Net income',
    income.amounts.map((amount, i) =>
      amount === null ? null : amount - (picked.length ? selection : total).amounts[i],
    ),
  );
  return {
    rows,
    picked,
    total,
    income,
    selection,
    net,
    unmatched: data.reduce((sum, d) => sum + (d?.unmatched ?? 0), 0),
  };
}
