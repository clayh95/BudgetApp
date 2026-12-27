import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Timestamp } from 'firebase/firestore';
import { BehaviorSubject } from 'rxjs';
import { ImportHistoryService, toRow } from './import-history.service';
import { ImportHistoryComponent } from './import-history.component';

it('paginates retained runs, resets on search and updates the open drawer until navigation', async () => {
  const date = Timestamp.fromMillis(100000);
  const row = toRow('a', {
    startedAt: date,
    finishedAt: null,
    expiresAt: date,
    status: 'Running',
    postedReceived: 1,
    postedAdded: 1,
    postedSkipped: 0,
    pendingReceived: 0,
    pendingAdded: 0,
    pendingRemoved: 0,
    balances: 'Updated',
    amazon: 'Not run',
    linked: 0,
    months: ['012027'],
    issues: [],
    transactions: [
      {
        description: 'Book Shop',
        category: 'Gifts',
        date: '01/01/2027',
        month: '012027',
        amount: '-9.99',
        status: 'Posted',
      },
    ],
  });
  const history = new BehaviorSubject({ rows: [row], message: '' });
  TestBed.configureTestingModule({
    imports: [ImportHistoryComponent],
    providers: [provideNoopAnimations(), { provide: ImportHistoryService, useValue: { history } }],
  });
  const fixture = TestBed.createComponent(ImportHistoryComponent);
  const page = fixture.componentInstance;
  fixture.detectChanges();
  const otherRuns = Array.from({ length: 10 }, (_, i) => ({
    ...row,
    id: String(i),
    startedAt: row.startedAt + i + 1,
    search: 'other',
  }));
  history.next({ rows: [...otherRuns, row], message: '' });
  fixture.detectChanges();
  await fixture.whenStable();
  expect(fixture.nativeElement.querySelectorAll('tbody tr[mat-row]')).toHaveLength(10);
  page.paginator.nextPage();
  fixture.detectChanges();
  expect(page.paginator.pageIndex).toBe(1);
  const input = fixture.nativeElement.querySelector('footer input');
  input.value = 'SHOP';
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
  expect(page.paginator.pageIndex).toBe(0);
  expect(page.rows()).toHaveLength(1);
  page.status.set('Warning');
  expect(page.rows()).toHaveLength(0);
  page.status.set('');
  fixture.nativeElement.querySelector('tbody button').click();
  fixture.detectChanges();
  expect(fixture.nativeElement.querySelector('[drawer-body]').textContent).toContain('Book Shop');
  history.next({ rows: [{ ...row, status: 'Warning', amazon: 'Failed', issues: ['Matching failed'] }], message: '' });
  fixture.detectChanges();
  expect(fixture.nativeElement.querySelector('[drawer-body]').textContent).toContain('Matching failed');
  fixture.destroy();
  expect(history.observed).toBe(false);
});
