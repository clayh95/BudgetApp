import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideMomentDateAdapter } from '@angular/material-moment-adapter';
import { Router } from '@angular/router';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal.component';
import { BankGroup } from './amazon.models';
import { BehaviorSubject, of } from 'rxjs';
import { DbService } from '../core/db.service';
import { MonthYearPickerComponent } from '../month-year-picker/month-year-picker.component';
import { EditorDrawerComponent } from '../section-drawer/editor-drawer.component';
import { AmazonLinkDialogComponent } from './amazon-link-dialog.component';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';
import { AmazonBridgeService } from './amazon-bridge.service';
import { AmazonPurchaseDetailsComponent } from './amazon-purchase-details.component';
import { AmazonComponent } from './amazon.component';
import { AmazonService } from './amazon.service';

describe('Amazon purchase navigation', () => {
  const payment = {
    id: '10',
    type: 'charge',
    amountMinorUnits: 500,
    date: '2025-12-30',
    orders: [],
    linkedTransactionPaths: ['monthsPK/122025/transactions/abc'],
  };
  const group: BankGroup = {
    key: 'abc',
    amountMinorUnits: -500,
    records: [
      {
        path: payment.linkedTransactionPaths[0],
        month: '122025',
        transaction: {
          id: 'abc',
          amount: -5,
          category: 'Shopping',
          description: 'Amazon Marketplace',
          date: '2025-12-30',
        },
      },
    ],
  };
  let banks: BehaviorSubject<(typeof group)[]>;

  beforeEach(() => {
    banks = new BehaviorSubject<(typeof group)[]>([]);
    TestBed.configureTestingModule({
      providers: [
        provideNoopAnimations(),
        provideMomentDateAdapter(),
        EditorDrawerService,
        { provide: AmazonBridgeService, useValue: {} },
        {
          provide: AmazonService,
          useValue: {
            banks,
            orders: new BehaviorSubject([]),
            payments: new BehaviorSubject(Array.from({ length: 26 }, (_, i) => ({ ...payment, id: String(i) }))),
            payment: () => payment,
            paymentTitle: () => 'Purchase',
            paymentSearch: () => '',
            loadHistory: vi.fn(),
            closeHistory: vi.fn(),
            loadLinked: vi.fn().mockResolvedValue(undefined),
            linkedGroups: (id: string) => (id === payment.id ? banks.value : []),
          },
        },
      ],
    });
  });

  it('expands saved charges and credits below the items only when available', async () => {
    const amazon = TestBed.inject(AmazonService);
    const reference = { orderId: '111-0000000-0000001', orderUrl: 'https://www.amazon.com/' };
    amazon.payment = vi.fn().mockReturnValue({ ...payment, orders: [reference], linkedTransactionPaths: [] });
    amazon.order = vi.fn().mockReturnValue({
      ...reference,
      orderDate: payment.date,
      items: [{ title: 'Notebook', unitPriceMinorUnits: 500 }],
      summary: { total: 500, shipping: 0, tax: 50 },
      otherTotals: [{ label: 'Discount', amountMinorUnits: -50 }],
    });
    const fixture = TestBed.createComponent(AmazonPurchaseDetailsComponent);
    fixture.componentRef.setInput('paymentId', payment.id);
    fixture.detectChanges();
    const root = fixture.nativeElement;
    const details = root.querySelector('.items + details');
    expect(details.open).toBe(false);
    details.querySelector('summary').click();
    expect(details.open).toBe(true);
    expect(details.textContent).toContain('$0.00');
    expect(details.textContent).toContain('Estimated tax');
    expect(details.textContent).toContain('Discount');
    expect(details.textContent).toContain('-$0.50');
  });

  async function setupNavigation(answer: boolean) {
    const db = TestBed.inject(DbService);
    db.requestMonthChange = vi.fn().mockResolvedValue(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(AmazonPurchaseDetailsComponent);
    fixture.componentRef.setInput('paymentId', payment.id);
    const confirm = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of(answer),
    } as MatDialogRef<ConfirmModalComponent>);
    const editors = TestBed.inject(EditorDrawerService);
    await editors.openPurchase(payment.id);
    const dialog = fixture.componentInstance;
    return { db, navigate, confirm, editors, open: () => dialog.openBank(group) };
  }

  it('keeps linking modal and replaces the transaction editor when its purchase is clicked', async () => {
    const fixture = TestBed.createComponent(EditorDrawerComponent);
    const editors = fixture.componentInstance.editors;
    await editors.openTransactions([
      { ...group.records[0].transaction, date: '12/30/2025', amazonPaymentIds: [payment.id] },
    ]);
    fixture.detectChanges(false);
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement;
    const links = fixture.debugElement.query(By.css('app-transaction-amazon-links'));
    const modal = vi.spyOn(links.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of(false),
    } as MatDialogRef<AmazonLinkDialogComponent>);
    root.querySelector('.transaction-links .dialog-heading button').click();
    await fixture.whenStable();
    expect(modal).toHaveBeenCalledWith(
      AmazonLinkDialogComponent,
      expect.objectContaining({
        data: { mode: 'payment', groupId: 'abc' },
      }),
    );
    expect(editors.transactions).not.toBeNull();
    const body = root.querySelector('.drawer-body');
    body.scrollTop = 300;
    root.querySelector('.transaction-links .linked-record button').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(body.scrollTop).toBe(0);
    expect(modal).toHaveBeenCalledTimes(1);
    expect(editors.transactions).toBeNull();
    expect(editors.purchaseId()).toBe(payment.id);
    expect(root.querySelector('app-add-transaction')).toBeNull();
    const heading = root.querySelector('mat-drawer h2');
    expect(heading.textContent).toContain('Dec 30, 2025');
    expect(heading.textContent).not.toContain('Amazon purchase details');
    expect(heading.querySelector('app-money').textContent).toBe('-$5.00');
    expect(root.querySelector('app-amazon-purchase-details')).toBeTruthy();
  });

  it('opens the drawer in place for the selected month', async () => {
    const { db, navigate, confirm, editors, open } = await setupNavigation(false);
    db.getMonthPKValue = () => '122025';
    await open();
    expect(confirm).not.toHaveBeenCalled();
    expect(db.requestMonthChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(editors.purchaseId()).toBeNull();
    expect(editors.transactions).toEqual([group.records[0].transaction]);
  });

  it('leaves the purchase open when switching months is declined', async () => {
    const { db, navigate, confirm, editors, open } = await setupNavigation(false);
    await open();
    expect(confirm).toHaveBeenCalledWith(
      ConfirmModalComponent,
      expect.objectContaining({
        data: expect.objectContaining({ message: expect.stringContaining('12/2025') }),
      }),
    );
    expect(db.requestMonthChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(editors.purchaseId()).toBe(payment.id);
    expect(editors.opened).toBe(true);
  });

  it('opens the transaction on the Transactions page after confirmation', async () => {
    const { db, navigate, editors, open } = await setupNavigation(true);
    await open();
    expect(db.requestMonthChange).toHaveBeenCalledWith('12/2025');
    expect(navigate).toHaveBeenCalledWith(['/transactions']);
    expect(editors.transactions).toEqual([group.records[0].transaction]);
  });

  it('updates the purchase drawer when linked records arrive', async () => {
    const fixture = TestBed.createComponent(AmazonPurchaseDetailsComponent);
    fixture.componentRef.setInput('paymentId', payment.id);
    fixture.autoDetectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading linked transaction');
    banks.next([group]);
    await fixture.whenStable();
    const root = fixture.nativeElement;
    expect(root.querySelector('.linked-record').textContent).toContain('Amazon Marketplace');
    expect(root.querySelector('button.unlink[mat-stroked-button] mat-icon').textContent).toBe('link_off');
    expect(root.querySelector('.budget-link h3')).toBeNull();
    expect(root.textContent).not.toContain('Link transaction');
  });

  it('shows just the link action for an unlinked purchase and keeps the item list compact', () => {
    const service = TestBed.inject(AmazonService);
    service.payment = () => ({
      ...payment,
      linkedTransactionPaths: [],
      orders: [{ orderId: 'order-1234', orderUrl: 'https://www.amazon.com/' }],
    } as any);
    service.order = () => ({
      orderDate: '2025-12-29',
      summary: { total: 500 },
      items: [
        { title: 'First item', quantity: null, unitPriceMinorUnits: 300 },
        { title: 'Second item', quantity: 2, unitPriceMinorUnits: 100, refundStatus: 'refunded' },
      ],
    } as any);
    const fixture = TestBed.createComponent(AmazonPurchaseDetailsComponent);
    fixture.componentRef.setInput('paymentId', payment.id);
    fixture.detectChanges();
    const root = fixture.nativeElement;
    expect(root.querySelector('.budget-link button').textContent).toContain('Link transaction');
    expect(root.querySelector('.budget-link p, .budget-link h3, .unlink, details')).toBeNull();
    expect(root.querySelectorAll('.item')).toHaveLength(2);
    expect(root.querySelector('.items + .order .payment-method')).toBeTruthy();
    expect(root.querySelector('.warning')).toBeNull();
    expect(root.textContent).not.toContain('Quantity');
    expect(root.textContent).toContain('Refunded');
  });

  it('keeps the current page and row element until the user changes filters', async () => {
    TestBed.inject(DbService).monthYear.next('12/2025');
    const fixture = TestBed.createComponent(AmazonComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    expect(page.paginator.pageSize).toBe(10);
    expect(page.paginator.pageSizeOptions).toEqual([10, 25, 50]);
    page.paginator.nextPage();
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('tr[mat-row]');
    expect(row.textContent).toContain('Linked');
    banks.next([group]);
    fixture.detectChanges();
    expect(page.paginator.pageIndex).toBe(1);
    expect(fixture.nativeElement.querySelector('tr[mat-row]')).toBe(row);
    expect(row.textContent).toContain('Amazon Marketplace');
    page.linkedStatus = 'linked';
    page.filter();
    expect(page.paginator.pageIndex).toBe(0);
  });

  it('updates the header across a year boundary when another component changes months', () => {
    const fixture = TestBed.createComponent(MonthYearPickerComponent);
    fixture.detectChanges();
    TestBed.inject(DbService).monthYear.next('12/2025');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input').value).toBe('12/2025');
  });
});
