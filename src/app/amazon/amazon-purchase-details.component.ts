import { ChangeDetectorRef, Component, inject, Input, TemplateRef, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom, map, merge } from 'rxjs';
import { Router } from '@angular/router';
import { SharedModule } from '../shared/shared.module';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal.component';
import { ConfirmModalButtons } from '../core/dataTypes';
import { DbService } from '../core/db.service';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';
import { AmazonService } from './amazon.service';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
import { signedAmazonAmount, BankGroup } from './amazon.models';

const summaryLabels: Record<string, string> = {
  subtotal: 'Item subtotal',
  shipping: 'Shipping & handling',
  giftWrap: 'Gift wrap',
  promotion: 'Promotion',
  beforeTax: 'Total before tax',
  tax: 'Estimated tax',
  giftCard: 'Gift card',
  refund: 'Refund total',
};

@Component({
  selector: 'app-amazon-purchase-details',
  standalone: true,
  imports: [SharedModule],
  styleUrls: ['./amazon-dialogs.scss', './amazon-purchase-details.component.scss'],
  template: `
    <ng-template #header>
      <span class="payment-header" *ngIf="payment as p">
        <time [attr.datetime]="p.date">{{ p.date | date: 'MMM d, y' }}</time>
        <app-money [amount]="amount(p)" />
      </span>
    </ng-template>
    <ng-container *ngIf="payment as p; else unavailablePayment">
      <div class="items">
        <ng-container *ngFor="let reference of p.orders">
          <div class="item" *ngFor="let item of amazon.order(reference.orderId)?.items">
            <span
              >{{ item.title }}<small *ngIf="p.orders.length > 1">Order …{{ reference.orderId.slice(-4) }}</small
              ><small *ngIf="item.refundStatus">Refunded</small></span
            >
            <span>
              @if (item.unitPriceMinorUnits === null) {
                Price unavailable
              } @else {
                <app-money [amount]="item.unitPriceMinorUnits / 100" variant="neutral" />
              }
            </span>
          </div>
        </ng-container>
      </div>
      @let breakdowns = orderBreakdowns;
      @if (breakdowns.length) {
        <details class="charges">
          <summary>Additional charges & credits <mat-icon aria-hidden="true">expand_more</mat-icon></summary>
          @for (breakdown of breakdowns; track breakdown.orderId) {
            @if (p.orders.length > 1) {
              <small>Order …{{ breakdown.orderId.slice(-4) }}</small>
            }
            @for (row of breakdown.rows; track $index) {
              <div class="charge">
                <span>{{ row.label }}</span>
                <app-money [amount]="row.amountMinorUnits / 100" variant="neutral" />
              </div>
            }
          }
        </details>
      }
      <section class="order">
        <div class="order-details" *ngFor="let reference of p.orders">
          <div class="order-heading">
            <h3>Order …{{ reference.orderId.slice(-4) }}</h3>
            <a [href]="reference.orderUrl" target="_blank" rel="noopener noreferrer">
              View on Amazon <mat-icon>open_in_new</mat-icon>
            </a>
          </div>
          <ng-container *ngIf="amazon.order(reference.orderId) as order; else unavailable">
            <p class="muted">
              Placed {{ order.orderDate | date: 'MMM d, y' }} · Order total
              <app-money [amount]="order.summary['total'] / 100" variant="neutral" />
            </p>
          </ng-container>
          <ng-template #unavailable>
            <p class="muted" role="status">
              {{ (amazon.loading | async) ? 'Loading order details…' : 'Order details have not been collected yet.' }}
            </p>
          </ng-template>
        </div>
        <div class="payment-method">
          <mat-icon>credit_card</mat-icon>
          {{
            p.instrumentKind === 'unknown'
              ? 'Unknown payment method'
              : p.instrumentName || (p.instrumentKind === 'gift-card' ? 'Gift card' : 'Card')
          }}
          {{ p.lastFour ? '•••• ' + p.lastFour : '' }}
          <span>{{ p.type | titlecase }}</span>
        </div>
      </section>
      <section class="budget-link" *ngIf="linkedGroups$ | async as groups">
        <p class="muted" role="status" *ngIf="busy && p.linkedTransactionPaths?.length && !groups.length">
          Loading linked transaction…
        </p>
        <p class="muted" *ngIf="!busy && !error && p.linkedTransactionPaths?.length && !groups.length">
          Linked transaction unavailable.
        </p>
        <div class="linked-record" *ngFor="let group of groups">
          <button class="bank-transaction" type="button" (click)="openBank(group)">
            <span>{{ group.records[0].transaction.description }}</span>
            <app-money [amount]="group.amountMinorUnits / 100" />
            <small
              >{{ group.records[0].transaction.date }} · {{ group.records.map(category).join(', ') }} ·
              {{ group.records[0].month.slice(0, 2) }}/{{ group.records[0].month.slice(2) }}</small
            >
          </button>
          <button mat-stroked-button class="unlink" [disabled]="busy" (click)="unlink(group.key)">
            <mat-icon>link_off</mat-icon>Unlink
          </button>
        </div>
        <button
          mat-stroked-button
          *ngIf="!p.linkedTransactionPaths?.length && !groups.length"
          [disabled]="busy || p.instrumentKind !== 'card'"
          (click)="link()"
        >
          <mat-icon>link</mat-icon>Link transaction
        </button>
      </section>
      <p role="alert" class="error" *ngIf="error">{{ error }}</p>
    </ng-container>
    <ng-template #unavailablePayment><p role="status">Purchase unavailable.</p></ng-template>
  `,
})
export class AmazonPurchaseDetailsComponent {
  readonly headerTemplate = viewChild.required<TemplateRef<unknown>>('header');

