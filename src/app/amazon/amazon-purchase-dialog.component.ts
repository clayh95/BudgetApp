import { Component, inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { Router } from '@angular/router';
import { SharedModule } from '../shared/shared.module';
import { DbService } from '../core/db.service';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';
import { AmazonService } from './amazon.service';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
import { signedAmazonAmount, BankGroup } from './amazon.models';

@Component({
  selector: 'app-amazon-purchase-dialog',
  standalone: true,
  imports: [SharedModule],
  styleUrls: ['./amazon-dialogs.scss'],
  template: `
    <div class="dialog-heading">
      <h2 mat-dialog-title>Amazon purchase details</h2>
      <button mat-icon-button mat-dialog-close aria-label="Close purchase details"><mat-icon>close</mat-icon></button>
    </div>
    <mat-dialog-content *ngIf="payment as p">
      <div class="details-values">
        <div>
          <small>Amazon {{ p.type }} · {{ p.date | date: 'MMM d, y' }}</small
          ><strong>{{ amount(p) | currency }}</strong>
        </div>
        <div><small>Payment method</small>{{ p.instrumentName }} {{ p.lastFour ? '•••• ' + p.lastFour : '' }}</div>
      </div>
      <section class="order" *ngFor="let reference of p.orders">
        <h3>Order …{{ reference.orderId.slice(-4) }}</h3>
        <ng-container *ngIf="amazon.order(reference.orderId) as order; else unavailable">
          <p class="muted">
            Placed {{ order.orderDate | date: 'MMM d, y' }} · Order total {{ order.summary['total'] / 100 | currency }}
          </p>
          <p class="warning">Full order — items for this payment unconfirmed</p>
          <div class="item" *ngFor="let item of order.items">
            <span
              >{{ item.title
              }}<small
                >{{ item.quantity === null ? 'Quantity unavailable' : 'Quantity ' + item.quantity
                }}{{ item.refundStatus ? ' · Refunded' : '' }}</small
              ></span
            ><span>{{
              item.unitPriceMinorUnits === null ? 'Price unavailable' : (item.unitPriceMinorUnits / 100 | currency)
            }}</span>
          </div>
          <details>
            <summary>Order totals</summary>
            <div class="item" *ngFor="let total of order.summary | keyvalue">
              <span>{{ total.key }}</span
              ><span>{{ total.value / 100 | currency }}</span>
            </div>
            <div class="item" *ngFor="let total of order.otherTotals">
              <span>{{ total.label }}</span
              ><span>{{ total.amountMinorUnits / 100 | currency }}</span>
            </div>
          </details>
        </ng-container>
        <ng-template #unavailable><p class="muted">Order details have not been collected yet.</p></ng-template>
        <a mat-button [href]="reference.orderUrl" target="_blank" rel="noopener noreferrer"
          >View order on Amazon <mat-icon>open_in_new</mat-icon></a
        >
      </section>
      <section class="order">
        <h3>Linked budget transaction</h3>
        <div class="linked-record" *ngFor="let group of amazon.linkedGroups(p.id)">
          <button mat-button (click)="openBank(group)">
            {{ group.records[0].transaction.description }} · {{ group.amountMinorUnits / 100 | currency }}</button
          ><small
            >{{ group.records[0].transaction.date }} · {{ group.records.map(category).join(', ') }} ·
            {{ group.records[0].month.slice(0, 2) }}/{{ group.records[0].month.slice(2) }}</small
          ><button mat-button [disabled]="busy" (click)="unlink(group.key)">Unlink</button>
        </div>
        <p class="muted" *ngIf="!p.linkedTransactionPaths?.length && !amazon.linkedGroups(p.id).length">
          No budget transaction linked.
        </p>
        <button
          mat-stroked-button
          *ngIf="!p.linkedTransactionPaths?.length && !amazon.linkedGroups(p.id).length"
          [disabled]="busy || p.instrumentKind !== 'card'"
          (click)="link()"
        >
          <mat-icon>link</mat-icon>Link transaction
        </button>
      </section>
      <p role="alert" class="error" *ngIf="error">{{ error }}</p> </mat-dialog-content
    ><mat-dialog-actions align="end"><button mat-button mat-dialog-close>Done</button></mat-dialog-actions>
  `,
})
export class AmazonPurchaseDialogComponent {
  busy = false;

  error = '';

  amount = signedAmazonAmount;

  category = (record: any) => record.transaction.category || 'Uncategorized';

  private data = inject<{ paymentId: string }>(MAT_DIALOG_DATA);

  constructor(
    public amazon: AmazonService,
    private dialog: MatDialog,
    private ref: MatDialogRef<AmazonPurchaseDialogComponent>,
    private router: Router,
    private db: DbService,
    private editors: EditorDrawerService,
  ) {}

  async ngOnInit() {
    if (!this.payment?.linkedTransactionPaths?.length) return;
    this.busy = true;
    try {
      await this.amazon.loadLinked(this.payment);
    } catch {
      this.error = 'Could not load the linked transaction.';
    } finally {
      this.busy = false;
    }
  }

  get payment() {
    return this.amazon.payment(this.data.paymentId);
  }

  async link() {
    this.busy = true;
    try {
      await this.amazon.loadRecentMonths();
    } catch {
      this.error = 'Could not load recent transactions.';
      return;
    } finally {
      this.busy = false;
    }
    await firstValueFrom(
      this.dialog
        .open(AmazonLinkDialogComponent, {
          width: '660px',
          maxWidth: '96vw',
          autoFocus: false,
          data: { mode: 'bank', paymentId: this.data.paymentId },
        })
        .afterClosed(),
    );
  }

  async unlink(groupId: string) {
    this.busy = true;
    this.error = '';
    try {
      await this.amazon.unlink(groupId, this.data.paymentId);
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not unlink.';
    } finally {
      this.busy = false;
    }
  }

  async openBank(group: BankGroup) {
    this.error = '';
    if (!(await this.editors.requestClose())) return;
    const month = group.records[0].month;
    if (!(await this.db.requestMonthChange(`${month.slice(0, 2)}/${month.slice(2)}`))) return;
    this.ref.close();
    await this.router.navigate(['/transactions']);
    await this.editors.openTransactions(group.records.map((record) => record.transaction));
  }
}
