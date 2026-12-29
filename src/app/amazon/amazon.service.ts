import { Injectable, NgZone } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { BehaviorSubject } from 'rxjs';
import {
  collection,
  getDocs,
  getDoc,
  query,
  where,
  doc,
  documentId,
  Query,
  QueryDocumentSnapshot,
  DocumentData,
  DocumentReference,
  onSnapshot,
  runTransaction,
} from 'firebase/firestore';
import { ITransaction } from '../core/dataTypes';
import { AmazonOrder, AmazonPayment, BankGroup, BankRecord, amazonFields, paymentIds } from './amazon.models';
import {
  amazonSearchText,
  automaticMatches,
  bankLinkFields,
  paymentWindow,
  groupBanks,
  isPostedGroup,
  mergeOrder,
  legacyMaskedId,
  validateAmazonImport,
} from './amazon.logic';

function monthKey(date: Date) {
  return String(date.getMonth() + 1).padStart(2, '0') + date.getFullYear();
}

export function syncWindow(days: number, now = new Date()) {
  if (![15, 30, 60].includes(days)) throw new Error('Choose 15, 30 or 60 days.');
  const cursor = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const today = cursor.toISOString().slice(0, 10);
  const months = new Set<string>();
  for (let i = 0; i < days; i++) {
    if (i) cursor.setUTCDate(cursor.getUTCDate() - 1);
    months.add(String(cursor.getUTCMonth() + 1).padStart(2, '0') + cursor.getUTCFullYear());
  }
  return { months: [...months], since: cursor.toISOString().slice(0, 10), today };
}

@Injectable({ providedIn: 'root' })
export class AmazonService {
  payments = new BehaviorSubject<AmazonPayment[]>([]);

  orders = new BehaviorSubject<AmazonOrder[]>([]);

  banks = new BehaviorSubject<BankRecord[]>([]);

  loading = new BehaviorSubject(true);

  problem = new BehaviorSubject('');

  busy = new BehaviorSubject(false);

  private uid: string | null = null;

  private generation = 0;

  private subscriptions: (() => void)[] = [];

  private historyVersion = 0;

  private pending = 0;

  private historyMonth = '';

  private watchedOrders = new Set<string>();

  private historyRequested = false;

  private selectedMonth = '';

  constructor(
    private firestore: Firestore,
    private auth: Auth,
    private zone: NgZone,
  ) {
    authState(auth).subscribe((user) => this.start(user?.uid || null));
  }

  private start(uid: string | null) {
    this.generation++;
    this.uid = uid;

    this.resetHistory();
    this.banks.next([]);
    if (uid && this.historyRequested) {
      if (this.historyMonth) this.watchMonth(this.historyMonth);
      else this.loadHistory();
    }
  }

  private resetHistory() {
    this.historyVersion++;
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
    this.subscriptions = [];
    this.watchedOrders.clear();
    this.pending = 0;
    this.payments.next([]);
    this.orders.next([]);
    this.loading.next(false);
    this.problem.next('');
  }

  closeHistory() {
    this.historyRequested = false;
    this.historyMonth = '';
    this.resetHistory();
  }

  private watch(ref: Query, receive: (docs: QueryDocumentSnapshot[]) => void) {
    const version = this.historyVersion;
    let initial = true;
    this.pending++;
    this.loading.next(true);
    const ready = () => {
      if (!initial) return;
      initial = false;
      this.loading.next(--this.pending > 0);
    };
    this.subscriptions.push(
      onSnapshot(
        ref,
        (snapshot) =>
          this.zone.run(() => {
            if (version !== this.historyVersion) return;
            receive(snapshot.docs);
            ready();
          }),
        () =>
          this.zone.run(() => {
            if (version !== this.historyVersion) return;
            ready();
            this.problem.next('Amazon data could not be loaded. Check your connection and sign-in.');
          }),
      ),
    );
  }

