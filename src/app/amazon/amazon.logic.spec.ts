import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import {
  automaticMatches,
  bankDate,
  groupBanks,
  mergeOrder,
  observationText,
  validateAmazonImport,
} from './amazon.logic';
import { AmazonOrder, AmazonPayment, BankRecord } from './amazon.models';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
afterAll(() => vi.unstubAllGlobals());

const order: AmazonOrder = {
  orderId: '111-0000000-0000001',
  orderUrl: 'https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001',
  orderDate: '2026-12-01',
  currency: 'USD',
  items: [{ title: 'Example item', quantity: null, unitPriceMinorUnits: 1200, productUrl: null, refundStatus: null }],
  summary: { total: 1200 },
  otherTotals: [],
  itemAllocation: 'full-order-unconfirmed',
};
const payment = (overrides: Partial<AmazonPayment> = {}): AmazonPayment => ({
  id: 'payment1',
  marketplace: 'amazon.com',
  currency: 'USD',
  dateSource: 'wallet',
  date: '2026-12-03',
  type: 'charge',
  status: 'completed',
  amountMinorUnits: 1200,
  orders: [{ orderId: order.orderId, orderUrl: order.orderUrl }],
  instrumentKind: 'card',
  instrumentName: 'Visa',
  lastFour: '0001',
  merchant: 'AMZN Mktp US',
  sourcePaymentId: null,
  observationFingerprint: '',
  occurrence: 0,
  automaticBankMatchEligible: true,
  ...overrides,
});
const bank = (id = 'bank1', overrides: any = {}): BankRecord => ({
  path: `monthsPK/122026/transactions/${id}`,
  month: '122026',
  transaction: {
    id,
    date: '12/04/2026',
    amount: -12,
    description: 'AMZN Mktp US',
    category: 'Household',
    notes: '',
    status: 'Posted',
    ...overrides,
  },
});
async function payload(payments = [payment()], orders = [order]) {
  const signed = [];
  for (const p of payments) {
    const bytes = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(observationText(p)));
    signed.push({
      ...p,
      observationFingerprint: Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join(''),
    });
  }
  return {
    schemaVersion: 1,
    source: 'amazon.com-wallet-dom',
    status: 'complete',
    paymentCoverageComplete: true,
    orderCoverageComplete: true,
    payments: signed,
    orders,
  };
}

