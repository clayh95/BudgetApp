import { DestroyRef, effect, inject, Injectable, NgZone, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { SwUpdate } from '@angular/service-worker';
import { firstValueFrom, from, fromEvent, interval, merge, take, timeout } from 'rxjs';
import packageJson from '../../../package.json';
import { OPEN_DRAWERS } from '../section-drawer/open-drawers';
import { saveState } from './dataTypes';
import { DbService } from './db.service';

@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly worker = inject(SwUpdate, { optional: true });

  private readonly snack = inject(MatSnackBar);

  private readonly drawers = inject(OPEN_DRAWERS);

  private readonly save = toSignal(inject(DbService).saveState);

  readonly pending = signal<string | null>(null);

  private readonly started = Date.now();

  private fresh = true;

  private lastAttempt = 0;

  private successes = 0;

  readonly enabled = !!this.worker?.isEnabled;

  readonly checking = signal(false);

  readonly lastChecked = signal<Date | null>(null);

  constructor() {
    if (!this.enabled) return;
    const destroy = inject(DestroyRef);
    const zone = inject(NgZone);
    const visibility = fromEvent(document, 'visibilitychange');

    // A resumed session or any user input ends the automatic reload window.
    merge(
      fromEvent(document, 'pointerdown', { capture: true }),
      fromEvent(document, 'keydown', { capture: true }),
      fromEvent(document, 'input', { capture: true }),
      visibility,
    )
      .pipe(take(1), takeUntilDestroyed())
      .subscribe(() => (this.fresh = false));

    this.worker.versionUpdates.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event.type !== 'VERSION_READY' && event.type !== 'NO_NEW_VERSION_DETECTED') return;
      this.successes++;
      this.lastChecked.set(new Date());
      const ready = event.type === 'VERSION_READY';
      const data = (ready ? event.latestVersion : event.version).appData as { version?: string };
      const version = data?.version;
      // A suspended client can miss VERSION_READY while another tab installs a release.
      if (!ready && (!version || version === packageJson.version)) return;
      if (ready && this.fresh && Date.now() - this.started < 8000 && !document.hidden && this.safeToReload()) {
        this.reload();
        return;
      }
      this.pending.set(version ? `Version v${version} is ready.` : 'An update is ready.');
    });
    this.worker.unrecoverable.pipe(takeUntilDestroyed()).subscribe(() => {
      this.fresh = false;
      this.pending.set('Reload to restore the app.');
    });

    effect((onCleanup) => {
      const message = this.pending();
      if (!message || !this.safeToReload()) return;
      const ref = this.snack.open(message, 'Reload');
      const action = ref.onAction().subscribe(() => {
        if (this.safeToReload()) this.reload();
      });
      onCleanup(() => {
        action.unsubscribe();
        ref.dismiss();
      });
    });

    zone.runOutsideAngular(() => {
      merge(visibility, fromEvent(window, 'pageshow'), interval(15 * 60_000))
        .pipe(takeUntilDestroyed(destroy))
        .subscribe(() => {
          if (!document.hidden && Date.now() - this.lastAttempt >= 30_000) zone.run(() => this.check());
        });
      fromEvent(window, 'online')
        .pipe(takeUntilDestroyed(destroy))
        .subscribe(() => zone.run(() => this.check()));
    });
    if (!document.hidden) void this.check();
  }

  private safeToReload() {
    return !this.drawers() && this.save() === saveState.done;
  }

  private reload() {
    window.location.reload();
  }

  async check(manual = false) {
    if (!this.enabled || this.checking() || this.pending()) return;
    if (manual) this.fresh = false;
    this.checking.set(true);
    this.lastAttempt = Date.now();
    const before = this.successes;
    try {
      // The worker also resolves false on network failure. Only version events confirm success.
      await firstValueFrom(from(this.worker.checkForUpdate()).pipe(timeout(60_000)));
    } catch {
      // Retry on the next check without interrupting offline use.
    } finally {
      this.checking.set(false);
    }
    if (manual && !this.pending()) {
      this.snack.open(
        this.successes > before ? 'You’re up to date.' : 'Couldn’t check for updates. Try again later.',
        'Dismiss',
        { duration: 5000 },
      );
    }
  }
}
