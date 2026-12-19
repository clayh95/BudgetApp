import { AfterViewInit, Component, OnDestroy, ViewChild } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatPaginator } from '@angular/material/paginator';
import { MatSort } from '@angular/material/sort';
import { MatTableDataSource } from '@angular/material/table';
import { combineLatest, Subscription } from 'rxjs';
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
  template: `
    <main class="amazon-page">
      <div class="heading">
        <h1>Amazon purchases</h1>
        <div class="actions">
          <mat-form-field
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
          <button mat-icon-button aria-label="Configure Chrome collector" (click)="setup = !setup">
            <mat-icon>settings</mat-icon>
          </button>
        </div>
      </div>
      <section class="setup" *ngIf="setup">
        <h2>Connect Chrome collector</h2>
        <p>
          Reload BudgetApp Amazon Collector in chrome://extensions, copy its extension ID, then connect here. Sign in to
          Amazon in Chrome before syncing.
        </p>
        <mat-form-field
          ><mat-label>Chrome extension ID</mat-label><input matInput [(ngModel)]="extensionId" /></mat-form-field
        ><button mat-stroked-button [disabled]="working" (click)="connect()">Connect collector</button>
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
        <mat-form-field
          ><mat-label>Linked status</mat-label
          ><mat-select [(ngModel)]="linkedStatus" (selectionChange)="filter()"
            ><mat-option value="all">All purchases</mat-option><mat-option value="linked">Linked</mat-option
            ><mat-option value="unlinked">Unlinked</mat-option></mat-select
          ></mat-form-field
        >
      </div>
      <div class="table-scroll">
        <table mat-table [dataSource]="source" matSort matSortActive="date" matSortDirection="desc">
          <ng-container matColumnDef="date"
            ><th mat-header-cell *matHeaderCellDef mat-sort-header>Date</th>
            <td mat-cell *matCellDef="let row">{{ row.date | date: 'MMM d, y' }}</td></ng-container
          >
          <ng-container matColumnDef="title"
            ><th mat-header-cell *matHeaderCellDef>Purchase</th>
            <td mat-cell *matCellDef="let row">
              <button class="purchase-title" (click)="details(row.payment.id); $event.stopPropagation()">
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
              <span class="linked" *ngIf="row.linked"><mat-icon>link</mat-icon>{{ row.linked }}</span
              ><span class="muted" *ngIf="!row.linked">{{
                row.payment.instrumentKind === 'card' ? 'Unlinked' : 'Gift card / other'
              }}</span>
            </td></ng-container
          >
          <tr mat-header-row *matHeaderRowDef="columns"></tr>
          <tr mat-row *matRowDef="let row; columns: columns" (click)="details(row.payment.id)"></tr>
          <tr *matNoDataRow>
            <td colspan="4" class="empty">
              {{
                (amazon.loading | async)
                  ? 'Loading purchases…'
                  : 'No purchases found. Sync Amazon or import your saved collection.'
              }}
            </td>
          </tr>
        </table>
      </div>
      <mat-paginator [pageSize]="25" [pageSizeOptions]="[25, 50, 100]" showFirstLastButtons></mat-paginator>
    </main>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .amazon-page {
        padding: 20px;
        max-width: 1400px;
        margin: auto;
      }
      h1 {
        font-size: 24px;
        margin: 0;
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
      .filters mat-form-field:last-child {
        width: 170px;
      }
      .table-scroll {
        overflow: auto;
      }
      table {
        width: 100%;
      }
      td,
      th {
        padding: 8px 12px;
        white-space: nowrap;
      }
      td:nth-child(2) {
        min-width: 250px;
        max-width: 600px;
        white-space: normal;
      }
      .purchase-title {
        display: block;
        text-align: left;
        border: 0;
        background: none;
        padding: 0;
        color: inherit;
        font: inherit;
        cursor: pointer;
      }
      .purchase-title:hover {
        text-decoration: underline;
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
        font-size: 18px;
        width: 18px;
        height: 18px;
      }
      .muted {
        color: #677269;
      }
      .setup {
        background: #f0f5f1;
        padding: 16px;
        border-radius: 8px;
      }
      .setup mat-form-field {
        width: min(380px, 100%);
        margin-right: 12px;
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

  private subscription: Subscription;

  constructor(
    public amazon: AmazonService,
    private bridge: AmazonBridgeService,
    private dialog: MatDialog,
  ) {
    amazon.loadHistory();
    this.extensionId = bridge.extensionId;
    this.source.filterPredicate = (row) =>
      (!this.query.trim() || row.search.includes(this.query.trim().toLowerCase())) &&
      (this.linkedStatus === 'all' || (this.linkedStatus === 'linked' ? !!row.linked : !row.linked));
    this.subscription = combineLatest([amazon.payments, amazon.orders, amazon.banks]).subscribe(([payments]) => {
      this.source.data = payments.map((payment) => {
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
      this.filter();
    });
  }

  ngAfterViewInit() {
    this.source.paginator = this.paginator;
    this.source.sort = this.sort;
  }

  ngOnDestroy() {
    this.subscription.unsubscribe();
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
      this.bridge.extensionId = this.extensionId;
      await this.bridge.connect();
      this.setup = false;
      this.message = 'Chrome collector connected.';
    } catch (error) {
      this.fail(error);
    } finally {
      this.working = false;
    }
  }

  async sync() {
    if (!this.bridge.extensionId) {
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
      await this.importData(result.data);
      await result.acknowledge();
    } catch (error) {
      this.fail(error);
    } finally {
      this.working = false;
      this.waiting = false;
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
