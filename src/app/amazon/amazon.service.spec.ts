import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { observationText } from './amazon.logic';
import { BehaviorSubject } from 'rxjs';
const memory = vi.hoisted(() => ({ watch: vi.fn(), reads: [] as string[], documents: new Map<string, any>() }));
vi.mock('firebase/firestore', async (importOriginal) => {
  const original = await importOriginal<any>();
  const reference = (path: string) => ({ path, id: path.split('/').at(-1), parent: { id: path.split('/').at(-2) } });
  return {
    ...original,
    query: (ref: any, ...filters: unknown[]) => ({ path: ref.path, filters }),
    where: (...args: unknown[]) => args,
    documentId: () => 'id',
    onSnapshot: memory.watch,
    collection: (_db: any, ...parts: string[]) => reference(parts.join('/')),
    getDocs: async (ref: any) => {
      memory.reads.push(ref.path);
      return {
        docs: [...memory.documents]
          .filter(([key]) => key.startsWith(ref.path + '/'))
          .map(([key, value]) => ({ id: reference(key).id, ref: reference(key), data: () => value })),
      };
    },
    doc: (_firestore: any, ...parts: string[]) => reference(parts.join('/')),
    runTransaction: async (_firestore: any, work: any) => {
      const staged = new Map([...memory.documents].map(([key, value]) => [key, structuredClone(value)]));
      let writing = false;
      const tx = {
        get: async (ref: any) => {
          if (writing) throw new Error('Read after write');
          memory.reads.push(ref.path);
          const value = staged.get(ref.path);
          return {
            id: ref.id,
            ref,
            exists: () => value !== undefined,
            data: () => (value === undefined ? undefined : structuredClone(value)),
          };
        },
        set: (ref: any, value: any, options: any) => {
          writing = true;
          staged.set(
            ref.path,
            options?.merge ? { ...staged.get(ref.path), ...structuredClone(value) } : structuredClone(value),
          );
        },
        update: (ref: any, value: any) => {
          writing = true;
          if (!staged.has(ref.path)) throw new Error('Missing doc');
          staged.set(ref.path, { ...staged.get(ref.path), ...structuredClone(value) });
        },
        delete: (ref: any) => {
          writing = true;
          staged.delete(ref.path);
        },
      };
      const result = await work(tx);
      memory.documents = staged;
      return result;
    },
  };
});
let doc: typeof import('firebase/firestore').doc;
let AmazonService: typeof import('./amazon.service').AmazonService;
beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.resetModules();
  ({ AmazonService } = await import('./amazon.service'));
  ({ doc } = await import('firebase/firestore'));
});
afterAll(() => vi.unstubAllGlobals());
afterEach(() => vi.useRealTimers());
import { AmazonPayment, BankRecord } from './amazon.models';
const path = 'monthsPK/122026/transactions/bank';
const payment: AmazonPayment = {
  id: 'payment',
  marketplace: 'amazon.com',
  currency: 'USD',
  dateSource: 'wallet',
  date: '2026-12-03',
  type: 'charge',
  status: 'completed',
  amountMinorUnits: 1200,
  orders: [],
  instrumentKind: 'card',
  instrumentName: 'Visa',
  lastFour: '0001',
  merchant: 'Amazon',
  sourcePaymentId: null,
  observationFingerprint: 'x',
  occurrence: 0,
  automaticBankMatchEligible: true,
};
const transaction = {
  id: 'bank',
  date: '12/04/2026',
  amount: -12,
  description: 'Amazon',
  notes: 'Keep these notes',
  category: 'Household',
  status: 'Posted',
};
let service: import('./amazon.service').AmazonService;
function bankRecord(p = path, t: any = transaction): BankRecord {
  return { path: p, month: p.split('/')[1], transaction: { ...t } };
}

function seed(records = [bankRecord()], payments = [payment]) {
  service.banks.next(records);
  service.payments.next(payments);
  records.forEach((r) => {
    const { id, ...data } = r.transaction;
    memory.documents.set(r.path, data);
  });
  payments.forEach((p) => memory.documents.set('amazonPayments/' + p.id, { ...p }));
}

