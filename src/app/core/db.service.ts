import { Injectable } from '@angular/core';
import { AmazonService } from '../amazon/amazon.service';
import { amazonFields } from '../amazon/amazon.models';
import { Firestore, collectionData, docData } from '@angular/fire/firestore';
import { Auth, authState } from '@angular/fire/auth';
import {
  CollectionReference,
  DocumentData,
  DocumentReference,
  QuerySnapshot,
  WhereFilterOp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ITransaction,
  ICategory,
  IDocumentAction,
  documentActionType,
  editorActionType,
  collectionType,
  saveState,
} from './dataTypes';
import { parseMoney, IVendorLogoRule, DEFAULT_VENDOR_MAPPINGS } from './utilities';
import { BehaviorSubject, Subscription } from 'rxjs';
import { default as _rollupMoment } from 'moment';
const moment = _rollupMoment;

export enum tAction {
  add = 1,
  update = 2,
}

export interface IDashboardPreferences {
  watchedCategoryKeys: string[];
  watchedVendorKeys: string[];
  updatedAt?: string;
}

@Injectable({
  providedIn: 'root',
})
export class DbService {
  private transactionCollection: CollectionReference<DocumentData>;

  // private userCollection: CollectionReference<DocumentData>;
  private monthsCollection: CollectionReference<DocumentData>;

  private categoriesCollection: CollectionReference<DocumentData>;

  private additionalDataCollection: CollectionReference<DocumentData>;

  private monthYearSub: Subscription;

  private tranSub: Subscription;

  private catSub: Subscription;

  private monthSummarySub: Subscription;

  private dashboardPreferencesSub: Subscription | null = null;

  private vendorMappingsSub: Subscription | null = null;

  private authStateSub: Subscription;

  private dashboardPreferencesUid: string | null = null;

  monthYear: BehaviorSubject<string>;

  transactions = new BehaviorSubject<ITransaction[]>([]);

  categories = new BehaviorSubject<ICategory[]>([]);

  monthSummary = new BehaviorSubject<string>('');

  dashboardPreferences = new BehaviorSubject<IDashboardPreferences>({ watchedCategoryKeys: [], watchedVendorKeys: [] });

  vendorMappings = new BehaviorSubject<IVendorLogoRule[]>(DEFAULT_VENDOR_MAPPINGS);

  // TODO: put in chrome storage (maybe?)
  actionStack: IDocumentAction[] = new Array<IDocumentAction>();

  actionStackIndex: number = 0;

  // TODO: handle errors
  // TODO: update save state for copy categories and carry balances
  saveState = new BehaviorSubject<saveState>(saveState.done);

  constructor(
    private firestore: Firestore,
    private auth: Auth,
    private amazon: AmazonService = null,
  ) {
    this.authStateSub = authState(this.auth).subscribe((user) => {
      this.handleAuthStateChange(user?.uid ?? null);
    });
    this.init();
  }

  private collection(path: string) {
    return collection(this.firestore, path);
  }