  busy = false;

  error = '';

  amount = signedAmazonAmount;

  category = (record: any) => record.transaction.category || 'Uncategorized';

  @Input({ required: true }) paymentId: string;

  private changeDetector = inject(ChangeDetectorRef);

  readonly amazon = inject(AmazonService);

  readonly linkedGroups$ = this.amazon.banks.pipe(map(() => this.amazon.linkedGroups(this.paymentId)));

  constructor(
    private dialog: MatDialog,
    private router: Router,
    private db: DbService,
    private editors: EditorDrawerService,
  ) {
    // A payment can be opened before its order items arrive.
    merge(this.amazon.payments, this.amazon.orders)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.changeDetector.markForCheck());
  }

  async ngOnInit() {
    if (!this.payment?.linkedTransactionPaths?.length) return;
    this.busy = true;
    try {
      await this.amazon.loadLinked(this.payment);
    } catch {
      this.error = 'Could not load the linked transaction.';
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  get payment() {
    return this.amazon.payment(this.paymentId);
  }

  get orderBreakdowns() {
    return (this.payment?.orders ?? []).flatMap(({ orderId }) => {
      const order = this.amazon.order(orderId);
      if (!order) return [];
      const rows = Object.entries(summaryLabels)
        .filter(([key]) => order.summary[key] !== null && order.summary[key] !== undefined)
        .map(([key, label]) => ({ label, amountMinorUnits: order.summary[key] }));
      rows.push(...(order.otherTotals ?? []));
      return rows.length ? [{ orderId, rows }] : [];
    });
  }

  async link() {
    this.busy = true;
    try {
      await this.amazon.loadLinkMonths();
    } catch {
      this.error = 'Could not load transactions for linking.';
      return;
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
    if (!this.editors.opened || this.editors.purchaseId() !== this.paymentId) return;
    await firstValueFrom(
      this.dialog
        .open(AmazonLinkDialogComponent, {
          width: '660px',
          maxWidth: '96vw',
          autoFocus: false,
          data: { mode: 'bank', paymentId: this.paymentId },
        })
        .afterClosed(),
    );
  }

  async unlink(groupId: string) {
    this.busy = true;
    this.error = '';
    try {
      await this.amazon.unlink(groupId, this.paymentId);
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not unlink.';
    } finally {
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  async openBank(group: BankGroup) {
    this.error = '';
    const month = group.records[0].month;
    const switchMonth = month !== this.db.getMonthPKValue();
    if (switchMonth) {
      const target = `${month.slice(0, 2)}/${month.slice(2)}`;
      const confirmation = this.dialog.open(ConfirmModalComponent, {
        width: '400px',
        maxWidth: '90vw',
        data: {
          title: 'Switch budget month?',
          message: `This transaction belongs to ${target}. Switch to that budget month and open it on the Transactions page?`,
          buttons: [ConfirmModalButtons.yes, ConfirmModalButtons.no],
          matIconName: 'calendar_month',
        },
      });
      if (!(await firstValueFrom(confirmation.afterClosed()))) return;
      if (!(await this.db.requestMonthChange(target))) return;
    }
    if (switchMonth && !(await this.router.navigate(['/transactions']))) return;
    await this.editors.openTransactions(group.records.map((record) => record.transaction));
  }
}
