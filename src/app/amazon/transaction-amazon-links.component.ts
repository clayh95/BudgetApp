import { Component, Input, Output, EventEmitter } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { SharedModule } from '../shared/shared.module';
import { ITransaction } from '../core/dataTypes';
import { AmazonService } from './amazon.service';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
import { AmazonPurchaseDialogComponent } from './amazon-purchase-dialog.component';
import { paymentIds, signedAmazonAmount } from './amazon.models';

@Component({
  selector: 'app-transaction-amazon-links',
  standalone: true,
  imports: [SharedModule],
  styleUrls: ['./amazon-dialogs.scss'],
  template: `
    <section class="transaction-links">
      <div class="dialog-heading">
        <h3>Amazon charges</h3>
        <button mat-button [disabled]="disabled || busy || pending" (click)="link()">
          <mat-icon>link</mat-icon>Link Amazon charge
        </button>
      </div>
      <p class="muted" *ngIf="disabled">Save transaction changes before linking purchases.</p>
      <p class="muted" *ngIf="pending">Amazon matching is available for posted transactions.</p>
      <div class="linked-record" *ngFor="let p of linked">
        <button mat-button (click)="details(p.id)" [disabled]="disabled">{{ title(p.id) }}</button
        ><small>{{ p.date | date: 'MMM d, y' }} · {{ p.type }} · {{ amount(p) | currency }}</small
        ><button mat-button [disabled]="disabled || busy" (click)="unlink(p.id)">Unlink</button>
      </div>
      <p class="muted" *ngIf="!linked.length">No Amazon charge linked.</p>
      <p class="error" role="alert" *ngIf="error">{{ error }}</p>
    </section>
  `,
})
export class TransactionAmazonLinksComponent {
  @Input() records: ITransaction[] = [];

  @Input() disabled = false;

  @Output() linksChanged = new EventEmitter<void>();

  busy = false;

  error = '';

  amount = signedAmazonAmount;

  constructor(
    public amazon: AmazonService,
    private dialog: MatDialog,
  ) {
    this.amazon.loadHistory();
  }

  get groupId() {
    return this.records[0]?.xId || this.records[0]?.id;
  }

  get pending() {
    return this.records.some((t) => t.status?.toLowerCase() === 'pending');
  }

  get linked() {
    const ids = new Set(
      this.records.flatMap((record) =>
        paymentIds(this.amazon.banks.value.find((bank) => bank.transaction.id === record.id)?.transaction || record),
      ),
    );
    return this.amazon.payments.value.filter((p) => ids.has(p.id));
  }

  title(id: string) {
    const p = this.amazon.payment(id);
    const titles =
      p?.orders.flatMap((ref) => this.amazon.order(ref.orderId)?.items.map((item) => item.title) || []) || [];
    return titles.join(', ') || p?.orders.map((o) => 'Order …' + o.orderId.slice(-4)).join(', ') || 'Amazon payment';
  }

  async link() {
    if (this.disabled || this.pending) return;
    const result = await firstValueFrom(
      this.dialog
        .open(AmazonLinkDialogComponent, {
          width: '660px',
          maxWidth: '96vw',
          autoFocus: false,
          data: { mode: 'payment', groupId: this.groupId },
        })
        .afterClosed(),
    );
    if (result) this.linksChanged.emit();
  }

  async details(id: string) {
    await firstValueFrom(
      this.dialog
        .open(AmazonPurchaseDialogComponent, {
          width: '700px',
          maxWidth: '96vw',
          autoFocus: false,
          data: { paymentId: id },
        })
        .afterClosed(),
    );
    this.linksChanged.emit();
  }

  async unlink(id: string) {
    this.busy = true;
    this.error = '';
    try {
      await this.amazon.unlink(this.groupId, id);
      this.linksChanged.emit();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not unlink.';
    } finally {
      this.busy = false;
    }
  }
}
