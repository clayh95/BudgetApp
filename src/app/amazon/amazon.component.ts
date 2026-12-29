import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, OnDestroy, ViewChild } from '@angular/core';
import { MatPaginator } from '@angular/material/paginator';
import { MatSort } from '@angular/material/sort';
import { MatTableDataSource } from '@angular/material/table';
import { combineLatest, distinctUntilChanged, Subscription } from 'rxjs';
import { DbService } from '../core/db.service';
import { SharedModule } from '../shared/shared.module';
import { AmazonService } from './amazon.service';
import { AmazonBridgeService } from './amazon-bridge.service';
import { AmazonPayment, signedAmazonAmount } from './amazon.models';
import { SectionDrawerComponent } from '../section-drawer/section-drawer.component';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';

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
  imports: [SharedModule, SectionDrawerComponent],
  template: `
    <main class="amazon-page">
      <mat-card #purchases class="purchases-card">
        <mat-card-content>
          <ng-container *ngIf="!setup" [ngTemplateOutlet]="feedback"></ng-container>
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
                  {{ row.title }}
                </button>
              </td></ng-container
            >
            <ng-container matColumnDef="amount"
              ><th mat-header-cell *matHeaderCellDef mat-sort-header>Amount</th>
              <td mat-cell *matCellDef="let row"><app-money [amount]="row.amount" /></td
            ></ng-container>
            <ng-container matColumnDef="linked"
              ><th mat-header-cell *matHeaderCellDef>Budget transaction</th>
              <td mat-cell *matCellDef="let row">
                <span class="linked" *ngIf="row.linked">
                  <mat-icon>link</mat-icon>
                  <span class="transaction-label" [title]="row.linked">{{ row.linked }}</span> </span
                ><span class="muted" *ngIf="!row.linked">{{
                  row.payment.instrumentKind === 'card'
                    ? 'Unlinked'
                    : row.payment.instrumentKind === 'gift-card'
                      ? 'Gift card'
                      : 'Unknown payment method'
                }}</span>
              </td></ng-container
            >
            <tr mat-header-row *matHeaderRowDef="columns; sticky: true"></tr>
            <tr mat-row *matRowDef="let row; columns: columns" (click)="details(row.payment.id)"></tr>
            <tr *matNoDataRow>
              <td colspan="4" class="empty">
                {{ (amazon.loading | async) ? 'Loading purchases…' : 'No matching purchases for this month.' }}
              </td>
            </tr>
          </table>
        </mat-card-content>
      </mat-card>
      <footer>
        <div class="filters">
          <mat-form-field appearance="outline" subscriptSizing="dynamic"
            ><mat-label>Search purchases</mat-label><mat-icon matPrefix>search</mat-icon
            ><input
              matInput
              [(ngModel)]="query"
              (ngModelChange)="filter()"
              placeholder="Items, order, amount or transaction"
          /></mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic"
            ><mat-label>Linked status</mat-label
            ><mat-select [(ngModel)]="linkedStatus" (selectionChange)="filter()"
              ><mat-option value="all">All purchases</mat-option><mat-option value="linked">Linked</mat-option
              ><mat-option value="unlinked">Unlinked</mat-option></mat-select
            ></mat-form-field
          >
          <button
            mat-icon-button
            class="collector-toggle"
            [class.connected]="connected"
            [class.active]="setup"
            [attr.aria-expanded]="setup"
            aria-controls="collector-settings"
            aria-label="Configure Chrome collector"
            [title]="connected ? 'Chrome collector connected' : 'Connect Chrome collector'"
            (click)="toggleCollector()"
          >
            <mat-icon>{{ connected ? 'power' : 'power_off' }}</mat-icon>
          </button>
        </div>
        <mat-paginator
          (page)="scrollToTop()"
          [pageSize]="10"
          [pageSizeOptions]="[10, 25, 50]"
          showFirstLastButtons
        ></mat-paginator>
      </footer>
    </main>
    <app-section-drawer
      class="compact-editor"
      id="collector-settings"
      label="Chrome collector"
      [opened]="setup"
      (closeRequested)="setup = false"
    >
      <h2 drawer-header>Chrome collector</h2>
      <div drawer-body>
        <section class="setup" *ngIf="setup">
          <div class="collector-heading" [class.connected]="connected">
            <mat-icon>{{ connected ? 'power' : 'power_off' }}</mat-icon>
            {{ connected ? 'Connected' : 'Not connected' }}
          </div>
          <p>Reload BudgetApp Amazon Collector at <strong>chrome://extensions</strong> and paste its ID below.</p>
          <div class="collector-controls">
            <mat-form-field appearance="outline" subscriptSizing="dynamic">
              <mat-label>Chrome extension ID</mat-label
              ><input matInput [(ngModel)]="extensionId" [disabled]="working" />
            </mat-form-field>
            <button mat-stroked-button [disabled]="working" (click)="connect()">Connect collector</button>
          </div>
          <p>Sign in to Amazon in Chrome before syncing.</p>
          <div class="actions">
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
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
        <ng-container *ngIf="setup" [ngTemplateOutlet]="feedback"></ng-container>
      </div>
    </app-section-drawer>
    <ng-template #feedback>
      <p class="notice" role="status" *ngIf="message">{{ message }}</p>
      <button mat-button *ngIf="waiting" (click)="controller?.abort()">Stop waiting</button>
      <p class="error" role="alert" *ngIf="error || (amazon.problem | async)">
        {{ error || (amazon.problem | async) }}
      </p>
      <mat-progress-bar *ngIf="working || (amazon.loading | async)" mode="indeterminate"></mat-progress-bar>
    </ng-template>
  `,
  styleUrl: './amazon.component.scss',
})
export class AmazonComponent implements AfterViewInit, OnDestroy {
  @ViewChild('purchases', { read: ElementRef }) purchases?: ElementRef<HTMLElement>;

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

  private purchaseMonth = '';

  private subscription = new Subscription();

  constructor(
    public amazon: AmazonService,
    db: DbService,
    private bridge: AmazonBridgeService,
    private editors: EditorDrawerService,
    private changeDetector: ChangeDetectorRef,
  ) {
    this.extensionId = bridge.extensionId;
    if (this.extensionId) void this.checkConnection();
    this.source.filterPredicate = (row) =>
      (!this.query.trim() || row.search.includes(this.query.trim().toLowerCase())) &&
      (this.linkedStatus === 'all' || (this.linkedStatus === 'linked' ? !!row.linked : !row.linked));
    this.subscription.add(
      db.monthYear.pipe(distinctUntilChanged()).subscribe((value) => {
        const [month, year] = value.split('/');
        this.purchaseMonth = year + '-' + month;
        this.amazon.loadHistory(this.purchaseMonth);
        this.filter();
      }),
    );
    this.subscription.add(
      combineLatest([amazon.payments, amazon.orders, amazon.banks]).subscribe(([payments]) => {
        this.source.data = payments
          .filter((p) => p.date.startsWith(this.purchaseMonth + '-'))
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

  toggleCollector() {
    this.setup = !this.setup;
  }

  scrollToTop() {
    const card = this.purchases?.nativeElement;
    if (!card) return;
    card.scrollTop = 0;
    card.scrollLeft = 0;
  }

  filter() {
    this.scrollToTop();
    this.source.filter = JSON.stringify([this.query, this.linkedStatus]);
    this.source.paginator?.firstPage();
  }

  details(paymentId: string) {
    return this.editors.openPurchase(paymentId);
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