beforeEach(() => {
  memory.watch.mockReset();
  memory.documents.clear();
  memory.reads = [];
  service = Object.create(AmazonService.prototype);
  Object.assign(service, {
    zone: { run: (fn: () => void) => fn() },
    firestore: {},
    auth: { currentUser: { uid: 'user' } },
    uid: 'user',
    banks: new BehaviorSubject([]),
    payments: new BehaviorSubject([]),
    orders: new BehaviorSubject([]),
    busy: new BehaviorSubject(false),
    problem: new BehaviorSubject(''),
    generation: 0,
    historyVersion: 0,
    historyMonths: new Set(),
    watchedOrders: new Set(),
    pending: 0,
    subscriptions: [],
    loading: new BehaviorSubject(false),
  });
});
describe('atomic Amazon links and ordinary bank operations', () => {
  it('links without changing bank amounts, descriptions, categories or notes', async () => {
    seed();
    await service.link('bank', 'payment');
    const stored = memory.documents.get(path);
    const { id, ...original } = transaction;
    expect(stored).toMatchObject({
      ...original,
      amazonPaymentIds: ['payment'],
      amazonMatchMethod: 'manual',
      amazonAutoMatchDisabled: true,
    });
    expect(memory.documents.get('amazonPayments/payment').linkedTransactionPaths).toEqual([path]);
    expect(service.banks.value[0].transaction.amazonPaymentIds).toEqual(['payment']);
  });
  it('rejects a payment reserved elsewhere even with stale local snapshots', async () => {
    seed();
    memory.documents.get('amazonPayments/payment').linkedGroupId = 'other';
    memory.documents.get('amazonPayments/payment').linkedTransactionPaths = ['monthsPK/122026/transactions/other'];
    await expect(service.link('bank', 'payment')).rejects.toThrow('already linked');
    expect(memory.documents.get(path).amazonPaymentIds).toBeUndefined();
  });
  it('freshly checks automatic match amount inside the transaction', async () => {
    seed();
    memory.documents.get(path).amount = -20;
    await service.link('bank', 'payment', 'automatic');
    expect(memory.documents.get(path).amazonPaymentIds).toBeUndefined();
  });
  it('unlinks all split records and prevents automatic rematching', async () => {
    seed([
      bankRecord(path, { ...transaction, xId: 'bank', xIndex: 0, amount: -5 }),
      bankRecord('monthsPK/112026/transactions/split', {
        ...transaction,
        id: 'split',
        xId: 'bank',
        xIndex: 1,
        amount: -7,
      }),
    ]);
    await service.link('bank', 'payment');
    await service.unlink('bank', 'payment');
    expect(memory.documents.get(path).amazonPaymentIds).toEqual([]);
    expect(memory.documents.get('monthsPK/112026/transactions/split').amazonAutoMatchDisabled).toBe(true);
    expect(memory.documents.get('amazonPayments/payment').linkedTransactionPaths).toEqual([]);
  });
  it('ordinary stale editor saves and undo preserve current manual links', async () => {
    seed();
    await service.link('bank', 'payment');
    await service.writeBank('update', doc({} as any, path), {
      notes: 'Changed',
      amazonPaymentIds: [],
      amazonMatchMethod: null,
    });
    expect(memory.documents.get(path)).toMatchObject({
      notes: 'Changed',
      amazonPaymentIds: ['payment'],
      amazonMatchMethod: 'manual',
    });
    await service.writeBank('update', doc({} as any, path), { notes: 'Keep these notes' });
    expect(memory.documents.get(path).amazonPaymentIds).toEqual(['payment']);
  });
  it('new splits inherit latest links and deleting a split releases only its reference', async () => {
    seed();
    await service.link('bank', 'payment');
    const splitPath = 'monthsPK/122026/transactions/split';
    await service.writeBank('set', doc({} as any, splitPath), {
      ...transaction,
      id: 'split',
      xId: 'bank',
      amount: -5,
      amazonPaymentIds: [],
    });
    expect(memory.documents.get(splitPath).amazonPaymentIds).toEqual(['payment']);
    expect(memory.documents.get('amazonPayments/payment').linkedTransactionPaths).toEqual([path, splitPath]);
    await service.writeBank('delete', doc({} as any, splitPath));
    expect(memory.documents.get('amazonPayments/payment').linkedTransactionPaths).toEqual([path]);
  });
  it('month moves preserve latest links and move the reserved reference atomically', async () => {
    seed();
    await service.link('bank', 'payment');
    const target = 'monthsPK/012027/transactions/bank';
    await service.moveBank(doc({} as any, path), doc({} as any, target), { ...transaction, amazonPaymentIds: [] });
    expect(memory.documents.has(path)).toBe(false);
    expect(memory.documents.get(target).amazonPaymentIds).toEqual(['payment']);
    expect(memory.documents.get('amazonPayments/payment').linkedTransactionPaths).toEqual([target]);
  });
  it('deletion and restoration keep links unless payment was reassigned elsewhere', async () => {
    seed();
    await service.link('bank', 'payment');
    const old = memory.documents.get(path);
    await service.writeBank('delete', doc({} as any, path));
    await service.writeBank('set', doc({} as any, path), old);
    expect(memory.documents.get(path).amazonPaymentIds).toEqual(['payment']);
    await service.writeBank('delete', doc({} as any, path));
    Object.assign(memory.documents.get('amazonPayments/payment'), {
      linkedGroupId: 'other',
      linkedTransactionPaths: ['other'],
    });
    await expect(service.writeBank('set', doc({} as any, path), old)).rejects.toThrow('another transaction');
    expect(memory.documents.has(path)).toBe(false);
  });
});

