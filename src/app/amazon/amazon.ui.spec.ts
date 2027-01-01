import { provideZonelessChangeDetection } from '@angular/core';
import { TransactionAmazonLinksComponent } from './transaction-amazon-links.component';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { BehaviorSubject } from 'rxjs';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';
import { DbService } from '../core/db.service';
import { AmazonPurchaseDetailsComponent } from './amazon-purchase-details.component';
import { AmazonComponent } from './amazon.component';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
import { AmazonBridgeService } from './amazon-bridge.service';
import { AmazonService } from './amazon.service';
import { AmazonPayment, BankRecord } from './amazon.models';
const payment: AmazonPayment = {
  id: 'p',
  marketplace: 'amazon.com',
  currency: 'USD',
  dateSource: 'wallet',
  date: '2026-12-03',
  type: 'charge',
  status: 'completed',
  amountMinorUnits: 1200,
  orders: [{ orderId: '111-0000000-0000001', orderUrl: 'https://www.amazon.com/' }],
  instrumentKind: 'card',
  instrumentName: 'Visa',
  lastFour: '0001',
  merchant: 'Amazon',
  sourcePaymentId: null,
  observationFingerprint: 'x',
  occurrence: 0,
  automaticBankMatchEligible: true,
};
const bank: BankRecord = {
  path: 'monthsPK/122026/transactions/b',
  month: '122026',
  transaction: {
    id: 'b',
    date: '12/04/2026',
    amount: -12,
    description: 'Amazon bank charge',
    category: 'Household',
    notes: '',
    status: 'Posted',
  },
};
afterEach(() => vi.restoreAllMocks());
let amazon: AmazonService;
let dialog: { open: ReturnType<typeof vi.fn> };
beforeEach(() => {
  amazon = Object.create(AmazonService.prototype);
  Object.assign(amazon, {
    payments: new BehaviorSubject([payment]),
    orders: new BehaviorSubject([{ orderId: payment.orders[0].orderId, items: [{ title: 'Ceramic butter dish' }] }]),
    banks: new BehaviorSubject([bank]),
    loading: new BehaviorSubject(false),
    problem: new BehaviorSubject(''),
    linkMonths: () => ['122026', '112026'],
    loadHistory: vi.fn(),
    closeHistory: vi.fn(),
    link: vi.fn().mockResolvedValue(undefined),
  });
  dialog = { open: vi.fn() };
  TestBed.overrideProvider(MatDialog, { useValue: dialog });
  TestBed.configureTestingModule({
    providers: [
      provideNoopAnimations(),
      { provide: AmazonService, useValue: amazon },
      { provide: AmazonBridgeService, useValue: { extensionId: '' } },
      { provide: MatDialog, useValue: dialog },
    ],
  });
});
it('renders a linked charge and its items as they arrive after opening a transaction', async () => {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  const orders = amazon.orders.value;
  amazon.payments.next([]);
  amazon.orders.next([]);
  amazon.loading.next(true);
  const linked = { ...bank, transaction: { ...bank.transaction, amazonPaymentIds: [payment.id] } };
  amazon.banks.next([linked]);
  const fixture = TestBed.createComponent(TransactionAmazonLinksComponent);
  fixture.componentRef.setInput('records', [linked.transaction]);
  await fixture.whenStable();
  const root = fixture.nativeElement;
  expect(root.textContent).toContain('Loading Amazon charges…');
  expect(root.textContent).not.toContain('No Amazon charge linked.');

  amazon.payments.next([payment]);
  await fixture.whenStable();
  expect(root.textContent).toContain('Order …0001');
  amazon.orders.next(orders);
  amazon.loading.next(false);
  await fixture.whenStable();
  expect(root.textContent).toContain('Ceramic butter dish');

  amazon.banks.next([bank]);
  await fixture.whenStable();
  expect(root.textContent).toContain('No Amazon charge linked.');
});

it('updates an already open purchase when order items arrive after the payment', async () => {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  const [order] = amazon.orders.value;
  amazon.orders.next([]);
  amazon.loading.next(true);
  const fixture = TestBed.createComponent(AmazonPurchaseDetailsComponent);
  fixture.componentRef.setInput('paymentId', payment.id);
  await fixture.whenStable();
  expect(fixture.nativeElement.textContent).toContain('Loading order details…');

  amazon.orders.next([{ ...order, summary: { total: 1200 } }]);
  await fixture.whenStable();
  expect(fixture.nativeElement.textContent).toContain('Ceramic butter dish');
  expect(fixture.nativeElement.textContent).not.toContain('Loading order details…');
});

