import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, ViewChild } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatPaginator } from '@angular/material/paginator';
import { MatSort } from '@angular/material/sort';
import { MatTableDataSource } from '@angular/material/table';
import { combineLatest, Subscription } from 'rxjs';
import moment, { Moment } from 'moment';
import { MAT_MOMENT_DATE_FORMATS, provideMomentDateAdapter } from '@angular/material-moment-adapter';
import { SharedModule } from '../shared/shared.module';
import { AmazonService } from './amazon.service';
import { AmazonBridgeService } from './amazon-bridge.service';
import { AmazonPayment, signedAmazonAmount } from './amazon.models';
import { AmazonPurchaseDialogComponent } from './amazon-purchase-dialog.component';

interface PurchaseRow {
  payment: AmazonPayment;
  date: string;
  title: string;
  amount: number;
  linked: string;
  search: string;
}
@Component({
  selector: 'app-amazon',
  standalone: true,
  imports: [SharedModule],
  providers: [
    provideMomentDateAdapter({
      ...MAT_MOMENT_DATE_FORMATS,
      display: { ...MAT_MOMENT_DATE_FORMATS.display, dateInput: 'MMMM YYYY' },
    }),
  ],
  template: `
    <main class="amazon-page">
      <div class="heading">
        <h1>Amazon purchases</h1>
        <button
          mat-icon-button
          class="collector-toggle"
          [class.connected]="connected"
          [class.active]="setup"
          [attr.aria-expanded]="setup"
          aria-controls="collector-settings"
          aria-label="Configure Chrome collector"
          [title]="connected ? 'Chrome collector connected' : 'Connect Chrome collector'"
          (click)="setup = !setup"
        >
          <mat-icon>{{ connected ? 'power' : 'power_off' }}</mat-icon>
        </button>
      </div>
      <section class="setup" id="collector-settings" *ngIf="setup">
        <div class="collector-heading">
          <h2>Chrome collector</h2>
          <span [class.connected]="connected">{{ connected ? 'Connected' : 'Not connected' }}</span>
        </div>
        <p>
          Reload BudgetApp Amazon Collector at <strong>chrome://extensions</strong> and copy its ID here. Sign in to
          Amazon in Chrome before syncing.
        </p>
        <div class="collector-controls">
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>Chrome extension ID</mat-label><input matInput [(ngModel)]="extensionId" [disabled]="working" />
          </mat-form-field>
          <button mat-stroked-button [disabled]="working" (click)="connect()">Connect collector</button>
        </div>
        <div class="actions">
          <mat-form-field subscriptSizing="dynamic"
            ><mat-label>History</mat-label
            ><mat-select [(ngModel)]="days" [disabled]="working"
              ><mat-option [value]="15">15 days</mat-option><mat-option [value]="30">30 days</mat-option
              ><mat-option [value]="60">60 days</mat-option></mat-select
            ></mat-form-field
          >
          <button mat-flat-button color="primary" [disabled]="working || (amazon.loading | async)" (click)="sync()">
            <mat-icon>sync</mat-icon>Sync Amazon
          </button>
          <button mat-stroked-button [disabled]="working" (click)="file.click()">Import collection</button>
          <input #file type="file" accept=".json,application/json" hidden (change)="importFile($event)" />
        </div>
      </section>
      <p class="notice" role="status" *ngIf="message">{{ message }}</p>
      <button mat-button *ngIf="waiting" (click)="controller?.abort()">Stop waiting</button>
      <p class="error" role="alert" *ngIf="error || (amazon.problem | async)">
        {{ error || (amazon.problem | async) }}
      </p>
      <mat-progress-bar *ngIf="working || (amazon.loading | async)" mode="indeterminate"></mat-progress-bar>
      <div class="filters">
        <mat-form-field
          ><mat-label>Search purchases</mat-label><mat-icon matPrefix>search</mat-icon
          ><input
            matInput
            [(ngModel)]="query"
            (ngModelChange)="filter()"
            placeholder="Items, order, amount or transaction"
        /></mat-form-field>
        <mat-form-field class="month-filter">
          <mat-label>Purchase month</mat-label>
          <input matInput readonly [matDatepicker]="picker" [value]="selectedMonth" (click)="picker.open()" />
          <mat-datepicker-toggle matSuffix [for]="picker"></mat-datepicker-toggle>
          <mat-datepicker #picker startView="year" (monthSelected)="selectMonth($event); picker.close()"></mat-datepicker>
        </mat-form-field>
        <mat-form-field
          ><mat-label>Linked status</mat-label
          ><mat-select [(ngModel)]="linkedStatus" (selectionChange)="filter()"
            ><mat-option value="all">All purchases</mat-option><mat-option value="linked">Linked</mat-option
            ><mat-option value="unlinked">Unlinked</mat-option></mat-select
          ></mat-form-field
        >
      </div>
      <div class="table-scroll">
        <table
          mat-table
          [dataSource]="source"
          [trackBy]="trackPayment"
          matSort
          matSortActive="date"
          matSortDirection="desc"
        >
          <ng-container matColumnDef="date"
            ><th mat-header-cell *matHeaderCellDef mat-sort-header>Date</th>
            <td mat-cell *matCellDef="let row">{{ row.date | date: 'MMM d, y' }}</td></ng-container
          >
          <ng-container matColumnDef="title"
            ><th mat-header-cell *matHeaderCellDef>Purchase</th>
            <td mat-cell *matCellDef="let row">
              <button
                class="purchase-title"
                [title]="row.title"
                (click)="details(row.payment.id); $event.stopPropagation()"
              >
                {{ row.title }}</button
              ><small>{{ row.payment.type }} · {{ orderLabel(row.payment) }}</small>
            </td></ng-container
          >
          <ng-container matColumnDef="amount"
            ><th mat-header-cell *matHeaderCellDef mat-sort-header>Amount</th>
            <td mat-cell *matCellDef="let row">{{ row.amount | currency }}</td></ng-container
          >
          <ng-container matColumnDef="linked"
            ><th mat-header-cell *matHeaderCellDef>Budget transaction</th>
            <td mat-cell *matCellDef="let row">
              <span class="linked" *ngIf="row.linked">
                <mat-icon>link</mat-icon>
                <span class="transaction-label" [title]="row.linked">{{ row.linked }}</span> </span
              ><span class="muted" *ngIf="!row.linked">{{
                row.payment.instrumentKind === 'card' ? 'Unlinked' : 'Gift card / other'
              }}</span>
            </td></ng-container
          >
          <tr mat-header-row *matHeaderRowDef="columns"></tr>
          <tr mat-row *matRowDef="let row; columns: columns" (click)="details(row.payment.id)"></tr>
          <tr *matNoDataRow>
            <td colspan="4" class="empty">
              {{ (amazon.loading | async) ? 'Loading purchases…' : 'No matching purchases for ' + rangeLabel + '.' }}
            </td>
          </tr>
        </table>
      </div>
      <div class="history-footer">
        <div class="history-range">
          <span aria-live="polite">{{ rangeLabel }}</span>
          <button mat-button color="primary" (click)="loadMore()" [disabled]="working || (amazon.loading | async)">
            <mat-icon>expand_more</mat-icon>Load more · {{ previousLabel }}
          </button>
        </div>
        <mat-paginator [pageSize]="25" [pageSizeOptions]="[25, 50, 100]" showFirstLastButtons></mat-paginator>
      </div>
    </main>
  `,
  styles: [
    `
      :host {
        font-family: Roboto, 'Helvetica Neue', sans-serif;
        display: block;
      }
      .amazon-page {
        padding: 20px;
        max-width: 1400px;
        margin: auto;
      }
      h1,
      h2 {
        font-family: inherit;
        font-weight: 500;
        margin: 0;
      }
      h1 {
        font-size: 24px;
      }
      h2 {
        font-size: 18px;
      }
      .heading,
      .actions,
      .filters {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }
      .heading {
        justify-content: space-between;
        margin-bottom: 18px;
      }
      .actions {
        margin-top: 16px;
        padding-top: 16px;
        border-top: 1px solid #dce8df;
      }
      .actions mat-form-field {
        width: 120px;
      }
      .filters {
        margin: 16px 0;
      }
      .filters mat-form-field:first-child {
        flex: 1;
        min-width: 220px;
      }
      .month-filter {
        width: 225px;
      }
      .month-filter input {
        cursor: pointer;
      }
      .filters mat-form-field:last-child {
        width: 170px;
      }
      .table-scroll {
        overflow: auto;
      }
      table {
        width: 100%;
        min-width: 720px;
        table-layout: fixed;
      }
      .mat-column-date {
        width: 135px;
      }
      .mat-column-amount {
        width: 120px;
      }
      .mat-column-linked {
        width: 28%;
      }
      td,
      th {
        padding: 8px 12px;
        white-space: nowrap;
      }
      td.mat-column-title,
      td.mat-column-linked {
        white-space: normal;
      }
      .purchase-title,
      .transaction-label {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        overflow: hidden;
        overflow-wrap: anywhere;
      }
      .transaction-label {
        -webkit-line-clamp: 2;
      }
      .purchase-title {
        -webkit-line-clamp: 3;
        max-width: 100%;
        text-align: left;
        border: 0;
        background: none;
        padding: 0;
        color: inherit;
        font: inherit;
        cursor: pointer;
      }
      small {
        display: block;
        color: #647268;
        font-size: 12px;
        margin-top: 3px;
      }
      tr.mat-mdc-row {
        cursor: pointer;
      }
      tr.mat-mdc-row:hover {
        background: #edf5ef;
      }
      .linked {
        display: flex;
        align-items: center;
        gap: 5px;
        color: #28783e;
      }
      .linked mat-icon {
        flex-shrink: 0;
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .muted {
        color: #677269;
      }
      .history-footer,
      .history-range,
      .collector-heading,
      .collector-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;
      }
      .history-footer,
      .collector-heading {
        justify-content: space-between;
      }
      .history-range,
      .collector-heading span {
        font-size: 13px;
        color: #58665b;
      }
      .connected,
      .collector-heading .connected {
        color: #28783e;
      }
      .collector-toggle.active {
        background: #e7f4ea;
        outline: 2px solid #28783e;
        outline-offset: 2px;
      }
      .setup {
        border: 1px solid #c7decd;
        border-radius: 12px;
        padding: 18px 20px;
        background: #fff;
        box-shadow: 0 2px 6px #18382012;
      }
      .setup p {
        font-size: 14px;
        line-height: 1.5;
        color: #46564a;
        margin: 8px 0 16px;
      }
      .collector-controls mat-form-field {
        width: min(400px, 100%);
      }
      .error {
        color: #ae2525;
      }
      .notice {
        color: #29683b;
      }
      .empty {
        padding: 28px;
        text-align: center;
        white-space: normal;
      }
      @media (max-width: 600px) {
        .amazon-page {
          padding: 12px;
        }
        .heading {
          align-items: flex-start;
        }
        .filters mat-form-field:first-child {
          flex-basis: 100%;
        }
        .filters .month-filter,
        .filters mat-form-field:last-child {
          flex: 1 1 145px;
          min-width: 0;
        }
        .actions {
          gap: 8px;
        }
        td,
        th {
          padding: 8px;
        }
      }
    `,
  ],
})
export class AmazonComponent implements AfterViewInit, OnDestroy {
  @ViewChild(MatPaginator) paginator: MatPaginator;

