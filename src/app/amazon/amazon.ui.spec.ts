import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { BehaviorSubject } from 'rxjs';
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
