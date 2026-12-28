import { TestBed } from '@angular/core/testing';
import { DbService } from '../core/db.service';
import { ICategory, ITransaction } from '../core/dataTypes';
import { ReportsComponent } from './reports.component';
import { monthSpend, reportMonths, reportRows } from './trends-model';

vi.mock('chart.js', () => ({
  default: class {
    destroy() {}
  },
}));

const cat = (name: string) => ({ id: name, name }) as ICategory;
const tx = (category: string, amount: number, status = 'Posted') =>
  ({ date: '2025-12-12', category, amount, status }) as ITransaction;

describe('Trends', () => {
  it('limits reads to valid ranges, oldest first across January', () => {
    expect(reportMonths('2026-01', 3).map((m) => m.key)).toEqual(['112025', '122025', '012026']);
    expect(reportMonths('2026-13', 3)).toEqual([]);
    expect(reportMonths('2026-01', 120)).toEqual([]);
  });
  it('matches by normalized name across months, keeps renames separate and excludes missing months from averages', () => {
    const data = [
      monthSpend(
        [cat('Food'), cat('Income')],
        [
          tx('Food', -10.15),
          tx('Food', 2),
          tx('Food', -40, 'Pending'),
          tx('Income', 500),
          tx('', -3),
          tx('missing', -1),
        ],
      ),
      monthSpend([], []),
      monthSpend([cat(' FOOD '), cat('Groceries')], [tx(' FOOD ', -4.55), tx('Groceries', -2)]),
    ];
    const range = reportMonths('2020-02', 3);
    const result = reportRows(range, data, new Set());
    expect(result.total.amounts).toEqual([1115, null, 655]);
    expect(result.unmatched).toBe(1);
    expect(result.total.average).toBe(885);
    range[2].complete = false;
    const food = reportRows(range, data, new Set(['name:food']));
    expect(food.selection.amounts).toEqual([815, null, 455]);
    expect(food.selection.average).toBe(815);
  });
  it('joins renamed copies under the latest label and keeps separately created names distinct', () => {
    const months = reportMonths('2025-01', 3);
    const data = [
      monthSpend([{ ...cat('Groceries'), categoryKey: 'a' }], [tx('Groceries', -10)]),
      monthSpend([{ ...cat('Food'), categoryKey: 'a' }], [tx('Food', -15)]),
      monthSpend([{ ...cat('Groceries'), categoryKey: 'b' }], [tx('Groceries', -5)]),
    ];
    const result = reportRows(months, data, new Set(['id:a']));
    expect(result.picked[0].name).toBe('Food');
    expect(result.selection.amounts).toEqual([1000, 1500, 0]);
    expect(result.rows.find((r) => r.key === 'id:b').amounts).toEqual([0, 0, 500]);
  });
  it('shows income with its original sign and subtracts selected expenses only in net totals', () => {
    const range = reportMonths('2025-01', 3);
    const data = [
      null,
      null,
      monthSpend(
        [cat('INCOME'), cat('Rent'), cat('Gas')],
        [tx('INCOME', 500), tx('INCOME', -10), tx('Rent', -125), tx('Gas', -20)],
      ),
    ];
    expect(reportRows(range, data, new Set()).total.total).toBe(14500);
    expect(reportRows(range, data, new Set()).income.total).toBe(49000);
    const mixed = reportRows(range, data, new Set(['name:rent']));
    expect(mixed.net.total).toBe(36500);
    expect(mixed.picked.map((r) => r.total)).toEqual([12500]);
  });
  it('filters names locally without disturbing selection, and navigates across January', async () => {
    const db = TestBed.inject(DbService);
    db.readReportMonth = vi.fn().mockResolvedValue({ categories: [], transactions: [] });
    db.categories.next([cat('Income'), cat('Gas')]);
    db.transactions.next([tx('Income', 500), tx('Gas', -20)]);
    const fixture = TestBed.createComponent(ReportsComponent);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement;
    expect(root.querySelector('mat-select')).toBeTruthy();
    expect(root.querySelector('th.mat-column-category.mat-mdc-table-sticky')).toBeTruthy();
    page.toggle('name:gas');
    const input = root.querySelector('input[type=search]');
    input.value = ' GaS ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelectorAll('tbody tr').length).toBe(1);
    expect(root.querySelector('tbody').textContent).toContain('Gas');
    expect(page.lines()[0].label).toBe('Gas');
    expect(db.readReportMonth).toHaveBeenCalledTimes(11);
    root.querySelector('[aria-label="Previous month"]').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.end()).toBe('2025-12');
    expect(db.readReportMonth).toHaveBeenLastCalledWith('012025');
    expect(db.getMonthPKValue()).toBe('012026');
  });
  it('reuses selected January, updates the chart locally, and caches overlapping ranges', async () => {
    const db = TestBed.inject(DbService);
    db.readReportMonth = vi.fn().mockResolvedValue({ categories: [], transactions: [] });
    db.categories.next([cat('Food'), cat('Gas')]);
    db.transactions.next([tx('Food', -9), tx('Gas', -2)]);
    const fixture = TestBed.createComponent(ReportsComponent);
    const page = fixture.componentInstance;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    expect(db.readReportMonth).toHaveBeenCalledTimes(11);
    expect(db.readReportMonth).not.toHaveBeenCalledWith('012026');
    expect(page.lines()[0].data.at(-1)).toBe(11);
    fixture.nativeElement.querySelector('tbody .include').click();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('tbody tr:nth-child(2)').click();
    fixture.detectChanges();
    expect(page.lines().length).toBe(3);
    fixture.nativeElement.querySelector('.modes mat-button-toggle:last-child button').click();
    expect(page.lines().length).toBe(2);
    db.transactions.next([tx('Gas', -5)]);
    expect(page.lines()[0].data.at(-1)).toBe(5);
    page.clearSelection();
    page.count.set(3);
    await settle();
    expect(db.readReportMonth).toHaveBeenCalledTimes(11);
    page.end.set('2026-02');
    await settle();
    expect(db.readReportMonth).toHaveBeenCalledTimes(12);
    expect(db.readReportMonth).toHaveBeenLastCalledWith('022026');
    expect(db.addDocument).not.toHaveBeenCalled();
  });
  it('supports exclusive selection, additive selection, net and removable legend entries', async () => {
    const db = TestBed.inject(DbService);
    db.readReportMonth = vi.fn().mockResolvedValue({ categories: [], transactions: [] });
    db.categories.next([cat('Income'), cat('Gas'), cat('Food')]);
    db.transactions.next([tx('Income', 500), tx('Gas', -20), tx('Food', -25)]);
    const fixture = TestBed.createComponent(ReportsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement;
    const click = (selector: string) => {
      root.querySelector(selector).click();
      fixture.detectChanges();
    };
    const labels = () => fixture.componentInstance.lines().map((line) => line.label);
    expect(labels()).toEqual(['Total spending']);
    expect(root.querySelector('table').textContent).not.toMatch(/Income|Total spending/);
    click('.overlays mat-button-toggle:nth-child(2) button');
    expect(labels()).toEqual(['Total spending', 'Income']);
    click('[aria-label="Include Gas"]');
    click('[aria-label="Include Food"]');
    expect(labels()).toEqual(['Food', 'Gas', 'Total spending', 'Income']);
    click('.modes mat-button-toggle:last-child button');
    expect(labels()).toEqual(['Selected spending', 'Total spending', 'Income']);
    expect(root.querySelectorAll('.legend-item').length).toBe(2);
    click('.overlays mat-button-toggle:first-child button');
    expect(labels()).toEqual(['Selected spending', 'Income']);
    click('[aria-label="Show only Food"]');
    expect(labels()).toEqual(['Food', 'Income']);
    click('.overlays mat-button-toggle:last-child button');
    expect(fixture.componentInstance.lines().at(-1).data.at(-1)).toBe(475);
    click('[aria-label="Remove Food"]');
    expect(labels()).toEqual(['Income', 'Net income']);
    click('.overlays mat-button-toggle:last-child button');
    click('.overlays mat-button-toggle:nth-child(2) button');
    expect(labels()).toEqual([]);
    expect(root.querySelector('.chart').textContent).toContain('select a category');
    click('[aria-label="Include Gas"]');
    expect(labels()).toEqual(['Gas']);
    expect(db.readReportMonth).toHaveBeenCalledTimes(11);
  });
  it('retries only failed months', async () => {
    const db = TestBed.inject(DbService);
    db.readReportMonth = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ categories: [], transactions: [] });
    const fixture = TestBed.createComponent(ReportsComponent);
    const page = fixture.componentInstance;
    page.count.set(3);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.failed()).toBe(true);
    page.retry();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.failed()).toBe(false);
    expect(db.readReportMonth).toHaveBeenCalledTimes(3);
  });
});