it('Amazon table searches item context and filters by linked status', async () => {
  TestBed.inject(DbService).monthYear.next('12/2026');
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges(false);
  await fixture.whenStable();
  fixture.detectChanges(false);
  expect(fixture.nativeElement.textContent).toContain('Ceramic butter dish');
  fixture.componentInstance.query = 'does not exist';
  fixture.componentInstance.filter();
  fixture.detectChanges(false);
  expect(fixture.nativeElement.textContent).not.toContain('Ceramic butter dish');
  fixture.componentInstance.query = 'butter';
  fixture.componentInstance.filter();
  fixture.detectChanges(false);
  expect(fixture.nativeElement.textContent).toContain('Ceramic butter dish');
  fixture.componentInstance.linkedStatus = 'linked';
  fixture.componentInstance.filter();
  fixture.detectChanges(false);
  expect(fixture.componentInstance.source.filteredData).toHaveLength(0);
  amazon.banks.next([{ ...bank, transaction: { ...bank.transaction, amazonPaymentIds: ['p'] } }]);
  fixture.detectChanges(false);
  expect(fixture.componentInstance.source.filteredData).toHaveLength(1);
  fixture.nativeElement.querySelector('.purchase-title').click();
  await fixture.whenStable();
  expect(TestBed.inject(EditorDrawerService).purchaseId()).toBe('p');
  expect(dialog.open).not.toHaveBeenCalled();
});
it('transaction-side picker searches full order IDs and links only on confirmation', async () => {
  TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { mode: 'payment', groupId: 'b' } });
  const close = vi.fn();
  TestBed.overrideProvider(MatDialogRef, { useValue: { close } });
  const fixture = TestBed.createComponent(AmazonLinkDialogComponent);
  fixture.detectChanges(false);
  const component = fixture.componentInstance;
  component.query = '111-0000000-0000001';
  fixture.detectChanges(false);
  expect(component.rows).toHaveLength(1);
  fixture.nativeElement.querySelector('.result').click();
  fixture.detectChanges(false);
  expect(amazon.link).not.toHaveBeenCalled();
  await component.link();
  expect(amazon.link).toHaveBeenCalledWith('b', 'p');
  expect(close).toHaveBeenCalledWith(true);
});
it('shows the bank charge above one search bar and inclusive Material date pickers', async () => {
  TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { mode: 'payment', groupId: 'b' } });
  const fixture = TestBed.createComponent(AmazonLinkDialogComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  const root = fixture.nativeElement;
  const component = fixture.componentInstance;
  expect(root.querySelector('h2').textContent).toContain('Amazon bank charge');
  expect(root.querySelector('h2 small').textContent).toContain('Dec 4, 2026');
  expect(root.querySelector('h2 app-money').textContent).toBe('$12.00');
  expect(root.querySelector('.context, mat-select, input[type=number], input[type=date]')).toBeNull();
  expect(root.querySelectorAll('.mat-form-field-appearance-outline')).toHaveLength(3);
  expect(root.querySelectorAll('mat-datepicker-toggle')).toHaveLength(2);
  expect(component.startDate.format('YYYY-MM-DD')).toBe('2026-11-01');
  expect(component.endDate.format('YYYY-MM-DD')).toBe('2026-12-31');
  component.query = '12.00';
  component.startDate = component.endDate.clone().date(4);
  expect(component.rows).toHaveLength(0);
  component.startDate = component.endDate.clone().date(3);
  component.endDate = component.startDate.clone();
  expect(component.rows).toHaveLength(1);
});

it('filters bank transactions by inclusive calendar dates and shows purchase details', async () => {
  TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { mode: 'bank', paymentId: 'p' } });
  const fixture = TestBed.createComponent(AmazonLinkDialogComponent);
  fixture.detectChanges(false);
  const component = fixture.componentInstance;
  await fixture.whenStable();
  fixture.detectChanges();
  component.query = 'household';
  expect(component.rows).toHaveLength(1);
  const root = fixture.nativeElement;
  expect(root.querySelector('h2').textContent).toContain('Ceramic butter dish');
  expect(root.querySelector('h2 small').textContent).toContain('Dec 3, 2026');
  expect(root.querySelector('h2 app-money').textContent).toBe('$12.00');
  expect(root.querySelector('.context, input[type=number], input[type=date]')).toBeNull();
  expect(root.querySelectorAll('.mat-form-field-appearance-outline')).toHaveLength(4);
  expect(root.querySelectorAll('mat-datepicker-toggle')).toHaveLength(2);
  expect(root.querySelector('.bank-filters > mat-form-field mat-select').textContent).toContain('Unlinked');
  expect(component.startDate.format('YYYY-MM-DD')).toBe('2026-11-01');
  expect(component.endDate.format('YYYY-MM-DD')).toBe('2026-12-31');
  component.startDate = component.endDate.clone().date(5);
  expect(component.rows).toHaveLength(0);
  component.startDate = component.endDate.clone().date(4);
  component.endDate = component.startDate.clone();
  expect(component.rows).toHaveLength(1);
  component.selected = 'b';
  await component.link();
  expect(amazon.link).toHaveBeenCalledWith('b', 'p');
});

