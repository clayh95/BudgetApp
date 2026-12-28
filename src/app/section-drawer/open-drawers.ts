import { InjectionToken, signal } from '@angular/core';

// Summary and the global editor can each host a drawer.
export const OPEN_DRAWERS = new InjectionToken('Open section drawer count', { factory: () => signal(0) });
