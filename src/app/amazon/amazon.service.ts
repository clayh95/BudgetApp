import { Injectable, NgZone } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { BehaviorSubject } from 'rxjs';
import {
  collection,
  collectionGroup,
  doc,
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
  groupBanks,
  isPostedGroup,
  mergeOrder,
  validateAmazonImport,
} from './amazon.logic';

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

  private ready = new Set<string>();

  private timer: ReturnType<typeof setTimeout>;

  private matching = false;

  private matchAgain = false;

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
    clearTimeout(this.timer);
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
    this.subscriptions = [];
    this.ready.clear();
    this.payments.next([]);
    this.orders.next([]);
    this.banks.next([]);
    this.loading.next(!!uid);
    this.problem.next('');
    if (!uid) return;
    const generation = this.generation;
    const watch = (name: string, ref: any, receive: (docs: any[]) => void) => {
      this.subscriptions.push(
        onSnapshot(
          ref,
          (snapshot) =>
            this.zone.run(() => {
              if (generation !== this.generation) return;
              receive((snapshot as any).docs);
              this.ready.add(name);
              this.loading.next(this.ready.size !== 3);
              this.scheduleMatching();
            }),
          () =>
            this.zone.run(() => {
              if (generation === this.generation) {
                this.loading.next(false);
                this.problem.next('Amazon data could not be loaded. Check your connection and sign-in.');
              }
            }),
        ),
      );
    };
    watch('payments', collection(this.firestore, 'amazonPayments'), (docs) =>
      this.payments.next(docs.map((d) => ({ ...d.data(), id: d.id }))),
    );
    watch('orders', collection(this.firestore, 'amazonOrders'), (docs) => this.orders.next(docs.map((d) => d.data())));
    watch('banks', collectionGroup(this.firestore, 'transactions'), (docs) =>
      this.banks.next(
        docs.flatMap((d) => {
          const match = /^monthsPK\/(\d{6})\/transactions\/[^/]+$/.exec(d.ref.path);
          return match ? [{ path: d.ref.path, month: match[1], transaction: { ...d.data(), id: d.id } }] : [];
        }),
      ),
    );
  }

  private requireUser() {
    if (!this.uid || this.auth.currentUser?.uid !== this.uid) throw new Error('Sign in to BudgetApp first.');
  }

  private scheduleMatching() {
    clearTimeout(this.timer);
    if (this.ready.size !== 3 || !this.uid) return;
    this.timer = setTimeout(() => void this.autoMatch(), 300);
  }

  private async autoMatch() {
    if (this.busy.value) return;
    if (this.matching) {
      this.matchAgain = true;
      return;
    }
    this.matching = true;
    try {
      for (const match of automaticMatches(this.payments.value, this.banks.value)) {
        await this.link(match.group.key, match.payment.id, 'automatic');
      }
    } catch {
      this.problem.next('Automatic matching could not finish. You can retry or link purchases manually.');
    } finally {
      this.matching = false;
      if (this.matchAgain) {
        this.matchAgain = false;
        this.scheduleMatching();
      }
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

  async importCollection(value: unknown): Promise<{ payments: number; orders: number; complete: boolean }> {
    this.requireUser();
    if (this.busy.value) throw new Error('An Amazon import is already running.');
    this.busy.next(true);
    const generation = this.generation;
    try {
      const incoming = await validateAmazonImport(value);
      const previous = new Map(this.orders.value.map((order) => [order.orderId, order]));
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
        await runTransaction(this.firestore, async (tx) => {
          // Serialize imports while merging richer order details from the current database state.
          const snapshots = await Promise.all(chunk.map((entry) => tx.get(entry.ref)));
          chunk.forEach((entry, index) => {
            const current = snapshots[index].data();
            const data =
              entry.ref.parent.id === 'amazonOrders'
                ? mergeOrder(current as AmazonOrder | undefined, entry.data as AmazonOrder)
                : entry.data;
            tx.set(entry.ref, { ...data, lastCollectedAt: new Date().toISOString() }, { merge: true });
          });
        });
      }
      await this.refreshLinkedSearch(incoming.payments, incoming.orders);
      this.problem.next('');
      return { payments: incoming.payments.length, orders: incoming.orders.length, complete: incoming.complete };
    } finally {
      this.busy.next(false);
      this.scheduleMatching();
    }
  }

  private async refreshLinkedSearch(payments: AmazonPayment[], orders: AmazonOrder[]) {
    const allPayments = new Map(this.payments.value.map((p) => [p.id, p]));
    payments.forEach((p) => allPayments.set(p.id, p));
    const allOrders = new Map(this.orders.value.map((o) => [o.orderId, o]));
    orders.forEach((o) => allOrders.set(o.orderId, mergeOrder(allOrders.get(o.orderId), o)));
    const linked = this.banks.value.filter((r) => paymentIds(r.transaction).length);
    for (let i = 0; i < linked.length; i += 100) {
      this.requireUser();
      const refs = linked.slice(i, i + 100).map((r) => doc(this.firestore, r.path));
      await runTransaction(this.firestore, async (tx) => {
        const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
        snapshots.forEach((snapshot) => {
          if (!snapshot.exists()) return;
          const ids = paymentIds(snapshot.data() as ITransaction);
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

  async link(groupId: string, paymentId: string, method: 'manual' | 'automatic' = 'manual'): Promise<void> {
    this.requireUser();
    const group = this.groups().find((group) => group.key === groupId);
    const payment = this.payment(paymentId);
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
        const freshBanks = this.banks.value
          .filter((r) => !refs.some((ref) => ref.path === r.path))
          .concat(currentBanks);
        const freshPayments = this.payments.value.filter((p) => p.id !== paymentId).concat(currentPayment);
        if (
          !automaticMatches(freshPayments, freshBanks).some(
            (match) => match.payment.id === paymentId && match.group.key === groupId,
          )
        )
          return;
      }
      const ids = [...new Set(currentBanks.flatMap((record) => paymentIds(record.transaction)).concat(paymentId))];
      const searchText = ids
        .map((id) => this.payment(id))
        .filter(Boolean)
        .map((p) => this.paymentSearch(p))
        .join(' ');
      const fields = {
        amazonPaymentIds: ids,
        amazonMatchMethod: method,
        amazonAutoMatchDisabled: method === 'manual',
        amazonSearchText: searchText,
      };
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
