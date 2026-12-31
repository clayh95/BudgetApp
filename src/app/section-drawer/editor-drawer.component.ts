import { VendorEditorComponent } from '../settings/vendor-editor.component';
import { AmazonPurchaseDetailsComponent } from '../amazon/amazon-purchase-details.component';
import { viewChild } from '@angular/core';
import { Component, HostListener, OnDestroy, ViewChild } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { SharedModule } from '../shared/shared.module';
import { SectionDrawerComponent } from './section-drawer.component';
import { EditorDrawerService } from './editor-drawer.service';
import { CategoryModalComponent } from '../category-modal/category-modal.component';
import { AddTransactionComponent } from '../add-transaction/add-transaction.component';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal.component';
import { ConfirmModalButtons } from '../core/dataTypes';
import { DbService } from '../core/db.service';

/** Drawer entry point for dashboard and maintenance screens. Summary owns its section-local drawer. */
@Component({
  selector: 'app-editor-drawer',
  standalone: true,
  imports: [
    SharedModule,
    SectionDrawerComponent,
    CategoryModalComponent,
    AddTransactionComponent,
    AmazonPurchaseDetailsComponent,
    VendorEditorComponent,
  ],
  template: `
    <app-section-drawer
      [opened]="editors.opened"
      class="compact-editor"
      (closed)="editors.clearClosedDraft()"
      [label]="title"
      (closeRequested)="close()"
    >
      <h2 drawer-header>
        @if (editors.purchaseId()) {
          <ng-container *ngTemplateOutlet="purchase()?.headerTemplate()"></ng-container>
        } @else {
          {{ title }}
        }
      </h2>
      <div drawer-header-actions>
        <ng-container
          *ngTemplateOutlet="transactionActions()?.actionsTemplate || categoryActions()?.actionsTemplate || vendorEditor()?.actionsTemplate"
        ></ng-container>
      </div>
      <div drawer-body>
        <app-amazon-purchase-details
          *ngIf="editors.purchaseId() as paymentId"
          [paymentId]="paymentId"
        ></app-amazon-purchase-details>
        <app-vendor-editor
          *ngIf="editors.vendor() as vendor"
          [draft]="vendor"
          (saved)="editors.finish()"
        ></app-vendor-editor>
        <app-category-modal
          *ngIf="editors.category"
          [initialData]="editors.category"
          (saved)="editors.finish()"
          (dismiss)="close()"
        ></app-category-modal>
        <app-add-transaction
          *ngIf="editors.transactions"
          [initialData]="editors.transactions"
          (purchaseRequested)="editors.openPurchase($event)"
          (saved)="editors.finish()"
          (dismiss)="close()"
        ></app-add-transaction>
      </div>
    </app-section-drawer>
  `,
  styles: [
    `
      :host {
        display: contents;
      }
      [drawer-body] {
        height: 100%;
        min-height: 0;
      }
      h2 {
        margin: 0;
        font-size: var(--drawer-title-size, 18px);
      }
    `,
  ],
})
export class EditorDrawerComponent implements OnDestroy {
  vendorEditor = viewChild(VendorEditorComponent);

  purchase = viewChild(AmazonPurchaseDetailsComponent);

  transactionActions = viewChild(AddTransactionComponent);

  categoryActions = viewChild(CategoryModalComponent);

  @ViewChild(CategoryModalComponent) categoryEditor?: CategoryModalComponent;

  @ViewChild(AddTransactionComponent) transactionEditor?: AddTransactionComponent;

  private previousMonthGuard: DbService['beforeEditorMonthChange'];

  private closeGuard = () => this.close();

  private monthGuard = async () =>
    (await this.close()) && (!this.previousMonthGuard || (await this.previousMonthGuard()));

  get title() {
    if (this.editors.vendor()) return this.editors.vendor().mapping ? 'Edit vendor' : 'New vendor';
    if (this.editors.purchaseId()) return 'Amazon purchase details';
    if (this.editors.category) return this.editors.category.id === undefined ? 'New category' : 'Edit category';
    return this.editors.transactions?.[0] && this.editors.transactions[0].id === undefined
      ? 'New transaction'
      : 'Edit transaction';
  }

  constructor(
    public editors: EditorDrawerService,
    private dialog: MatDialog,
    private db: DbService,
  ) {
    this.editors.requestClose = this.closeGuard;
    this.previousMonthGuard = db.beforeEditorMonthChange;
    db.beforeEditorMonthChange = this.monthGuard;
  }

  async close(): Promise<boolean> {
    if (!this.editors.opened) {
      return true;
    }
    const editor = this.categoryEditor || this.transactionEditor || this.vendorEditor();
    if (editor?.saving) {
      return false;
    }
    if (editor?.dirty) {
      const ref = this.dialog.open(ConfirmModalComponent, {
        width: '400px',
        maxWidth: '90vw',
        disableClose: true,
        data: {
          title: 'Discard unsaved changes?',
          message: 'Discard your unsaved edits?',
          buttons: [ConfirmModalButtons.yes, ConfirmModalButtons.no],
          matIconName: 'edit_off',
        },
      });
      if (!(await firstValueFrom(ref.afterClosed()))) {
        return false;
      }
    }
    this.editors.finish();
    return true;
  }

  @HostListener('window:beforeunload', ['$event']) guardExit(event: BeforeUnloadEvent) {
    const editor = this.categoryEditor || this.transactionEditor || this.vendorEditor();
    if (editor?.dirty || editor?.saving) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  ngOnDestroy() {
    if (this.db.beforeEditorMonthChange === this.monthGuard) {
      this.db.beforeEditorMonthChange = this.previousMonthGuard;
    }
    if (this.editors.requestClose === this.closeGuard) {
      this.editors.requestClose = async () => true;
    }
    this.editors.finish();
    this.editors.clearClosedDraft();
  }
}