  loadHistory(month?: string) {
    if (month) {
      this.closeHistory();
      this.historyMonth = month;
      this.historyRequested = true;
      if (this.uid) this.watchMonth(month);
      return;
    }
    // The transaction editor has its own cross-month payment picker.
    this.historyRequested = true;
    if (!this.uid || this.subscriptions.length) return;
    this.watch(collection(this.firestore, 'amazonPayments'), (docs) =>
      this.payments.next(docs.map((d) => ({ ...d.data(), id: d.id }) as AmazonPayment)),
    );
    this.watch(collection(this.firestore, 'amazonOrders'), (docs) =>
      this.orders.next(docs.map((d) => d.data() as AmazonOrder)),
    );
  }

  private watchMonth(month: string) {
    const [year, number] = month.split('-').map(Number);
    const nextMonth = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
    const payments = query(
      collection(this.firestore, 'amazonPayments'),
      where('date', '>=', month + '-01'),
      where('date', '<', nextMonth),
    );
    this.watch(payments, (docs) => {
      const rows = docs.map((d) => ({ ...d.data(), id: d.id }) as AmazonPayment);
      const ids = new Set(rows.flatMap((p) => p.orders.map((o) => o.orderId)));
      const missing = [...ids].filter((id) => !this.watchedOrders.has(id));
      // An order may predate the payment or be shared by several charges.
      for (let i = 0; i < missing.length; i += 30) {
        const batch = missing.slice(i, i + 30);
        batch.forEach((id) => this.watchedOrders.add(id));
        this.watch(query(collection(this.firestore, 'amazonOrders'), where(documentId(), 'in', batch)), (orders) => {
          this.orders.next([
            ...this.orders.value.filter((o) => !batch.includes(o.orderId)),
            ...orders.map((d) => d.data() as AmazonOrder),
          ]);
        });
      }
      this.payments.next(rows);
    });
  }

  setSelectedMonth(month: string, transactions: ITransaction[]) {
    const retained = this.selectedMonth === month ? this.banks.value.filter((r) => r.month !== month) : [];
    this.selectedMonth = month;
    this.banks.next([
      ...retained,
      ...transactions.map((transaction) => ({
        month,
        path: 'monthsPK/' + month + '/transactions/' + transaction.id,
        transaction,
      })),
    ]);
  }

  private async readMonths(months: string[]) {
    this.requireUser();
    const generation = this.generation;
    const snapshots = await Promise.all(
      months.map((month) => getDocs(collection(this.firestore, 'monthsPK', month, 'transactions'))),
    );
    if (generation !== this.generation) throw new Error('Sign-in changed.');
    return snapshots.flatMap((snapshot, i) =>
      snapshot.docs.map((d) => ({
        path: d.ref.path,
        month: months[i],
        transaction: { ...d.data(), id: d.id } as ITransaction,
      })),
    );
  }

  recentMonths() {
    const now = new Date();
    return [now, new Date(now.getFullYear(), now.getMonth() - 1, 1)].map(monthKey);
  }

  linkMonths() {
    const month = this.selectedMonth;
    const previous = new Date(Number(month.slice(2)), Number(month.slice(0, 2)) - 2, 1);
    return [month, monthKey(previous)];
  }

  async loadLinkMonths() {
    const [selected, previous] = this.linkMonths();
    const records = await this.readMonths([previous]);
    if (selected !== this.selectedMonth) return;
    this.banks.next([...this.banks.value.filter((r) => r.month === selected), ...records]);
  }

  async loadLinked(payment: AmazonPayment) {
    this.requireUser();
    const generation = this.generation;
    const paths = payment.linkedTransactionPaths || [];
    const docs = await Promise.all(
      paths
        .filter((path) => /^monthsPK\/\d{6}\/transactions\/[^/]+$/.test(path))
        .map((path) => getDoc(doc(this.firestore, path))),
    );
    if (generation !== this.generation) return;
    const records = docs.flatMap((d) =>
      d.exists()
        ? [
            {
              path: d.ref.path,
              month: d.ref.path.split('/')[1],
              transaction: { ...d.data(), id: d.id } as ITransaction,
            },
          ]
        : [],
    );
    this.banks.next([...this.banks.value.filter((r) => !paths.includes(r.path)), ...records]);
  }

