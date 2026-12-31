import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, of } from 'rxjs';
import { DbService } from '../core/db.service';
import { EditorDrawerComponent } from '../section-drawer/editor-drawer.component';
import { SettingsComponent } from './settings.component';

describe('Vendor settings', () => {
  const zoo = { vendorName: 'Zoo', pattern: 'zoo', logoUrl: 'zoo.png' };
  const cafe = { vendorName: 'Cafe', pattern: 'coffee', logoUrl: 'coffee.png' };

  async function setup() {
    TestBed.configureTestingModule({ providers: [provideNoopAnimations()] });
    const db = TestBed.inject(DbService);
    db.vendorMappings = new BehaviorSubject([zoo, cafe]);
    db.dashboardPreferences.next({ watchedCategoryKeys: ['food'], watchedVendorKeys: ['cafe'] });
    db.saveVendorMappings = vi.fn().mockResolvedValue(undefined);
    const drawer = TestBed.createComponent(EditorDrawerComponent);
    const page = TestBed.createComponent(SettingsComponent);
    page.detectChanges();
    await page.whenStable();
    const open = async (selector: string) => {
      page.nativeElement.querySelector(selector).click();
      await page.whenStable();
      drawer.detectChanges(false);
      await drawer.whenStable();
      drawer.detectChanges();
      return drawer.componentInstance.vendorEditor();
    };
    return { db, drawer, page, open };
  }

  it('opens a filtered row and saves its logo without changing match priority', async () => {
    const { db, drawer, page, open } = await setup();
    page.componentInstance.filter('COFFEE');
    page.detectChanges();
    expect(page.nativeElement.querySelectorAll('tr[mat-row]')).toHaveLength(1);
    await open('tr[mat-row]');
    expect(drawer.nativeElement.querySelector('mat-slide-toggle')).toBeNull();
    expect(drawer.nativeElement.querySelector('img').getAttribute('src')).toBe('coffee.png');
    const input = drawer.nativeElement.querySelectorAll('app-vendor-editor input')[2];
    input.value = 'new.png';
    input.dispatchEvent(new Event('input'));
    await drawer.whenStable();
    drawer.detectChanges();
    drawer.nativeElement.querySelector('[aria-label="Save vendor"]').click();
    await drawer.whenStable();
    expect(db.saveVendorMappings).toHaveBeenCalledWith([zoo, { ...cafe, logoUrl: 'new.png' }]);
    expect(db.saveDashboardPreferences).not.toHaveBeenCalled();
    expect(drawer.componentInstance.editors.opened).toBe(false);
  });

  it('validates and adds a new vendor', async () => {
    const { db, open } = await setup();
    const editor = await open('[aria-label="Add vendor"]');
    editor.rule = { vendorName: ' Store ', pattern: '[', logoUrl: 'shop.png' };
    expect(editor.canSave).toBe(false);
    editor.rule.pattern = 'shop';
    await editor.persist();
    expect(db.saveVendorMappings).toHaveBeenCalledWith([{ ...editor.rule, vendorName: 'Store' }, zoo, cafe]);
    expect(db.saveDashboardPreferences).not.toHaveBeenCalled();
  });

  it('confirms deletion without changing dashboard preferences', async () => {
    const { db, drawer, open } = await setup();
    const editor = await open('.row-edit');
    vi.spyOn(drawer.debugElement.query(By.css('app-vendor-editor')).injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of(true),
    } as MatDialogRef<unknown>);
    await editor.remove();
    expect(db.saveVendorMappings).toHaveBeenCalledWith([zoo]);
    expect(db.saveDashboardPreferences).not.toHaveBeenCalled();
  });
});