it('repeat imports update the same local payment and preserve manual links', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 10));
  const bytes = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(observationText(payment)));
  const fingerprint = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  const imported = { ...payment, id: fingerprint + '-0', observationFingerprint: fingerprint };
  const input = {
    schemaVersion: 1,
    source: 'amazon.com-wallet-dom',
    status: 'complete',
    paymentCoverageComplete: true,
    orderCoverageComplete: true,
    payments: [imported],
    orders: [],
  };
  seed([bankRecord()], [imported]);
  await service.link('bank', imported.id);
  await service.importCollection(input);
  await service.importCollection(input);
  expect([...memory.documents.keys()].filter((key) => key.startsWith('amazonPayments/'))).toHaveLength(1);
  expect(memory.documents.get('amazonPayments/' + imported.id)).toMatchObject({
    linkedGroupId: 'bank',
    linkedTransactionPaths: [path],
  });
  expect(memory.documents.get(path).amazonPaymentIds).toEqual([imported.id]);
});

it('does not initiate Firestore history reads or listeners at login', () => {
  (service as any).start('signed-in');
  expect(memory.reads).toEqual([]);
  expect((service as any).subscriptions).toHaveLength(0);
});

it('scopes automatic links and linked context refresh to the sync months even with older cached rows', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 15));
  const incoming = { ...payment, orders: [{ orderId: '111-0000000-0000001', orderUrl: '' }] };
  const bytes = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(observationText(incoming)));
  const fingerprint = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  const imported = { ...incoming, id: fingerprint + '-0', observationFingerprint: fingerprint };
  const old = 'monthsPK/112026/transactions/old';
  seed(
    [bankRecord(), bankRecord(old, { ...transaction, id: 'old', date: '11/30/2026', amazonPaymentIds: ['another'] })],
    [imported],
  );
  await service.importCollection(
    { schemaVersion: 1, source: 'amazon.com-wallet-dom', status: 'partial', payments: [imported], orders: [] },
    15,
  );
  expect(memory.reads.filter((p) => p.startsWith('monthsPK/'))).toEqual(['monthsPK/122026/transactions', path]);
  expect(memory.documents.get(path).amazonPaymentIds).toEqual([imported.id]);
  expect(memory.documents.get(old).amazonSearchText).toBeUndefined();
});

