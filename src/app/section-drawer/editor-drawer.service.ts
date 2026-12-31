import { IVendorLogoRule } from '../core/utilities';
import { Injectable, signal } from '@angular/core';
import { ICategory, ITransaction } from '../core/dataTypes';

export interface VendorDraft {
  mapping?: IVendorLogoRule;
  index?: number;
}

@Injectable({ providedIn: 'root' })
export class EditorDrawerService {
  private categoryState = signal<(ICategory & { watched?: boolean }) | null>(null);

  private transactionState = signal<ITransaction[] | null>(null);

  private vendorState = signal<VendorDraft | null>(null);

  readonly vendor = this.vendorState.asReadonly();

  private purchaseState = signal<string | null>(null);

  readonly purchaseId = this.purchaseState.asReadonly();

  private openState = signal(false);

  requestClose: () => Promise<boolean> = async () => true;

  get category() {
    return this.categoryState();
  }

  set category(value: (ICategory & { watched?: boolean }) | null) {
    this.categoryState.set(value);
  }

  get transactions() {
    return this.transactionState();
  }

  set transactions(value: ITransaction[] | null) {
    this.transactionState.set(value);
  }

  get opened() {
    return this.openState();
  }

  async openVendor(draft: VendorDraft = {}) {
    if (!(await this.requestClose())) return;
    this.purchaseState.set(null);
    this.transactions = null;
    this.category = null;
    this.vendorState.set(structuredClone(draft));
    this.openState.set(true);
  }

  async openPurchase(paymentId: string) {
    if (!(await this.requestClose())) return;
    this.vendorState.set(null);
    this.transactions = null;
    this.category = null;
    this.purchaseState.set(paymentId);
    this.openState.set(true);
  }

  async openCategory(category: ICategory & { watched?: boolean }) {
    if (!(await this.requestClose())) {
      return;
    }
    this.purchaseState.set(null);
    this.vendorState.set(null);
    this.transactions = null;
    this.category = structuredClone(category);
    this.openState.set(true);
  }

  async openTransactions(transactions: ITransaction[]) {
    if (!(await this.requestClose())) {
      return;
    }
    this.purchaseState.set(null);
    this.category = null;
    this.vendorState.set(null);
    this.transactions = structuredClone(transactions);
    this.openState.set(true);
  }

  finish() {
    this.openState.set(false);
  }

  clearClosedDraft() {
    if (this.opened) {
      return;
    }
    this.purchaseState.set(null);
    this.category = null;
    this.vendorState.set(null);
    this.transactions = null;
  }
}
