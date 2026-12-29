import { Component, inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideMomentDateAdapter } from '@angular/material-moment-adapter';
import moment, { Moment } from 'moment';
import { SharedModule } from '../shared/shared.module';
import { AmazonService } from './amazon.service';
import { paymentIds, signedAmazonAmount } from './amazon.models';
import { bankDate, isPostedGroup } from './amazon.logic';

@Component({
  selector: 'app-amazon-link-dialog',
  standalone: true,
  imports: [SharedModule],
  providers: [provideMomentDateAdapter()],
  template: `
    <div class="purchase-heading">
      <h2 mat-dialog-title>
        @if (context; as source) {
          <span class="purchase-description">
            {{ source.title }}
            <small>{{ source.date | date: 'MMM d, y' }}{{ source.refund ? ' · Refund' : '' }}</small>
          </span>
          <app-money [amount]="source.amount" variant="neutral" />
        } @else {
          {{ data.mode === 'bank' ? 'Link budget transaction' : 'Link Amazon charge' }}
        }
      </h2>
      <button mat-icon-button mat-dialog-close aria-label="Close link dialog"><mat-icon>close</mat-icon></button>
    </div>
    <mat-dialog-content>
      <div class="bank-filters">
        <mat-form-field
          class="full"
          [class.search-only]="data.mode === 'payment'"
          appearance="outline"
          subscriptSizing="dynamic"
        >
          <mat-label>Search {{ data.mode === 'payment' ? 'Amazon purchases' : 'bank transactions' }}</mat-label>
          <mat-icon matPrefix>search</mat-icon>
          <input
            matInput
            [(ngModel)]="query"
            (ngModelChange)="selected = null"
            placeholder="Description, items, order, date or amount"
            cdkFocusInitial
          />
        </mat-form-field>
        @if (data.mode === 'bank') {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Linked status</mat-label>
            <mat-select [(ngModel)]="status" (selectionChange)="selected = null">
              <mat-option value="unlinked">Unlinked</mat-option>
              <mat-option value="all">All</mat-option>
              <mat-option value="linked">Linked</mat-option>
            </mat-select>
          </mat-form-field>
        }
        <div class="filters date-fields">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>From</mat-label>
            <input
              matInput
              [matDatepicker]="startPicker"
              [(ngModel)]="startDate"
              [max]="endDate"
              (ngModelChange)="selected = null"
            />
            <mat-datepicker-toggle matSuffix [for]="startPicker" />
            <mat-datepicker #startPicker />
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>To</mat-label>
            <input
              matInput
              [matDatepicker]="endPicker"
              [(ngModel)]="endDate"
              [min]="startDate"
              (ngModelChange)="selected = null"
            />
            <mat-datepicker-toggle matSuffix [for]="endPicker" />
            <mat-datepicker #endPicker />
          </mat-form-field>
        </div>
      </div>
      <div class="results" role="listbox" aria-label="Records to link">
        <button
          type="button"
          class="result"
          *ngFor="let row of rows"
          [disabled]="row.disabled || saving"
          [class.selected]="selected === row.id"
          [attr.aria-selected]="selected === row.id"
          role="option"
          (click)="selected = row.id"
        >
          <mat-icon>{{ selected === row.id ? 'radio_button_checked' : 'radio_button_unchecked' }}</mat-icon>
          <span
            ><strong>{{ row.title }}</strong
            ><small>{{ row.subtitle }}</small
            ><small *ngIf="row.disabled">{{ row.disabled }}</small></span
          ><strong><app-money [amount]="row.value" /></strong>
        </button>
        <p class="empty" *ngIf="!rows.length">No matching records.</p>
      </div>
      <p class="warning" *ngIf="amountsDiffer">Amounts differ. Link only if this is the correct purchase.</p>
      <p role="alert" class="error" *ngIf="error">{{ error }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end"
      ><button mat-button mat-dialog-close [disabled]="saving">Cancel</button
      ><button mat-flat-button color="primary" [disabled]="!selected || saving" (click)="link()">
        {{ saving ? 'Linking…' : 'Link selected record' }}
      </button></mat-dialog-actions
    >
  `,
  styleUrls: ['./amazon-dialogs.scss', './amazon-link-dialog.component.scss'],
})
export class AmazonLinkDialogComponent {
  query = '';

  startDate: Moment | null = null;

  endDate: Moment | null = null;

  status = 'unlinked';

