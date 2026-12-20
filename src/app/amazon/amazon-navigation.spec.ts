import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideMomentDateAdapter } from '@angular/material-moment-adapter';
import { Router } from '@angular/router';
import { ConfirmModalComponent } from '../confirm-modal/confirm-modal.component';
import { BankGroup } from './amazon.models';
import { BehaviorSubject, of } from 'rxjs';
import { DbService } from '../core/db.service';
import { MonthYearPickerComponent } from '../month-year-picker/month-year-picker.component';
import { EditorDrawerService } from '../section-drawer/editor-drawer.service';
import { AmazonBridgeService } from './amazon-bridge.service';
import { AmazonPurchaseDialogComponent } from './amazon-purchase-dialog.component';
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
        provideMomentDateAdapter(),
        { provide: MAT_DIALOG_DATA, useValue: { paymentId: payment.id } },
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

  function setupNavigation(answer: boolean) {
    const db = TestBed.inject(DbService);
    db.requestMonthChange = vi.fn().mockResolvedValue(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(AmazonPurchaseDialogComponent);
    const confirm = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of(answer),
    } as MatDialogRef<ConfirmModalComponent>);
    const editors = TestBed.inject(EditorDrawerService);
    const close = TestBed.inject(MatDialogRef).close;
    const dialog = fixture.componentInstance;
    return { db, navigate, confirm, editors, close, open: () => dialog.openBank(group) };
  }

  it('opens the drawer in place for the selected month', async () => {
    const { db, navigate, confirm, editors, close, open } = setupNavigation(false);
    db.getMonthPKValue = () => '122025';
    await open();
    expect(confirm).not.toHaveBeenCalled();
    expect(db.requestMonthChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(editors.transactions).toEqual([group.records[0].transaction]);
  });

  it('leaves the purchase open when switching months is declined', async () => {
    const { db, navigate, confirm, editors, close, open } = setupNavigation(false);
    await open();
    expect(confirm).toHaveBeenCalledWith(
      ConfirmModalComponent,
      expect.objectContaining({
        data: expect.objectContaining({ message: expect.stringContaining('12/2025') }),
      }),
    );
    expect(db.requestMonthChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(editors.opened).toBe(false);
  });

  it('opens the transaction on the Transactions page after confirmation', async () => {
    const { db, navigate, editors, open } = setupNavigation(true);
    await open();
    expect(db.requestMonthChange).toHaveBeenCalledWith('12/2025');
    expect(navigate).toHaveBeenCalledWith(['/transactions']);
    expect(editors.transactions).toEqual([group.records[0].transaction]);
  });

  it('updates the open dialog when linked records arrive', async () => {
    const fixture = TestBed.createComponent(AmazonPurchaseDialogComponent);
    fixture.autoDetectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading linked transaction');
    banks.next([group]);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.linked-record').textContent).toContain('Amazon Marketplace');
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