describe('Amazon collection validation and stable import identity', () => {
  it('rebuilds sanitized records with deterministic IDs across repeat imports', async () => {
    const input = await payload();
    Object.assign(input.payments[0], {
      token: 'never store',
      linkedGroupId: 'untrusted',
      linkedTransactionPaths: ['fake'],
    });
    const first = await validateAmazonImport(input);
    const second = await validateAmazonImport(input);
    expect(first).toEqual(second);
    expect(first.payments[0].id).toMatch(/^[a-f0-9]{64}-0$/);
    expect(first.payments[0]).not.toHaveProperty('token');
    expect(first.payments[0]).not.toHaveProperty('linkedGroupId');
    expect(first.orders[0].items[0].quantity).toBeNull();
    expect(first.complete).toBe(true);
  });
  it('rejects altered payment observations and repeated occurrence slots', async () => {
    const input = await payload();
    input.payments[0].amountMinorUnits++;
    await expect(validateAmazonImport(input)).rejects.toThrow();
    const duplicate = await payload();
    duplicate.payments.push({ ...duplicate.payments[0] });
    await expect(validateAmazonImport(duplicate)).rejects.toThrow();
  });
  it('preserves identical real observations as separate occurrences', async () => {
    const result = await validateAmazonImport(await payload([payment(), payment({ occurrence: 1 })]));
    expect(result.payments).toHaveLength(2);
    expect(result.payments[0].id).not.toBe(result.payments[1].id);
    await expect(validateAmazonImport(await payload([payment({ occurrence: 1 })]))).rejects.toThrow();
  });
  it('rejects unsafe product destinations and invalid dates', async () => {
    const input = await payload();
    input.orders = [{ ...order, items: [{ ...order.items[0], productUrl: 'https://attacker.example/item' }] }];
    await expect(validateAmazonImport(input)).rejects.toThrow();
    await expect(validateAmazonImport(await payload([payment({ date: '2026-02-31' })]))).rejects.toThrow();
  });
  it('retains partial collections without inventing missing order details', async () => {
    const input = await payload([payment()], []);
    input.status = 'partial';
    const result = await validateAmazonImport(input);
    expect(result.complete).toBe(false);
    expect(result.orders).toEqual([]);
    expect(result.payments).toHaveLength(1);
  });
});
describe('automatic matching', () => {
  it('matches a unique exact signed amount within seven dates', () => {
    expect(automaticMatches([payment()], [bank()])).toHaveLength(1);
    expect(automaticMatches([payment()], [bank('a', { date: '12/11/2026' })])).toEqual([]);
  });
  it('leaves either direction of ambiguous matching unlinked', () => {
    expect(automaticMatches([payment()], [bank(), bank('other')])).toEqual([]);
    expect(
      automaticMatches(
        [payment(), payment({ id: 'p2', orders: [{ orderId: '111-0000000-0000002', orderUrl: order.orderUrl }] })],
        [bank()],
      ),
    ).toEqual([]);
  });
  it('leaves semantically repeated observations on changed source dates unlinked', () => {
    expect(automaticMatches([payment(), payment({ id: 'p2', date: '2026-12-04' })], [bank()])).toEqual([]);
  });
  it('excludes pending, gift cards, manually unlinked and reserved payments', () => {
    expect(automaticMatches([payment()], [bank('a', { status: 'Pending' })])).toEqual([]);
    expect(
      automaticMatches([payment({ instrumentKind: 'gift-card', automaticBankMatchEligible: false })], [bank()]),
    ).toEqual([]);
    expect(automaticMatches([payment()], [bank('a', { amazonAutoMatchDisabled: true })])).toEqual([]);
    expect(automaticMatches([payment({ linkedTransactionPaths: ['elsewhere'] })], [bank()])).toEqual([]);
    expect(automaticMatches([payment()], [bank('a', { description: 'Local store' })])).toEqual([]);
  });
  it('matches refunds by positive amount and never to a charge', () => {
    expect(automaticMatches([payment({ type: 'refund' })], [bank('a', { amount: 12 })])).toHaveLength(1);
    expect(automaticMatches([payment({ type: 'refund' })], [bank()])).toEqual([]);
  });
  it('sums split records even across budget months', () => {
    const records = [
      bank('a', { xId: 'a', xIndex: 0, amount: -5 }),
      { ...bank('b', { xId: 'a', xIndex: 1, amount: -7 }), month: '112026', path: 'monthsPK/112026/transactions/b' },
    ];
    expect(groupBanks(records)[0].amountMinorUnits).toBe(-1200);
    expect(automaticMatches([payment()], records)).toHaveLength(1);
  });
});
it('richer order data is preserved when a later extraction has unknown quantity or price', () => {
  const previous = { ...order, items: [{ ...order.items[0], quantity: 2, refundStatus: 'refunded' as const }] };
  const merged = mergeOrder(previous, { ...order, items: [{ ...order.items[0], unitPriceMinorUnits: null }] });
  expect(merged.items[0]).toMatchObject({ quantity: 2, unitPriceMinorUnits: 1200, refundStatus: 'refunded' });
});
it('bank dates are calendar dates and reject impossible dates', () => {
  expect(bankDate('2/3/2026')).toBe('2026-02-03');
  expect(bankDate('02/31/2026')).toBeNull();
});

const privateExport = '.scratch/amazon-transaction-context/budgetapp-amazon-2026-12-19.json';
it.skipIf(!existsSync(privateExport))(
  'accepts the live collection with the actual app importer, without exposing source records',
  async () => {
    const result = await validateAmazonImport(JSON.parse(readFileSync(privateExport, 'utf8')));
    expect(result.complete).toBe(true);
    expect(result.payments).toHaveLength(97);
    expect(result.orders).toHaveLength(72);
    expect(new Set(result.payments.map((p) => p.id)).size).toBe(97);
  },
);

it('validates legacy masked labels and rebuilds the same IDs as separate card fields', async () => {
  const legacy = payment({ instrumentKind: 'unknown', instrumentName: 'Visa •••• 0001', lastFour: null });
  const old = await payload([legacy, { ...legacy, occurrence: 1 }]);
  const current = await payload([payment(), payment({ occurrence: 1 })]);
  expect(await validateAmazonImport(old)).toEqual(await validateAmazonImport(current));
  old.payments[0].instrumentName = 'Visa •••• 9999';
  await expect(validateAmazonImport(old)).rejects.toThrow();
});

it('keeps gift cards and unsupported labels ineligible for bank matching', async () => {
  const input = await payload([
    payment({ instrumentKind: 'gift-card', instrumentName: 'Amazon Gift Card', lastFour: null }),
    payment({ instrumentKind: 'unknown', instrumentName: 'Other 0001', lastFour: null }),
  ]);
  const { payments } = await validateAmazonImport(input);
  expect(payments.map((p) => p.instrumentKind)).toEqual(['gift-card', 'unknown']);
  expect(payments.every((p) => !p.automaticBankMatchEligible)).toBe(true);
});
