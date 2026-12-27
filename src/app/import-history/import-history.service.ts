import { inject, Injectable } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { collection, onSnapshot, orderBy, query, Timestamp } from 'firebase/firestore';
import { Observable, of, switchMap, catchError, startWith } from 'rxjs';
import { ImportRun } from '../core/import-run';

export type Row = ImportRun<number> & { id: string; duration: number; search: string };

export function toRow(id: string, run: ImportRun<Timestamp>): Row {
  const startedAt = run.startedAt.toMillis();
  const finishedAt = run.finishedAt?.toMillis() ?? null;
  const search = [
    new Date(startedAt).toLocaleString(),
    run.status,
    run.balances,
    ...run.issues,
    run.amazon === 'Not needed' ? '' : 'Amazon ' + run.amazon,
    ...run.transactions.map((t) => [t.date, t.description, t.amount, t.category, t.status].join(' ')),
  ]
    .join(' ')
    .toLowerCase();
  return {
    ...run,
    id,
    startedAt,
    finishedAt,
    expiresAt: run.expiresAt.toMillis(),
    duration: finishedAt === null ? -1 : finishedAt - startedAt,
    search,
  };
}

@Injectable({ providedIn: 'root' })
export class ImportHistoryService {
  private db = inject(Firestore);

  readonly history = authState(inject(Auth)).pipe(
    switchMap((user) => {
      if (!user) return of({ rows: [], message: 'Sign in to view import history.' });
      const runs = query(collection(this.db, 'autoImportHistory'), orderBy('startedAt', 'desc'));
      return new Observable<{ rows: Row[]; message: string }>((subscriber) =>
        onSnapshot(
          runs,
          (snapshot) => {
            subscriber.next({
              rows: snapshot.docs.map((doc) => toRow(doc.id, doc.data() as ImportRun<Timestamp>)),
              message: '',
            });
          },
          (error) => subscriber.error(error),
        ),
      ).pipe(
        startWith({ rows: [], message: 'Loading imports…' }),
        catchError(() => of({ rows: [], message: 'Could not load imports. Reopen this page to retry.' })),
      );
    }),
  );
}
