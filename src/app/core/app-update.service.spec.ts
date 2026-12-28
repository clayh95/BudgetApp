import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { SwUpdate, VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { OPEN_DRAWERS } from '../section-drawer/open-drawers';
import { AppUpdateService } from './app-update.service';
import { saveState } from './dataTypes';
import { DbService } from './db.service';

describe('AppUpdateService', () => {
  const latestVersion = { hash: 'new', appData: { version: '9.9.9' } };
  const ready: VersionEvent = { type: 'VERSION_READY', currentVersion: { hash: 'old' }, latestVersion };

  function setup(isEnabled = true) {
    const versionUpdates = new Subject<VersionEvent>();
    const unrecoverable = new Subject<void>();
    const checkForUpdate = vi.fn().mockResolvedValue(false);
    const action = new Subject<void>();
    const dismiss = vi.fn();
    const open = vi.fn(() => ({ onAction: () => action, dismiss }));
    TestBed.configureTestingModule({
      providers: [
        { provide: SwUpdate, useValue: { isEnabled, versionUpdates, unrecoverable, checkForUpdate } },
        { provide: MatSnackBar, useValue: { open } },
      ],
    });
    const service = TestBed.inject(AppUpdateService);
    const reload = vi.spyOn(service as any, 'reload').mockImplementation(() => {});
    return { service, versionUpdates, unrecoverable, checkForUpdate, open, dismiss, action, reload };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stays idle when the development build disables the worker', async () => {
    const { service, checkForUpdate } = setup(false);
    window.dispatchEvent(new Event('online'));
    await service.check(true);
    expect(service.enabled).toBe(false);
    expect(service.checking()).toBe(false);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it('loads a ready update on an untouched launch', () => {
    const { checkForUpdate, versionUpdates, reload } = setup();
    expect(checkForUpdate).toHaveBeenCalledOnce();
    versionUpdates.next(ready);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits for the user after interaction, including when an editor opens after the prompt', () => {
    const { versionUpdates, open, dismiss, reload, action } = setup();
    document.dispatchEvent(new Event('pointerdown'));
    versionUpdates.next(ready);
    TestBed.tick();
    expect(open).toHaveBeenCalledWith('Version v9.9.9 is ready.', 'Reload');
    const drawers = TestBed.inject(OPEN_DRAWERS);
    drawers.set(1);
    TestBed.tick();
    expect(dismiss).toHaveBeenCalledOnce();
    action.next();
    expect(reload).not.toHaveBeenCalled();
    drawers.set(0);
    TestBed.tick();
    action.next();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('defers the prompt through editing and saving', () => {
    const { versionUpdates, open, reload } = setup();
    const drawers = TestBed.inject(OPEN_DRAWERS);
    const saves = TestBed.inject(DbService).saveState;
    drawers.set(1);
    versionUpdates.next(ready);
    TestBed.tick();
    saves.next(saveState.saving);
    drawers.set(0);
    TestBed.tick();
    expect(open).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    saves.next(saveState.done);
    TestBed.tick();
    expect(open).toHaveBeenCalledOnce();
  });

  it('rechecks on resume, reconnect and every 15 visible minutes without duplicate checks', async () => {
    vi.useFakeTimers();
    const { checkForUpdate, versionUpdates, reload } = setup();
    await vi.advanceTimersByTimeAsync(31_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(10);
    window.dispatchEvent(new Event('pageshow'));
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(checkForUpdate).toHaveBeenCalledTimes(4);
    versionUpdates.next(ready);
    expect(reload).not.toHaveBeenCalled();
  });

  it('only timestamps verified checks and lets a manual check retry a failed request', async () => {
    const { service, checkForUpdate, versionUpdates, open } = setup();
    await new Promise(resolve => setTimeout(resolve, 0));
    await service.check(true);
    expect(service.lastChecked()).toBeNull();
    expect(open).toHaveBeenCalledWith(expect.stringContaining('Couldn’t'), 'Dismiss', expect.anything());
    checkForUpdate.mockImplementationOnce(async () => {
      versionUpdates.next({ type: 'NO_NEW_VERSION_DETECTED', version: { hash: 'current' } });
      return false;
    });
    await service.check(true);
    expect(service.lastChecked()).toBeInstanceOf(Date);
    expect(open).toHaveBeenCalledWith('You’re up to date.', 'Dismiss', expect.anything());
  });

  it('recognizes a release installed by another tab while suspended', () => {
    const { versionUpdates, open, reload } = setup();
    versionUpdates.next({ type: 'NO_NEW_VERSION_DETECTED', version: latestVersion });
    TestBed.tick();
    expect(open).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('offers recovery without forcing a reload', () => {
    const { unrecoverable, open, reload } = setup();
    unrecoverable.next();
    TestBed.tick();
    expect(open).toHaveBeenCalledWith('Reload to restore the app.', 'Reload');
    expect(reload).not.toHaveBeenCalled();
  });
});
