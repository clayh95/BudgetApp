import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { BehaviorSubject } from 'rxjs';
import { DbService } from '../core/db.service';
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
    recentMonths: () => ['122026', '112026'],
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
it('Amazon table searches item context and filters by linked status', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 19).getTime());
  const fixture = TestBed.createComponent(AmazonComponent);
  (fixture.componentInstance as any).dialog = dialog;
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
  expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: { paymentId: 'p' } }));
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
it('purchase-side picker searches bank transactions and filters amounts', async () => {
  TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { mode: 'bank', paymentId: 'p' } });
  const fixture = TestBed.createComponent(AmazonLinkDialogComponent);
  fixture.detectChanges(false);
  const component = fixture.componentInstance;
  component.query = 'household';
  expect(component.rows).toHaveLength(1);
  component.amount = 14;
  expect(component.rows).toHaveLength(0);
  component.amount = 12;
  component.selected = 'b';
  await component.link();
  expect(amazon.link).toHaveBeenCalledWith('b', 'p');
});

it('defaults to the calendar month, loads earlier purchases and resets the range independently of the budget', async () => {
  const month = TestBed.inject(DbService).monthYear;
  month.next('06/2025');
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2027, 0, 1).getTime());
  const rows = ['2026-12-31', '2027-01-01', '2027-01-31', '2027-02-01'].map((date) => ({ ...payment, date, id: date }));
  amazon.payments.next(rows);
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges();
  const page = fixture.componentInstance;
  const input = fixture.nativeElement.querySelector('.month-filter input');
  expect(input.value).toBe('January 2027');
  expect(amazon.loadHistory).toHaveBeenCalledWith('2027-01', false);
  expect(page.source.data.map((r) => r.date)).toEqual(['2027-01-01', '2027-01-31']);
  page.query = 'butter';
  page.filter();
  fixture.nativeElement.querySelector('.history-range button').click();
  expect(amazon.loadHistory).toHaveBeenLastCalledWith('2026-12', true);
  amazon.payments.next(rows);
  expect(page.source.filteredData).toHaveLength(3);
  expect(page.rangeLabel).toBe('Dec 2026 – Jan 2027');
  fixture.nativeElement.querySelector('mat-datepicker-toggle button').click();
  fixture.detectChanges();
  await fixture.whenStable();
  const months = document.querySelectorAll<HTMLButtonElement>('mat-year-view button.mat-calendar-body-cell');
  expect(months).toHaveLength(12);
  months[1].click();
  fixture.detectChanges();
  await fixture.whenStable();
  expect(input.value).toBe('February 2027');
  expect(month.value).toBe('06/2025');
  expect(page.query).toBe('butter');
  amazon.payments.next(rows);
  expect(amazon.loadHistory).toHaveBeenLastCalledWith('2027-02', false);
  expect(page.source.filteredData.map((r) => r.date)).toEqual(['2027-02-01']);
  expect(document.querySelector('mat-year-view')).toBeNull();
});

it('shows an active collector control while open and a connected plug after a successful probe', async () => {
  const bridge = TestBed.inject(AmazonBridgeService);
  bridge.extensionId = 'a'.repeat(32);
  bridge.connect = vi.fn().mockResolvedValue(undefined);
  const fixture = TestBed.createComponent(AmazonComponent);
  fixture.detectChanges();
  const toggle = fixture.nativeElement.querySelector('.collector-toggle');
  expect(toggle.textContent).toContain('power_off');
  toggle.click();
  await fixture.whenStable();
  fixture.detectChanges();
  expect(toggle.classList.contains('active')).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.querySelector('mat-icon').textContent.trim()).toBe('power');
  expect(fixture.nativeElement.querySelector('.setup').textContent).toContain('Connected');
});

it('keeps history, sync and import inside the collector card after connecting', async () => {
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
  root.querySelector('.collector-toggle').click();
  fixture.detectChanges();
  expect(root.querySelector('.actions')).toBeNull();
});