  init() {
    // this.userCollection = this.collection(this.getCollectionPath(collectionType.users));
    this.monthsCollection = this.collection(this.getCollectionPath(collectionType.monthsPK));
    this.additionalDataCollection = this.collection(this.getCollectionPath(collectionType.additionalData));
    if (this.vendorMappingsSub) {
      this.vendorMappingsSub.unsubscribe();
    }
    this.vendorMappingsSub = docData(this.getVendorMappingsDocRef()).subscribe((snap) => {
      this.vendorMappings.next(this.parseVendorMappings(snap));
    });

    const startingMY = `${moment().format('MM')}\/${moment().format('YYYY')}`;
    if (!this.monthYear) this.monthYear = new BehaviorSubject<string>(startingMY);
    this.monthYearSub?.unsubscribe();

    this.monthYearSub = this.monthYear.subscribe((m) => {
      this.categories.next([]);
      this.transactions.next([]);
      this.amazon?.setSelectedMonth(m.replace(/\//g, ""),[]);
      this.monthSummary.next('');
      const monthPK = m.replace(/\//g, '');
      this.createMonthIfNotExists(monthPK);
      const monthDocRef = doc(this.monthsCollection, monthPK);
      getDoc(monthDocRef).then((snap) => {
        if (this.getMonthPKValue() === monthPK) this.monthSummary.next(snap.data()?.['summary'] || '');
      });
      if (this.monthSummarySub) {
        this.monthSummarySub.unsubscribe();
      }
      this.monthSummarySub = docData(monthDocRef).subscribe((snap) => {
        this.monthSummary.next((snap as any)?.['summary']);
      });

      this.categoriesCollection = this.collection(this.getCollectionPath(collectionType.categories));
      if (this.catSub) {
        this.catSub.unsubscribe();
      }
      this.catSub = collectionData(this.categoriesCollection, { idField: 'id' }).subscribe((data) =>
        this.processCategories(data as DocumentData[]),
      );

      this.transactionCollection = this.collection(this.getCollectionPath(collectionType.transactions));
      if (this.tranSub) {
        this.tranSub.unsubscribe();
      }
      this.tranSub = collectionData(this.transactionCollection, { idField: 'id' }).subscribe((data) =>
        this.processTransactions(data as DocumentData[]),
      );
    });
  }

  processTransactions(data: DocumentData[]) {
    const tmp = data.map((d) => {
      const parsedAmount = parseMoney((d as any).amount);
      (d as any).amount = parsedAmount !== null ? parsedAmount : 0;
      return d as ITransaction;
    });
    this.transactions.next(tmp);
    this.amazon?.setSelectedMonth(this.getMonthPKValue(),tmp);
  }

  processCategories(data: DocumentData[]) {
    if (!data || data.length === 0) {
      this.categories.next([]);
      return;
    }
    const tmp = data.map((d) => {
      const parsedBudgeted = parseMoney((d as any).budgeted);
      (d as any).budgeted = parsedBudgeted !== null ? parsedBudgeted : 0;
      return d as ICategory;
    });
    this.categories.next(
      tmp.sort((a, b) => {
        if (a.name > b.name) {
          return 1;
        } else {
          return -1;
        }
      }),
    );
  }

  createMonthIfNotExists(monthPK: string) {
    const monthDocRef = doc(this.monthsCollection, monthPK);
    getDoc(monthDocRef).then((snap) => {
      if (!snap.exists()) {
        setDoc(monthDocRef, { name: monthPK, summary: '' });
      } else if (snap.data()?.['summary'] === undefined) {
        updateDoc(monthDocRef, { summary: '' });
      }
    });
  }

  async copyCategories(targetMonth: string) {
    const sourceMonth = this.getMonthPKValue();
    if (targetMonth === sourceMonth) throw new Error('Choose a different month.');
    const target = this.collection(this.getCollectionPath(collectionType.categories, targetMonth));
    const [source, destination] = await Promise.all([getDocs(this.categoriesCollection), getDocs(target)]);
    const names = new Set(destination.docs.map(d => d.data()['name'].trim().toLowerCase()));
    const keys = new Set(destination.docs.map(d => d.data()['categoryKey']).filter(Boolean));
    const batch = writeBatch(this.firestore);
    for (const item of source.docs) {
      const data = item.data();
      const name = data['name'].trim().toLowerCase();
      // Legacy sources retain a stable identity on repeated copies without changing historical documents.
      const categoryKey = data['categoryKey'] || 'legacy:' + item.ref.path;
      if (names.has(name) || keys.has(categoryKey)) {
        throw new Error('Duplicate category: ' + data['name'] + '. No categories were copied.');
      }
      names.add(name);
      keys.add(categoryKey);
      batch.set(doc(target), { ...data, categoryKey });
    }
    await batch.commit();
  }

  async updateDocument(id: string, collection: collectionType, data: DocumentData, monthPK?: string) {
    data = { ...data };
    delete data['id']; // shouldn't ever need ID in document data
    delete data['changeAction']; // shouldn't ever need changeAction in document data
    this.normalizeMoneyFields(collection, data);
    if (collection === collectionType.transactions) for (const field of amazonFields) delete data[field];
    const documentAction: IDocumentAction = {
      id: id,
      collectionPath: this.getCollectionPath(collection, monthPK),
      action: documentActionType.update,
      undoAction: documentActionType.update,
      previousData: null,
      newData: data,
    };
    return this.processAction(documentAction, editorActionType.initial);
  }

  async deleteDocument(obj: Object, collection: collectionType, monthPK?: string) {
    const prevData = {};
    Object.keys(obj).forEach((k: string) => (prevData[k] = obj[k]));
    const docId: string = prevData['id'];
    delete prevData['id'];
    delete prevData['changeAction']; // shouldn't ever need changeAction in document data
    const documentAction: IDocumentAction = {
      id: docId,
      collectionPath: this.getCollectionPath(collection, monthPK),
      action: documentActionType.remove,
      undoAction: documentActionType.add,
      previousData: prevData,
      newData: null,
    };
    return this.processAction(documentAction, editorActionType.initial);
  }

  async addDocument(data: DocumentData, collection: collectionType, monthPK?: string, documentId?: string) {
    data = { ...data };
    delete data['id']; // No id should be present on a true add (we could have one from an undo or redo but that will be handled properly)
    delete data['changeAction']; // shouldn't ever need changeAction in document data
    if (collection === collectionType.categories) data['categoryKey'] ??= crypto.randomUUID();
    this.normalizeMoneyFields(collection, data);
    const documentAction: IDocumentAction = {
      id: documentId || '',
      collectionPath: this.getCollectionPath(collection, monthPK),
      action: documentActionType.add,
      undoAction: documentActionType.remove,
      previousData: null,
      newData: data,
    };
    return this.processAction(documentAction, editorActionType.initial);
  }

  createDocumentId(collection: collectionType, monthPK?: string): string {
    return doc(this.collection(this.getCollectionPath(collection, monthPK))).id;
  }

  /** Atomically move a record; retain the existing per-document undo/redo history. */
  async moveTransaction(transaction: ITransaction, sourceMonth: string, targetMonth: string): Promise<boolean> {
    this.saveState.next(saveState.saving);
    try {
      const sourcePath = this.getCollectionPath(collectionType.transactions, sourceMonth);
      const targetPath = this.getCollectionPath(collectionType.transactions, targetMonth);
      const source = doc(this.collection(sourcePath), transaction.id);
      const target = doc(this.collection(targetPath), transaction.id);
      const [old, existing] = await Promise.all([getDoc(source), getDoc(target)]);
      if (!old.exists() || existing.exists()) throw new Error('Transaction move source or destination changed');
      const data = { ...transaction };
      delete data.id;
      delete data.changeAction;
      this.normalizeMoneyFields(collectionType.transactions, data);
      const batch = writeBatch(this.firestore);
      batch.set(target, data);
      batch.delete(source);
      let previousData = old.data();
      if (this.amazon) {
        const persisted = await this.amazon.moveBank(source, target, data as ITransaction);
        previousData = persisted.before;
        Object.assign(data, persisted.after);
        for (const field of amazonFields) if (persisted.after[field] === undefined) delete data[field];
      } else await batch.commit();
      const remove: IDocumentAction = {
        id: transaction.id,
        collectionPath: sourcePath,
        action: documentActionType.remove,
        undoAction: documentActionType.add,
        previousData,
        newData: null,
      };
      const add: IDocumentAction = {
        id: transaction.id,
        collectionPath: targetPath,
        action: documentActionType.add,
        undoAction: documentActionType.remove,
        previousData: null,
        newData: data,
      };
      this.actionStack.splice(0, this.actionStackIndex);
      this.actionStackIndex = 0;
      this.actionStack.unshift(remove);
      this.actionStack.unshift(add);
      this.saveState.next(saveState.done);
      return true;
    } catch (error) {
      console.error(error);
      this.saveState.next(saveState.error);
      return false;
    }
  }

  async redo() {
    const action = this.actionStack[this.actionStackIndex - 1];
    return action ? this.processAction(action, editorActionType.redo) : false;
  }

  async undo() {
    const action = this.actionStack[this.actionStackIndex];
    return action ? this.processAction(action, editorActionType.undo) : false;
  }

  async getQuerySnapshot(
    collection: collectionType,
    whereColumn: string,
    whereOp: WhereFilterOp,
    value: any,
    monthPK?: string,
  ): Promise<QuerySnapshot<DocumentData>> {
    const q = query(this.collection(this.getCollectionPath(collection, monthPK)), where(whereColumn, whereOp, value));
    return await getDocs(q);
  }

  private async processAction(documentAction: IDocumentAction, action: editorActionType) {
    this.saveState.next(saveState.saving);
    try {
      let actionToPerform: documentActionType;
      let dataToUse: DocumentData;
      switch (action) {
        case editorActionType.initial:
        case editorActionType.redo: {
          actionToPerform = documentAction.action;
          dataToUse = documentAction.newData;
          break;
        }
        case editorActionType.undo: {
          actionToPerform = documentAction.undoAction;
          dataToUse = documentAction.previousData;
          break;
        }
      }

      switch (actionToPerform) {
        case documentActionType.add: {
          let docRef: DocumentReference<DocumentData>;
          if (documentAction.id) {
            docRef = doc(this.collection(documentAction.collectionPath), documentAction.id);
          } else {
            docRef = doc(this.collection(documentAction.collectionPath));
            documentAction.id = docRef.id;
          }
          if (this.amazon && /^monthsPK\/[^/]+\/transactions$/.test(documentAction.collectionPath))
            await this.amazon.writeBank('set', docRef, dataToUse);
          else await setDoc(docRef, dataToUse);
          console.log('Document added');
          break;
        }
        case documentActionType.remove: {
          const docRef = doc(this.collection(documentAction.collectionPath), documentAction.id);
          if (action === editorActionType.initial) {
            const current = await getDoc(docRef);
            if (!current.exists()) throw new Error('Transaction or category was already removed');
            documentAction.previousData = current.data();
          }
          if (this.amazon && /^monthsPK\/[^/]+\/transactions$/.test(documentAction.collectionPath)) {
            const persisted = await this.amazon.writeBank('delete', docRef);
            if (action === editorActionType.initial) documentAction.previousData = persisted.before;
          } else await deleteDoc(docRef);
          console.log('Document removed');
          break;
        }
        case documentActionType.update: {
          const docRef = doc(this.collection(documentAction.collectionPath), documentAction.id);
          if (action === editorActionType.initial) {
            const snap = await getDoc(docRef);
            documentAction.previousData = {};
            Object.keys(dataToUse).map((k) => (documentAction.previousData[k] = snap.data()?.[k]));
          }
          if (this.amazon && /^monthsPK\/[^/]+\/transactions$/.test(documentAction.collectionPath))
            await this.amazon.writeBank('update', docRef, dataToUse);
          else await updateDoc(docRef, dataToUse);
          console.log('Document updated');
          break;
        }
        case documentActionType.set: {
          const docRef = doc(this.collection(documentAction.collectionPath), documentAction.id);
          if (action === editorActionType.initial) {
            const snap = await getDoc(docRef);
            documentAction.previousData = snap.data();
          }
          if (this.amazon && /^monthsPK\/[^/]+\/transactions$/.test(documentAction.collectionPath))
            await this.amazon.writeBank('update', docRef, dataToUse);
          else await updateDoc(docRef, dataToUse);
          console.log('Document set');
          break;
        }
      }

      switch (action) {
        case editorActionType.initial: {
          this.actionStack.splice(0, this.actionStackIndex);
          this.actionStackIndex = 0;
          this.actionStack.unshift(documentAction);
          break;
        }
        case editorActionType.redo: {
          this.actionStackIndex -= 1;
          break;
        }
        case editorActionType.undo: {
          this.actionStackIndex += 1;
          break;
        }
      }
    } catch (error) {
      this.saveState.next(saveState.error);
      console.error(error);
      return false;
    }
    this.saveState.next(saveState.done);
    return true;
  }

  signOut() {
    if (this.tranSub) {
      this.tranSub.unsubscribe();
    }
    if (this.catSub) {
      this.catSub.unsubscribe();
    }
    if (this.dashboardPreferencesSub) {
      this.dashboardPreferencesSub.unsubscribe();
    }
    if (this.monthYearSub) {
      this.monthYearSub.unsubscribe();
    }
    if (this.monthSummarySub) {
      this.monthSummarySub.unsubscribe();
    }
    this.dashboardPreferencesSub = null;
    this.monthYearSub = null;
    this.monthSummarySub = null;
    this.dashboardPreferencesUid = null;
    this.dashboardPreferences.next({ watchedCategoryKeys: [], watchedVendorKeys: [] });
    this.transactions.next([]);
    this.categories.next([]);
    console.log('Signed out');
  }

  signIn() {
    this.init();
  }

  checkIfTransactionExists(monthYear: string, desc: string): Promise<any> {
    const tmpColl = this.collection(`monthsPK/${monthYear}/transactions`);
    const q = query(tmpColl, where('description', '==', desc));
    return getDocs(q);
  }

  getMonthPKValue(): string {
    return this.monthYear.getValue().replace(/\//g, '');
  }

  getMonthYearValue(): string {
    return this.monthYear.getValue();
  }

  beforeEditorMonthChange: (() => Promise<boolean>) | null = null;

  beforeMonthChange: (() => Promise<boolean>) | null = null;

  async requestMonthChange(value: string): Promise<boolean> {
    if (value === this.getMonthYearValue()) return true;
    if (this.beforeEditorMonthChange && !(await this.beforeEditorMonthChange())) return false;
    if (this.beforeMonthChange && !(await this.beforeMonthChange())) return false;
    this.monthYear.next(value);
    return true;
  }

  addNextMonthYear(value: string) {
    return this.requestMonthChange(value);
  }

  getMonthPKFromMoment(dt: _rollupMoment.Moment): string {
    return `${dt.format('MM')}${dt.format('YYYY')}`;
  }

  getCollectionPath(collection: collectionType, monthPK?: string): string {
    if ([collectionType.transactions, collectionType.categories].includes(collection)) {
      return `${collectionType.monthsPK}/${monthPK ?? this.getMonthPKValue()}/${collection}`;
    } else {
      return collection;
    }
  }

  // Only called by the explicit history action in the new-category drawer.
  async readCategoryHistory(before: string) {
    const cursor = moment(before, 'MMYYYY', true);
    const start = moment('012023', 'MMYYYY', true);
    if (!cursor.isValid()) throw new Error('Invalid category month');
    const months: string[] = [];
    while (months.length < 12 && cursor.isAfter(start, 'month')) {
      months.push(cursor.subtract(1, 'month').format('MMYYYY'));
    }
    const pages = await Promise.all(months.map(async month => {
      const snapshot = await getDocs(this.collection(this.getCollectionPath(collectionType.categories, month)));
      return snapshot.docs.map(item => {
        const { categoryKey, name } = item.data() as ICategory;
        return { categoryKey, name, month: moment(month, 'MMYYYY').format('MMM YYYY') };
      });
    }));
    return { items: pages.flat(), next: cursor.isAfter(start, 'month') ? cursor.format('MMYYYY') : '' };
  }

  async readReportMonth(monthPK: string) {
    const read = (type: collectionType) => getDocs(this.collection(this.getCollectionPath(type, monthPK)));
    const [categories, transactions] = await Promise.all([
      read(collectionType.categories),
      read(collectionType.transactions),
    ]);
    return {
      categories: categories.docs.map(d => ({ ...d.data(), id: d.id }) as ICategory),
      transactions: transactions.docs.map(d => {
        const data = d.data();
        return { ...data, id: d.id, amount: parseMoney(data['amount']) ?? 0 } as ITransaction;
      }),
    };
  }

  private normalizeMoneyFields(collection: collectionType, data: DocumentData) {
    if (collection === collectionType.transactions && data?.amount !== undefined) {
      const parsed = parseMoney(data.amount);
      if (parsed !== null) {
        data.amount = parsed;
      }
    }
    if (collection === collectionType.categories && data?.budgeted !== undefined) {
      const parsed = parseMoney(data.budgeted);
      if (parsed !== null) {
        data.budgeted = parsed;
      }
    }
  }

  getSaveState(): string {
    return saveState[this.saveState.getValue()];
  }

  getSaveStatusDescription(): string {
    switch (this.saveState.getValue()) {
      case saveState.saving:
        return 'Saving changes...';
        break;
      case saveState.done:
        return 'All changes saved';
        break;
      case saveState.error:
        return 'Error Saving!';
        break;
      default:
        return '';
        break;
    }
  }

  async getBalances() {
    const docSnap = await getDoc(doc(this.additionalDataCollection, 'balances'));
    const array = [];
    const data = docSnap.data() ?? {};
    for (const account in data) {
      const item = {};
      item['key'] = account;
      item['value'] = data[account];
      array.push(item);
    }
    return array;
  }

  async matchImportedTransactions(month:string) {
    try {
      await this.amazon?.matchBankImport(month);
    } catch {
      this.amazon?.problem.next('Automatic matching could not finish. Retry Sync Amazon.');
    }
  }

  transactionMonth(id: string): string | undefined {
    return this.amazon?.banks.value.find((record) => record.transaction.id === id)?.month;
  }

  amazonMetadata(id: string): Partial<ITransaction> {
    const transaction = this.amazon?.banks.value.find((record) => record.transaction.id === id)?.transaction;
    return Object.fromEntries(
      amazonFields.filter((field) => transaction?.[field] !== undefined).map((field) => [field, transaction[field]]),
    );
  }

  async getTransactionsForEdit(selectedTrans: ITransaction): Promise<ITransaction[]> {
    const group = this.amazon?.groups().find((group) => group.key === (selectedTrans.xId || selectedTrans.id));
    if (group) return group.records.map((record) => ({ ...record.transaction }));
    let modalData: ITransaction[] = new Array<ITransaction>();
    if (selectedTrans.xId !== null && selectedTrans.xId !== undefined) {
      const q = query(this.transactionCollection, where('xId', '==', selectedTrans.xId));
      const snap = await getDocs(q);
      if (snap.docs.length > 0) {
        snap.docs
          .sort((a, b) => a.data()['xIndex'] - b.data()['xIndex'])
          .map((doc) => {
            const id = doc.id;
            const trans: ITransaction = <ITransaction>doc.data();
            trans.id = id;
            modalData.push(trans);
          });
      }
    } else {
      modalData = [Object.assign({}, selectedTrans)];
    }
    return modalData.length ? modalData : [{ ...selectedTrans }];
  }

  private getCurrentUserUid(): string | null {
    return this.auth.currentUser?.uid ?? null;
  }

  private normalizeCategoryKey(name: string): string {
    return (name || '').trim().toLowerCase();
  }

  private getDashboardPreferencesDocRef(uid: string) {
    return doc(this.firestore, `users/${uid}/userPreferences/dashboardPreferences`);
  }

  private parseDashboardPreferences(data: any): IDashboardPreferences {
    const keys = Array.isArray(data?.['watchedCategoryKeys'])
      ? (data?.['watchedCategoryKeys'] as any[])
          .map((k) => this.normalizeCategoryKey(`${k}`))
          .filter((k) => k.length > 0)
      : [];
    const watchedVendorKeys = Array.isArray(data?.['watchedVendorKeys'])
      ? (data?.['watchedVendorKeys'] as any[]).map((k) => this.normalizeVendorKey(`${k}`)).filter((k) => k.length > 0)
      : [];
    return {
      watchedCategoryKeys: Array.from(new Set(keys)),
      watchedVendorKeys: Array.from(new Set(watchedVendorKeys)),
    };
  }

  private parseVendorMappings(data: any): IVendorLogoRule[] {
    const rawRules = Array.isArray(data?.['rules']) ? (data?.['rules'] as any[]) : null;
    if (!rawRules) {
      return DEFAULT_VENDOR_MAPPINGS.slice();
    }
    if (!rawRules.length) return [];
    const normalizedRules = rawRules
      .map((rule: any) => {
        const pattern = `${rule?.['pattern'] || ''}`.trim();
        const vendorName = `${rule?.['vendorName'] || ''}`.trim();
        const logoUrl = `${rule?.['logoUrl'] || ''}`.trim();
        if (!pattern || !vendorName || !logoUrl) {
          return null;
        }
        return { pattern, vendorName, logoUrl };
      })
      .filter((rule): rule is IVendorLogoRule => !!rule);
    return normalizedRules.length > 0 ? normalizedRules : DEFAULT_VENDOR_MAPPINGS.slice();
  }

  private handleAuthStateChange(uid: string | null) {
    if (!uid) {
      this.dashboardPreferences.next({ watchedCategoryKeys: [], watchedVendorKeys: [] });
      if (this.dashboardPreferencesSub) {
        this.dashboardPreferencesSub.unsubscribe();
        this.dashboardPreferencesSub = null;
      }
      this.dashboardPreferencesUid = null;
      return;
    }
    if (this.dashboardPreferencesSub && this.dashboardPreferencesUid === uid) {
      return;
    }
    if (this.dashboardPreferencesSub) {
      this.dashboardPreferencesSub.unsubscribe();
    }
    this.dashboardPreferencesUid = uid;
    this.dashboardPreferencesSub = docData(this.getDashboardPreferencesDocRef(uid)).subscribe((snap) => {
      this.dashboardPreferences.next(this.parseDashboardPreferences(snap));
    });
  }

  async saveDashboardPreferences(preferences: IDashboardPreferences): Promise<void> {
    const uid = this.getCurrentUserUid();
    if (!uid) {
      return;
    }
    const watchedCategoryKeys = Array.from(
      new Set(
        (preferences?.watchedCategoryKeys || []).map((k) => this.normalizeCategoryKey(k)).filter((k) => k.length > 0),
      ),
    );
    const watchedVendorKeys = Array.from(
      new Set(
        (preferences?.watchedVendorKeys || []).map((k) => this.normalizeVendorKey(k)).filter((k) => k.length > 0),
      ),
    );
    await setDoc(
      this.getDashboardPreferencesDocRef(uid),
      { watchedCategoryKeys, watchedVendorKeys, updatedAt: new Date().toISOString() },
      { merge: true },
    );
  }

  private normalizeVendorKey(name: string): string {
    return (name || '').trim().toLowerCase();
  }

  private getVendorMappingsDocRef() {
    return doc(this.firestore, 'sharedData/vendorMappings');
  }

  async saveVendorMappings(vendorMappings: IVendorLogoRule[]): Promise<void> {
    const normalizedRules: IVendorLogoRule[] = vendorMappings
      .map((rule) => ({
        pattern: `${rule?.pattern || ''}`.trim(),
        vendorName: `${rule?.vendorName || ''}`.trim(),
        logoUrl: `${rule?.logoUrl || ''}`.trim(),
      }))
      .filter((rule) => rule.pattern.length > 0 && rule.vendorName.length > 0 && rule.logoUrl.length > 0);
    await setDoc(
      this.getVendorMappingsDocRef(),
      { rules: normalizedRules, updatedAt: new Date().toISOString() },
      { merge: true },
    );
  }
}
