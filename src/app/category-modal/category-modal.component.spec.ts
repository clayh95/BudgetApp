import { ComponentFixture, TestBed, waitForAsync } from '@angular/core/testing';
import { MatDialog, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { BehaviorSubject } from 'rxjs';
import { CategoryModalComponent } from './category-modal.component';
import { DbService } from '../core/db.service';

describe('CategoryModalComponent', () => {
  let component: CategoryModalComponent;
  let fixture: ComponentFixture<CategoryModalComponent>;

  beforeEach(waitForAsync(() => {
    const dbStub = {
      categories: new BehaviorSubject([{ categoryKey: 'used', name: 'Home' }]),
      getMonthPKValue: () => '012026',
      readCategoryHistory: vi.fn().mockResolvedValue({
        items: [
          { categoryKey: 'a', name: 'Fuel', month: 'Dec 2025' },
          { categoryKey: 'a', name: 'Gas', month: 'Nov 2025' },
          { categoryKey: 'used', name: 'Housing', month: 'Nov 2025' },
          { categoryKey: 'income', name: 'Income', month: 'Nov 2025' },
        ],
        next: '012025',
      }),
      addDocument: vi.fn(),
      updateDocument: vi.fn(),
      deleteDocument: vi.fn(),
      getQuerySnapshot: vi.fn(),
      dashboardPreferences: new BehaviorSubject({ watchedCategoryKeys: [], watchedVendorKeys: [] }),
      saveDashboardPreferences: vi.fn().mockResolvedValue(undefined),
    };

    TestBed.configureTestingModule({
      imports: [CategoryModalComponent],
      providers: [
        { provide: DbService, useValue: dbStub },
        { provide: MatDialogRef, useValue: { close: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            id: 'cat-1',
            name: 'Groceries',
            keywords: ['food'],
            budgeted: 10.0,
            notes: '',
            emoji: '',
          },
        },
      ],
    }).compileComponents();
  }));

  beforeEach(() => {
    fixture = TestBed.createComponent(CategoryModalComponent);
    component = fixture.componentInstance;
    component.initialData = TestBed.inject(MAT_DIALOG_DATA);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('never requests history when opening or saving a normal new category', async () => {
    const db = TestBed.inject(DbService);
    component.initialData = { ...component.data, id: undefined };
    fixture.detectChanges();
    await component.add();
    expect(db.readCategoryHistory).not.toHaveBeenCalled();
    expect(vi.mocked(db.addDocument).mock.calls[0][0]).not.toHaveProperty('categoryKey');
  });

  it('only loads on click and saves a chosen historical key under a new name', async () => {
    const db = TestBed.inject(DbService);
    component.initialData = { ...component.data, id: undefined, name: '' };
    fixture.detectChanges();
    expect(db.readCategoryHistory).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('.history button').click();
    await fixture.whenStable();
    expect(db.readCategoryHistory).toHaveBeenCalledWith('012026');
    expect(component.history.map((c) => c.name)).toEqual(['Fuel']);
    component.chooseHistory('a');
    expect(component.data.name).toBe('Fuel');
    component.data.name = 'Car fuel';
    await component.add();
    expect(db.addDocument).toHaveBeenCalledWith(
      expect.objectContaining({ categoryKey: 'a', name: 'Car fuel' }),
      'categories',
      '012026',
    );
    expect(db.readCategoryHistory).toHaveBeenCalledTimes(1);
  });

  it('commits budgeted values with proper signed display', () => {
    component.budgetedDisplay = '99.50';
    component.budgetedNegative = false;
    component.commitBudgeted();

    expect(component.data.budgeted).toBe(99.5);
    expect(component.budgetedDisplay).toBe('99.50');

    component.onBudgetedSignChange('neg');
    expect(component.budgetedNegative).toBe(true);
    expect(component.budgetedDisplay).toBe('-99.50');
    expect(component.data.budgeted).toBe(-99.5);

    component.onBudgetedSignChange('pos');
    expect(component.budgetedNegative).toBe(false);
    expect(component.budgetedDisplay).toBe('99.50');
    expect(component.data.budgeted).toBe(99.5);
  });

  it('keeps state and alerts when budgeted value is invalid', () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const startingBudgeted = component.data.budgeted;

    component.budgetedDisplay = 'bad-value';
    component.commitBudgeted();

    expect(alertSpy).toHaveBeenCalledWith('Please enter a valid budgeted amount.');
    expect(component.data.budgeted).toBe(startingBudgeted);
    expect(component.budgetedDisplay).toBe('bad-value');
  });

  it('isolates draft keywords and removes only the requested keyword', () => {
    component.data.keywords = ['first', 'second', 'third'];
    component.removeKeyword('second');
    expect(component.data.keywords).toEqual(['first', 'third']);
    component.data.keywords.push('draft-only');
    expect(TestBed.inject(MAT_DIALOG_DATA).keywords).toEqual(['food']);
  });

  it('retains a failed save and does not close the editor', async () => {
    const db = TestBed.inject(DbService);
    vi.mocked(db.updateDocument).mockResolvedValue(false);
    const saved = vi.spyOn(component.saved, 'emit');
    await component.update();
    expect(component.error).toContain('could not be saved');
    expect(saved).not.toHaveBeenCalled();
  });
});