it('uses inclusive local calendar dates across year and leap boundaries', async () => {
  const { syncWindow } = await import('./amazon.service');
  expect(syncWindow(30, new Date(2027, 0, 8))).toEqual({
    since: '2026-12-10',
    today: '2027-01-08',
    months: ['012027', '122026'],
  });
  expect(syncWindow(60, new Date(2028, 2, 1)).months).toEqual(['032028', '022028', '012028']);
  expect(() => syncWindow(90)).toThrow();
});

it('reuses the selected budget and reads only the prior month for linking', async () => {
  service.setSelectedMonth('012025', [{ id: 'current' } as any]);
  memory.documents.set('monthsPK/122024/transactions/previous', { description: 'December' });
  expect(service.linkMonths()).toEqual(['012025', '122024']);
  await service.loadLinkMonths();
  expect(memory.reads).toEqual(['monthsPK/122024/transactions']);
  expect(service.banks.value.map((r) => r.transaction.id)).toEqual(['current', 'previous']);
});

it('watches only requested payment months and referenced orders, ignoring stale callbacks', () => {
  const stop = vi.fn();
  memory.watch.mockReturnValue(stop);
  service.loadHistory('2027-01');
  expect(memory.watch.mock.calls[0][0]).toEqual({
    path: 'amazonPayments',
    filters: [
      ['date', '>=', '2027-01-01'],
      ['date', '<', '2027-02-01'],
    ],
  });
  const january = memory.watch.mock.calls[0][1];
  const snapshot = (date: string) => ({ docs: [{ id: date, data: () => ({ date, orders: [{ orderId: 'order' }] }) }] });
  january(snapshot('2027-01-01'));
  expect(memory.watch.mock.calls[1][0]).toEqual({ path: 'amazonOrders', filters: [['id', 'in', ['order']]] });
  memory.watch.mock.calls[1][1]({ docs: [] });
  expect(service.loading.value).toBe(false);
  service.loadHistory('2026-12');
  expect(memory.watch.mock.calls[2][0].filters).toEqual([
    ['date', '>=', '2026-12-01'],
    ['date', '<', '2027-01-01'],
  ]);
  memory.watch.mock.calls[2][1](snapshot('2026-12-31'));
  expect(memory.watch).toHaveBeenCalledTimes(4);
  expect(service.payments.value.map((p) => p.date)).toEqual(['2026-12-31']);
  service.loadHistory('2024-02');
  expect(stop).toHaveBeenCalledTimes(4);
  expect(memory.watch.mock.calls[4][0].filters).toEqual([
    ['date', '>=', '2024-02-01'],
    ['date', '<', '2024-03-01'],
  ]);
  january(snapshot('2027-01-01'));
  expect(service.payments.value).toEqual([]);
});

it('keeps a repaired payment at its existing ID and uses that ID when linking across repeat syncs', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 15));
  const card = { ...payment, orders: [{ orderId: '111-0000000-0000001', orderUrl: '' }] };
  const legacy = { ...card, instrumentName: 'Visa •••• 0001', instrumentKind: 'unknown' as const, lastFour: null };
  const fingerprint = (p: AmazonPayment) =>
    webcrypto.subtle
      .digest('SHA-256', new TextEncoder().encode(observationText(p)))
      .then((b) => Buffer.from(b).toString('hex'));
  const id = (await fingerprint(legacy)) + '-0';
  seed([bankRecord()], [{ ...legacy, id, observationFingerprint: await fingerprint(legacy) }]);
  const input = {
    schemaVersion: 1,
    source: 'amazon.com-wallet-dom',
    status: 'partial',
    orders: [],
    payments: [{ ...card, observationFingerprint: await fingerprint(card) }],
  };
  await service.importCollection(input, 15);
  await service.importCollection(input, 15);
  expect([...memory.documents.keys()].filter((k) => k.startsWith('amazonPayments/'))).toEqual(['amazonPayments/' + id]);
  expect(memory.documents.get('amazonPayments/' + id)).toMatchObject({
    instrumentKind: 'card',
    instrumentName: 'Visa',
    lastFour: '0001',
    automaticBankMatchEligible: true,
    linkedTransactionPaths: [path],
  });
  expect(memory.documents.get(path).amazonPaymentIds).toEqual([id]);
});