  @ViewChild(MatSort) sort: MatSort;

  source = new MatTableDataSource<PurchaseRow>([]);

  trackPayment = (_: number, row: PurchaseRow) => row.payment.id;

  columns = ['date', 'title', 'amount', 'linked'];

  query = '';

  linkedStatus = 'all';

  days = 30;

  working = false;

  waiting = false;

  setup = false;

  extensionId = '';

  message = '';

  error = '';

  controller: AbortController;

  connected = false;
  rangeLabel = '';
  previousLabel = '';
  private firstMonth = '';
  selectedMonth = moment().startOf('month');
  private purchaseMonth = this.selectedMonth.format('YYYY-MM');
  private subscription = new Subscription();

  constructor(
    public amazon: AmazonService,
    private bridge: AmazonBridgeService,
    private dialog: MatDialog,
    private changeDetector: ChangeDetectorRef,
  ) {
    this.extensionId = bridge.extensionId;
    if (this.extensionId) void this.checkConnection();
    this.source.filterPredicate = (row) =>
      (!this.query.trim() || row.search.includes(this.query.trim().toLowerCase())) &&
      (this.linkedStatus === 'all' || (this.linkedStatus === 'linked' ? !!row.linked : !row.linked));
    this.showMonth(this.purchaseMonth);
    this.filter();
    this.subscription.add(
      combineLatest([amazon.payments, amazon.orders, amazon.banks]).subscribe(([payments]) => {
        this.source.data = payments
          .filter((p) => {
            const month = p.date.slice(0, 7);
            return month >= this.firstMonth && month <= this.purchaseMonth;
          })
          .map((payment) => {
            const linked =
              amazon
                .linkedGroups(payment.id)
                .map((g) => g.records[0].transaction.description + ' ' + g.records[0].transaction.date)
                .join(', ') || (payment.linkedTransactionPaths?.length ? 'Linked' : '');
            return {
              payment,
              date: payment.date,
              title: amazon.paymentTitle(payment),
              amount: signedAmazonAmount(payment),
              linked,
              search: (amazon.paymentSearch(payment) + ' ' + linked).toLowerCase(),
            };
          });
        this.changeDetector.markForCheck();
      }),
    );
  }

