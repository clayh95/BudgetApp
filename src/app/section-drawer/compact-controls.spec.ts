import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, of } from 'rxjs';
import { AmazonService } from '../amazon/amazon.service';
import { DbService } from '../core/db.service';
import { EditorDrawerComponent } from './editor-drawer.component';

describe('Drawer amount controls', () => {
  for (const kind of ['category', 'transaction']) {
    it('changes the sign of a ' + kind + ' draft without changing the original', async () => {
      TestBed.configureTestingModule({
        imports: [EditorDrawerComponent],
        providers: [
          provideNoopAnimations(),
          {
            provide: AmazonService,
            useValue: { loadHistory: () => {}, payments: new BehaviorSubject([]), orders: of([]), banks: new BehaviorSubject([]) },
          },
          {
            provide: DbService,
            useValue: {
              dashboardPreferences: new BehaviorSubject({}),
              categories: of([]),
              getMonthPKValue: () => '112026',
            },
          },
        ],
      });
      const fixture = TestBed.createComponent(EditorDrawerComponent);
      const host = fixture.componentInstance;
      const category = { id: 'c', name: 'Clothing', budgeted: 24.5, notes: '', keywords: [] };
      const transaction = {
        id: 'a',
        date: '11/04/2026',
        amount: -15.32,
        description: 'Shop',
        notes: 'Shirt',
        category: '',
      };
      if (kind === 'category') await host.editors.openCategory(category as any);
      else await host.editors.openTransactions([transaction] as any);
      fixture.detectChanges(false);
      await fixture.whenStable();
      fixture.detectChanges();
      const controls = fixture.nativeElement.querySelectorAll('app-amount-sign button');
      const clicked = controls[kind === 'category' ? 0 : 1];
      clicked.click();
      fixture.detectChanges();
      expect(clicked.getAttribute('aria-pressed')).toBe('true');
      if (kind === 'category') {
        expect(host.categoryEditor.data.budgeted).toBe(-24.5);
        expect(category.budgeted).toBe(24.5);
      } else {
        expect(host.transactionEditor.data[0].amount).toBe(15.32);
        expect(transaction.amount).toBe(-15.32);
      }
    });
  }
});
