import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChangeDetectorRef, Component, Input, Output, EventEmitter } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom, merge } from 'rxjs';
import { SharedModule } from '../shared/shared.module';
import { ITransaction } from '../core/dataTypes';
import { AmazonService } from './amazon.service';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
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
      @let charges = linked;
      <div class="linked-record" *ngFor="let p of charges">
        <button mat-button (click)="purchaseRequested.emit(p.id)" [disabled]="busy">{{ amazon.paymentTitle(p) }}</button
        ><small>{{ p.date | date: 'MMM d, y' }} · {{ p.type }} · <app-money [amount]="amount(p)" /></small
        ><button mat-button [disabled]="disabled || busy" (click)="unlink(p.id)">Unlink</button>
      </div>
      @if (amazon.problem | async; as problem) {
        <p class="error" role="alert">{{ problem }}</p>
      } @else if (!charges.length) {
        @if (amazon.loading | async) {
          <p class="muted" role="status">Loading Amazon charges…</p>
        } @else if (linkedIds.size) {
          <p class="muted">Linked Amazon charge unavailable.</p>
        } @else {
          <p class="muted">No Amazon charge linked.</p>
        }
      }
      <p class="error" role="alert" *ngIf="error">{{ error }}</p>
    </section>
  `,
})
export class TransactionAmazonLinksComponent {
  @Input() records: ITransaction[] = [];

  @Input() disabled = false;

  @Output() purchaseRequested = new EventEmitter<string>();

  @Output() linksChanged = new EventEmitter<void>();

  busy = false;

  error = '';

  amount = signedAmazonAmount;

  constructor(
    public amazon: AmazonService,
    private dialog: MatDialog,
    changeDetector: ChangeDetectorRef,
  ) {
    this.amazon.loadHistory();
    merge(amazon.banks, amazon.payments, amazon.orders)
      .pipe(takeUntilDestroyed())
      .subscribe(() => changeDetector.markForCheck());
  }

  get groupId() {
    return this.records[0]?.xId || this.records[0]?.id;
  }

  get pending() {
    return this.records.some((t) => t.status?.toLowerCase() === 'pending');
  }

  get linkedIds() {
    return new Set(
      this.records.flatMap((record) =>
        paymentIds(this.amazon.banks.value.find((bank) => bank.transaction.id === record.id)?.transaction || record),
      ),
    );
  }

  get linked() {
    const ids = this.linkedIds;
    return this.amazon.payments.value.filter((p) => ids.has(p.id));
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