  selectMonth(month: Moment) {
    this.selectedMonth = month;
    this.purchaseMonth = month.format('YYYY-MM');
    this.showMonth(this.purchaseMonth);
    this.filter();
  }

  private showMonth(month: string) {
    this.firstMonth = month;
    const first = moment(month, 'YYYY-MM');
    this.rangeLabel = first.format('MMM YYYY');
    if (month !== this.purchaseMonth) this.rangeLabel += ' – ' + moment(this.purchaseMonth, 'YYYY-MM').format('MMM YYYY');
    this.previousLabel = first.subtract(1, 'month').format('MMM YYYY');
    this.amazon.loadHistory(month, month !== this.purchaseMonth);
  }

  loadMore() {
    this.showMonth(moment(this.firstMonth, 'YYYY-MM').subtract(1, 'month').format('YYYY-MM'));
  }

  private async checkConnection() {
    const id = this.bridge.extensionId;
    try {
      await this.bridge.connect();
      if (id === this.bridge.extensionId) this.connected = true;
    } catch {
      if (id === this.bridge.extensionId) this.connected = false;
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  ngAfterViewInit() {
    this.source.paginator = this.paginator;
    this.source.sort = this.sort;
  }

  ngOnDestroy() {
    this.subscription.unsubscribe();
    this.amazon.closeHistory();
    this.controller?.abort();
  }

  filter() {
    this.source.filter = JSON.stringify([this.query, this.linkedStatus]);
    this.source.paginator?.firstPage();
  }

  orderLabel(p: AmazonPayment) {
    return p.orders.map((o) => 'Order …' + o.orderId.slice(-4)).join(', ') || 'No order reference';
  }

  details(paymentId: string) {
    this.dialog.open(AmazonPurchaseDialogComponent, {
      width: '700px',
      maxWidth: '96vw',
      autoFocus: false,
      data: { paymentId },
    });
  }

  async connect() {
    this.working = true;
    this.error = '';
    try {
      await this.bridge.connect(this.extensionId);
      this.connected = true;
      this.message = 'Chrome collector connected.';
    } catch (error) {
      this.fail(error);
      if (this.extensionId.trim() === this.bridge.extensionId) this.connected = false;
    } finally {
      this.working = false;
      this.changeDetector.markForCheck();
    }
  }

  async sync() {
    if (!this.bridge.extensionId) {
      this.error = 'Connect the Chrome collector before syncing.';
      this.setup = true;
      return;
    }
    this.working = true;
    this.waiting = true;
    this.error = '';
    this.message = 'Opening Amazon collector…';
    this.controller = new AbortController();
    try {
      const result = await this.bridge.sync(this.days, this.controller.signal, (message) => (this.message = message));
      this.waiting = false;
      this.connected = true;
      await this.importData(result.data);
      await result.acknowledge();
    } catch (error) {
      this.fail(error);
      if (!this.controller.signal.aborted) void this.checkConnection();
    } finally {
      this.working = false;
      this.waiting = false;
      this.changeDetector.markForCheck();
    }
  }

  async importFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.working = true;
    this.error = '';
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a collection smaller than 10 MB.');
      await this.importData(JSON.parse(await file.text()));
    } catch (error) {
      this.fail(error);
    } finally {
      this.working = false;
      input.value = '';
    }
  }

  private async importData(data: unknown) {
    const result = await this.amazon.importCollection(data, this.days);
    this.message = `${result.complete ? 'Collection imported' : 'Partial collection imported'}: ${result.payments} payments and ${result.orders} orders. Clear matches link automatically. Reimporting the same collection updates existing records.`;
  }

  private fail(error: unknown) {
    this.message = '';
    this.error = error instanceof Error ? error.message : 'Amazon sync could not finish.';
  }
}