  selected: string | null = null;

  saving = false;

  error = '';

  public data = inject<{ mode: 'payment' | 'bank'; groupId?: string; paymentId?: string }>(MAT_DIALOG_DATA);

  constructor(
    public amazon: AmazonService,
    private ref: MatDialogRef<AmazonLinkDialogComponent>,
  ) {
    const [selected, previous] = amazon.linkMonths();
    this.startDate = moment(previous, 'MMYYYY', true).startOf('month');
    this.endDate = moment(selected, 'MMYYYY', true).endOf('month');
  }

  get context() {
    if (this.data.mode === 'bank') {
      const p = this.amazon.payment(this.data.paymentId);
      return p
        ? {
            title: this.amazon.paymentTitle(p),
            date: p.date,
            refund: p.type === 'refund',
            amount: p.amountMinorUnits / 100,
          }
        : null;
    }
    const group = this.amazon.groups().find((g) => g.key === this.data.groupId);
    if (!group) return null;
    const transaction = group.records[0].transaction;
    return {
      title: transaction.description,
      date: bankDate(transaction.date),
      refund: group.amountMinorUnits > 0,
      amount: Math.abs(group.amountMinorUnits) / 100,
    };
  }

  get rows(): {
    id: string;
    title: string;
    subtitle: string;
    value: number;
    date: string;
    linked: boolean;
    disabled: string;
  }[] {
    const rows =
      this.data.mode === 'payment'
        ? this.amazon.payments.value.map((p) => {
            const linked = !!p.linkedTransactionPaths?.length || !!this.amazon.linkedGroups(p.id).length;
            return {
              id: p.id,
              title: this.amazon.paymentTitle(p),
              search: this.amazon.paymentSearch(p),
              subtitle: `${p.date} · ${p.type} · ${p.orders.map((o) => 'Order …' + o.orderId.slice(-4)).join(', ')}`,
              value: signedAmazonAmount(p),
              date: p.date,
              linked,
              disabled:
                p.instrumentKind !== 'card'
                  ? p.instrumentKind === 'gift-card'
                    ? 'Gift card'
                    : 'Unknown payment method'
                  : linked
                    ? 'Already linked — unlink first'
                    : '',
            };
          })
        : this.amazon
            .groups()
            .filter((g) => g.records.every((r) => this.amazon.linkMonths().includes(r.month)))
            .filter(isPostedGroup)
            .map((g) => ({
              id: g.key,
              title: g.records[0].transaction.description,
              subtitle: `${g.records[0].transaction.date} · ${g.records.map((r) => r.transaction.category || 'Uncategorized').join(', ')} · ${g.records[0].month.slice(0, 2)}/${g.records[0].month.slice(2)}`,
              value: g.amountMinorUnits / 100,
              date: bankDate(g.records[0].transaction.date) || '',
              linked: g.records.some((r) => paymentIds(r.transaction).length > 0),
              disabled: '',
            }));
    const query = this.query.trim().toLowerCase();
    const from = this.startDate?.format('YYYY-MM-DD');
    const to = this.endDate?.format('YYYY-MM-DD');
    return rows.filter(
      (row) =>
        (!query ||
          `${row.title} ${row.subtitle} ${row.value.toFixed(2)} ${'search' in row ? row.search : ''}`
            .toLowerCase()
            .includes(query)) &&
        (!from || row.date >= from) &&
        (!to || row.date <= to) &&
        (this.status === 'all' || (this.status === 'linked' ? row.linked : !row.linked)),
    );
  }

  get amountsDiffer() {
    const chosen = this.rows.find((row) => row.id === this.selected);
    if (!chosen) return false;
    const origin =
      this.data.mode === 'payment'
        ? this.amazon.groups().find((g) => g.key === this.data.groupId)?.amountMinorUnits
        : this.amazon.payment(this.data.paymentId)
          ? Math.round(signedAmazonAmount(this.amazon.payment(this.data.paymentId)) * 100)
          : null;
    return origin !== Math.round(chosen.value * 100);
  }

  async link() {
    if (!this.selected || this.saving) return;
    this.saving = true;
    this.error = '';
    try {
      await this.amazon.link(
        this.data.mode === 'payment' ? this.data.groupId : this.selected,
        this.data.mode === 'payment' ? this.selected : this.data.paymentId,
      );
      this.ref.close(true);
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'The link could not be saved.';
    } finally {
      this.saving = false;
    }
  }
}