  private requireUser() {
    if (!this.uid || this.auth.currentUser?.uid !== this.uid) throw new Error('Sign in to BudgetApp first.');
  }

  async matchBankImport(month: string) {
    if (!this.recentMonths().includes(month)) return;
    this.requireUser();
    const generation = this.generation;
    const { start, end } = paymentWindow(month);
    const snapshot = await getDocs(
      query(collection(this.firestore, 'amazonPayments'), where('date', '>=', start), where('date', '<=', end)),
    );
    if (generation !== this.generation || snapshot.empty) return;
    const payments = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as AmazonPayment);
    const banks = await this.readMonths([month]);
    await this.matchScope(payments, banks);
  }

  private async matchScope(payments: AmazonPayment[], banks: BankRecord[]) {
    const generation = this.generation;
    for (const match of automaticMatches(payments, banks)) {
      if (generation !== this.generation) throw new Error('Sign-in changed.');
      await this.link(match.group.key, match.payment.id, 'automatic', { payments, banks });
    }
  }

  groups(): BankGroup[] {
    return groupBanks(this.banks.value);
  }

  linkedGroups(paymentId: string): BankGroup[] {
    return this.groups().filter((group) =>
      group.records.some((record) => paymentIds(record.transaction).includes(paymentId)),
    );
  }

  payment(id: string) {
    return this.payments.value.find((payment) => payment.id === id);
  }

  order(id: string) {
    return this.orders.value.find((order) => order.orderId === id);
  }

  paymentTitle(payment: AmazonPayment) {
    return (
      payment.orders.flatMap((ref) => this.order(ref.orderId)?.items.map((item) => item.title) || []).join(', ') ||
      payment.orders.map((ref) => 'Order …' + ref.orderId.slice(-4)).join(', ') ||
      'Amazon payment'
    );
  }

  paymentSearch(payment: AmazonPayment) {
    return amazonSearchText(payment, this.orders.value);
  }

  async importCollection(value: unknown, days = 30): Promise<{ payments: number; orders: number; complete: boolean }> {
    this.requireUser();
    if (this.busy.value) throw new Error('An Amazon import is already running.');
    this.busy.next(true);
    const generation = this.generation;
    try {
      const incoming = await validateAmazonImport(value);
      const range = syncWindow(days);
      const requested = (value as { days?: number }).days;
      const window = requested && [15, 30, 60].includes(requested) && requested < days ? syncWindow(requested) : range;
      incoming.payments = incoming.payments.filter((p) => p.date >= window.since && p.date <= window.today);
      const orderIds = new Set(incoming.payments.flatMap((p) => p.orders.map((o) => o.orderId)));
      incoming.orders = incoming.orders.filter((o) => orderIds.has(o.orderId));
      const previous = new Map(this.orders.value.map((order) => [order.orderId, order]));
      const legacyIds = new Map(
        await Promise.all(incoming.payments.map(async (p) => [p.id, await legacyMaskedId(p)] as const)),
      );
      const resolvedIds = new Map<string, string>();
      const documents = [
        ...incoming.orders.map((order) => ({
          ref: doc(this.firestore, 'amazonOrders', order.orderId),
          data: mergeOrder(previous.get(order.orderId), order),
        })),
        ...incoming.payments.map((payment) => {
          const { id, ...data } = payment;
          return { ref: doc(this.firestore, 'amazonPayments', id), data };
        }),
      ];
      // Idempotent chunks preserve earlier committed records if a later chunk is interrupted.
      for (let i = 0; i < documents.length; i += 200) {
        this.requireUser();
        if (generation !== this.generation) throw new Error('Sign-in changed during import. Retry after signing in.');
        const chunk = documents.slice(i, i + 200);
        const written = await runTransaction(this.firestore, async (tx) => {
          // Serialize imports while merging richer order details from the current database state.
          const snapshots = await Promise.all(chunk.map((entry) => tx.get(entry.ref)));
          // Only probe the alternative ID for a new card. Honor an existing canonical record first.
          const targets = await Promise.all(
            chunk.map(async ({ ref }, index) => {
              const legacy = legacyIds.get(ref.id);
              if (!legacy || snapshots[index].exists()) return ref;
              const alternate = doc(this.firestore, 'amazonPayments', legacy);
              return (await tx.get(alternate)).exists() ? alternate : ref;
            }),
          );
          chunk.forEach((entry, index) => {
            const current = snapshots[index].data();
            const data =
              entry.ref.parent.id === 'amazonOrders'
                ? mergeOrder(current as AmazonOrder | undefined, entry.data as AmazonOrder)
                : entry.data;
            tx.set(targets[index], { ...data, lastCollectedAt: new Date().toISOString() }, { merge: true });
          });
          return targets;
        });
        written.forEach((ref, index) => resolvedIds.set(chunk[index].ref.id, ref.id));
      }
      if (generation !== this.generation) throw new Error('Sign-in changed.');
      if (incoming.payments.length) {
        const banks = await this.readMonths(window.months);
        const payments = incoming.payments.map((p) => {
          const id = resolvedIds.get(p.id) ?? p.id;
          return { ...this.payment(id), ...p, id };
        });
        await this.refreshLinkedSearch(payments, incoming.orders, banks);
        if (generation !== this.generation) throw new Error('Sign-in changed.');
        await this.matchScope(payments, banks);
      }
      this.problem.next('');
      return { payments: incoming.payments.length, orders: incoming.orders.length, complete: incoming.complete };
    } finally {
      this.busy.next(false);
    }
  }

  private async refreshLinkedSearch(payments: AmazonPayment[], orders: AmazonOrder[], banks: BankRecord[]) {
    const allPayments = new Map(this.payments.value.map((p) => [p.id, p]));
    payments.forEach((p) => allPayments.set(p.id, p));
    const allOrders = new Map(this.orders.value.map((o) => [o.orderId, o]));
    orders.forEach((o) => allOrders.set(o.orderId, mergeOrder(allOrders.get(o.orderId), o)));
    const imported = new Set(payments.map((p) => p.id));
    const linked = banks.filter((r) => paymentIds(r.transaction).some((id) => imported.has(id)));
    for (let i = 0; i < linked.length; i += 100) {
      this.requireUser();
      const refs = linked.slice(i, i + 100).map((r) => doc(this.firestore, r.path));
      await runTransaction(this.firestore, async (tx) => {
        const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
        snapshots.forEach((snapshot) => {
          if (!snapshot.exists()) return;
          const ids = paymentIds(snapshot.data() as ITransaction);
          if (!ids.some((id) => imported.has(id)) || ids.some((id) => !allPayments.has(id))) return;
          const text = ids
            .map((id) => allPayments.get(id))
            .filter(Boolean)
            .map((p) => amazonSearchText(p, [...allOrders.values()]))
            .join(' ');
          if (snapshot.data()['amazonSearchText'] !== text) tx.update(snapshot.ref, { amazonSearchText: text });
        });
      });
    }
  }

  async link(
    groupId: string,
    paymentId: string,
    method: 'manual' | 'automatic' = 'manual',
    scope = { payments: this.payments.value, banks: this.banks.value },
  ): Promise<void> {
    this.requireUser();
    const group = groupBanks(scope.banks).find((group) => group.key === groupId);
    const payment = scope.payments.find((p) => p.id === paymentId);
    if (!group || !payment || !isPostedGroup(group) || payment.instrumentKind !== 'card')
      throw new Error('Choose a posted bank transaction and a card payment.');
    if (this.linkedGroups(paymentId).some((other) => other.key !== groupId))
      throw new Error('This Amazon payment is already linked. Unlink it first.');
    const paymentRef = doc(this.firestore, 'amazonPayments', paymentId);
    const refs = group.records.map((record) => doc(this.firestore, record.path));
    const linkedFields = await runTransaction(this.firestore, async (tx) => {
      const [paymentSnapshot, ...bankSnapshots] = await Promise.all([
        tx.get(paymentRef),
        ...refs.map((ref) => tx.get(ref)),
      ]);
      if (!paymentSnapshot.exists() || bankSnapshots.some((snapshot) => !snapshot.exists()))
        throw new Error('The payment or bank transaction changed. Retry.');
      const currentPayment = { ...paymentSnapshot.data(), id: paymentId } as AmazonPayment;
      const currentBanks = bankSnapshots.map((snapshot, i) => ({
        ...group.records[i],
        transaction: { ...snapshot.data(), id: snapshot.id } as ITransaction,
      }));
      if (
        currentBanks.some((record) => (record.transaction.xId || record.transaction.id) !== groupId) ||
        !isPostedGroup({ ...group, records: currentBanks })
      )
        throw new Error('The transaction group changed. Retry.');
      if (method === 'automatic' && currentPayment.linkedTransactionPaths?.length) return;
      if (currentPayment.linkedTransactionPaths?.length && currentPayment.linkedGroupId !== groupId)
        throw new Error('This Amazon payment is already linked. Unlink it first.');
      if (
        method === 'automatic' &&
        currentBanks.some(
          (record) => paymentIds(record.transaction).length || record.transaction.amazonAutoMatchDisabled,
        )
      )
        return;
      if (method === 'automatic') {
        const freshBanks = scope.banks.filter((r) => !refs.some((ref) => ref.path === r.path)).concat(currentBanks);
        const freshPayments = scope.payments.filter((p) => p.id !== paymentId).concat(currentPayment);
        if (
          !automaticMatches(freshPayments, freshBanks).some(
            (match) => match.payment.id === paymentId && match.group.key === groupId,
          )
        )
          return;
      }
      const ids = [...new Set(currentBanks.flatMap((record) => paymentIds(record.transaction)).concat(paymentId))];
      const searchText = ids
        .map((id) => (id === paymentId ? payment : this.payment(id)))
        .filter(Boolean)
        .map((p) => this.paymentSearch(p))
        .join(' ');
      const fields = bankLinkFields(ids, method, searchText);
      refs.forEach((ref) => tx.update(ref, fields));
      tx.update(paymentRef, { linkedGroupId: groupId, linkedTransactionPaths: refs.map((ref) => ref.path) });
      return fields;
    });
    if (linkedFields)
      this.banks.next(
        this.banks.value.map((r) =>
          refs.some((ref) => ref.path === r.path) ? { ...r, transaction: { ...r.transaction, ...linkedFields } } : r,
        ),
      );
  }

  async unlink(groupId: string, paymentId: string): Promise<void> {
    this.requireUser();
    const group = this.groups().find((group) => group.key === groupId);
    if (!group) throw new Error('The bank transaction is no longer available.');
    const paymentRef = doc(this.firestore, 'amazonPayments', paymentId);
    const refs = group.records.map((record) => doc(this.firestore, record.path));
    const unlinkedFields = await runTransaction(this.firestore, async (tx) => {
      const [paymentSnapshot, ...banks] = await Promise.all([tx.get(paymentRef), ...refs.map((ref) => tx.get(ref))]);
      if (banks.some((snapshot) => !snapshot.exists())) throw new Error('The transaction changed. Retry.');
      const ids = [...new Set(banks.flatMap((snapshot) => paymentIds(snapshot.data() as ITransaction)))].filter(
        (id) => id !== paymentId,
      );
      const searchText = ids
        .map((id) => this.payment(id))
        .filter(Boolean)
        .map((p) => this.paymentSearch(p))
        .join(' ');
      const fields = {
        amazonPaymentIds: ids,
        amazonMatchMethod: 'manual' as const,
        amazonAutoMatchDisabled: true,
        amazonSearchText: searchText,
      };
      refs.forEach((ref) => tx.update(ref, fields));
      if (paymentSnapshot.exists()) {
        const paths = (paymentSnapshot.data()['linkedTransactionPaths'] || []).filter(
          (path: string) => !refs.some((ref) => ref.path === path),
        );
        tx.update(paymentRef, {
          linkedTransactionPaths: paths,
          linkedGroupId: paths.length ? paymentSnapshot.data()['linkedGroupId'] : null,
        });
      }
      return fields;
    });
    this.banks.next(
      this.banks.value.map((r) =>
        refs.some((ref) => ref.path === r.path) ? { ...r, transaction: { ...r.transaction, ...unlinkedFields } } : r,
      ),
    );
  }

  /** Used by ordinary editor saves/undo: reserve/release payment references atomically with bank writes. */
  async writeBank(operation: 'set' | 'update' | 'delete', ref: DocumentReference<DocumentData>, data?: DocumentData) {
    this.requireUser();
    return runTransaction(this.firestore, async (tx) => {
      const snapshot = await tx.get(ref);
      if (operation === 'update' && !snapshot.exists()) throw new Error('The bank transaction no longer exists.');
      const before = snapshot.data() as ITransaction | undefined;
      const next =
        operation === 'delete' ? null : ({ ...(operation === 'update' ? before : {}), ...data } as ITransaction);
      if (next && operation === 'update')
        for (const field of amazonFields) {
          if (before?.[field] !== undefined) (next as any)[field] = before[field];
          else delete next[field];
        }
      // A new split inherits the latest persisted anchor links, not an old editor copy.
      if (next && operation === 'set' && !snapshot.exists() && next.xId) {
        const anchor = this.banks.value.find(
          (record) => record.transaction.id === next.xId || record.transaction.xId === next.xId,
        );
        if (anchor && anchor.path !== ref.path) {
          const parent = await tx.get(doc(this.firestore, anchor.path));
          if (parent.exists())
            for (const field of amazonFields) {
              if (parent.data()[field] !== undefined) (next as any)[field] = parent.data()[field];
              else delete next[field];
            }
        }
      }
      const ids = [...new Set([...(before ? paymentIds(before) : []), ...(next ? paymentIds(next) : [])])];
      const paymentSnapshots = await Promise.all(ids.map((id) => tx.get(doc(this.firestore, 'amazonPayments', id))));
      for (let i = 0; i < ids.length; i++) {
        const payment = paymentSnapshots[i];
        if (!payment.exists()) {
          if (next && paymentIds(next).includes(ids[i])) throw new Error('A linked Amazon payment is missing.');
          continue;
        }
        const paths = (payment.data()['linkedTransactionPaths'] || []).filter((path: string) => path !== ref.path);
        const keeps = next && paymentIds(next).includes(ids[i]);
        const groupId = next?.xId || ref.id;
        if (
          keeps &&
          paths.length &&
          payment.data()['linkedGroupId'] !== groupId &&
          payment.data()['linkedGroupId'] !== (before?.xId || ref.id)
        )
          throw new Error('An Amazon payment is linked to another transaction.');
        if (keeps) paths.push(ref.path);
        tx.update(payment.ref, {
          linkedTransactionPaths: paths,
          linkedGroupId: paths.length ? (keeps ? groupId : payment.data()['linkedGroupId']) : null,
        });
      }
      if (operation === 'delete') tx.delete(ref);
      else tx.set(ref, next);
      return { before, after: next };
    });
  }

  async moveBank(ref: DocumentReference<DocumentData>, target: DocumentReference<DocumentData>, draft: ITransaction) {
    this.requireUser();
    return runTransaction(this.firestore, async (tx) => {
      const [source, destination] = await Promise.all([tx.get(ref), tx.get(target)]);
      if (!source.exists() || destination.exists()) throw new Error('Transaction move source or destination changed.');
      const data = { ...draft } as Record<string, any>;
      delete data['id'];
      delete data['changeAction'];
      for (const field of amazonFields) {
        if (source.data()[field] !== undefined) data[field] = source.data()[field];
        else delete data[field];
      }
      const ids = paymentIds(data as ITransaction);
      const payments = await Promise.all(ids.map((id) => tx.get(doc(this.firestore, 'amazonPayments', id))));
      payments.forEach((payment) => {
        if (payment.exists()) {
          const paths = (payment.data()['linkedTransactionPaths'] || []).filter((path: string) => path !== ref.path);
          if (!paths.includes(target.path)) paths.push(target.path);
          tx.update(payment.ref, { linkedTransactionPaths: paths });
        }
      });
      tx.set(target, data);
      tx.delete(ref);
      return { before: source.data(), after: data };
    });
  }
}