it.each([
  ['012025', '122024', '2024-12-01', '2025-01-31'],
  ['022024', '012024', '2024-01-01', '2024-02-29'],
])('uses the selected budget month %s for both date pickers', async (selected, previous, start, end) => {
  amazon.linkMonths = () => [selected, previous];
  TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { mode: 'bank', paymentId: 'p' } });
  const fixture = TestBed.createComponent(AmazonLinkDialogComponent);
  fixture.detectChanges();
  expect(fixture.componentInstance.startDate.format('YYYY-MM-DD')).toBe(start);
  expect(fixture.componentInstance.endDate.format('YYYY-MM-DD')).toBe(end);
  fixture.nativeElement.querySelector('mat-datepicker-toggle button').click();
  await fixture.whenStable();
  expect(document.querySelector('mat-calendar')).toBeTruthy();
});

it('follows the budget month across a year boundary without a separate date picker or load more', async () => {
  const month = TestBed.inject(DbService).monthYear;
  month.next('01/2027');
  const rows = ['2026-12-31', '2027-01-01', '2027-01-31', '2027-02-01'].map((date) => ({ ...payment, date, id: date }));
  amazon.payments.next(rows);
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges();
  const page = fixture.componentInstance;
  expect(fixture.nativeElement.querySelector('mat-datepicker')).toBeNull();
  expect(fixture.nativeElement.textContent).not.toContain('Load more');
  expect(amazon.loadHistory).toHaveBeenLastCalledWith('2027-01');
  expect(page.source.data.map((r) => r.date)).toEqual(['2027-01-01', '2027-01-31']);
  page.query = 'butter';
  page.filter();
  month.next('12/2026');
  amazon.payments.next(rows);
  expect(page.query).toBe('butter');
  expect(amazon.loadHistory).toHaveBeenLastCalledWith('2026-12');
  expect(page.source.filteredData.map((r) => r.date)).toEqual(['2026-12-31']);
  fixture.destroy();
  month.next('02/2027');
  expect(amazon.loadHistory).toHaveBeenCalledTimes(2);
});

it('shows an active collector control while open and a connected plug after a successful probe', async () => {
  const bridge = TestBed.inject(AmazonBridgeService);
  bridge.extensionId = 'a'.repeat(32);
  bridge.connect = vi.fn().mockResolvedValue(undefined);
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges();
  const card = fixture.nativeElement.querySelector('mat-card.purchases-card');
  expect(card.querySelector('table')).toBeTruthy();
  expect(card.querySelector('mat-paginator, .filters, .history-range')).toBeNull();
  card.scrollTop = 400;
  const toggle = fixture.nativeElement.querySelector('footer .collector-toggle');
  expect(toggle.textContent).toContain('power_off');
  toggle.click();
  await fixture.whenStable();
  fixture.detectChanges();
  expect(card.scrollTop).toBe(400);
  expect(card.querySelector('.setup')).toBeNull();
  expect(fixture.nativeElement.querySelector('mat-drawer[aria-label="Chrome collector"] .setup')).toBeTruthy();
  expect(toggle.classList.contains('active')).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.querySelector('mat-icon').textContent.trim()).toBe('power');
  expect(fixture.nativeElement.querySelector('.setup').textContent).toContain('Connected');
});

it('keeps history, sync and import inside the collector drawer after connecting', async () => {
  const bridge = TestBed.inject(AmazonBridgeService);
  bridge.connect = vi.fn().mockResolvedValue(undefined);
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement;
  expect(root.querySelector('.actions')).toBeNull();
  root.querySelector('.collector-toggle').click();
  fixture.detectChanges();
  await fixture.componentInstance.connect();
  fixture.detectChanges();
  const actions = root.querySelector('#collector-settings .actions');
  expect(actions.textContent).toContain('History');
  expect(actions.textContent).toContain('Sync Amazon');
  expect(actions.textContent).toContain('Import collection');
  root.querySelector('#collector-settings button[aria-label="Close panel"]').click();
  fixture.detectChanges();
  expect(root.querySelector('.collector-toggle').getAttribute('aria-expanded')).toBe('false');
  expect(root.querySelector('.actions')).toBeNull();
});
