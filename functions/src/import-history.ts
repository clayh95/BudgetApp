import { ImportRun } from '../../src/app/core/import-run';

export class ImportHistory {
    private readonly ref: FirebaseFirestore.DocumentReference;
    private bytes = 0;
    stage = 'Reading import data';
    readonly run: ImportRun<Date>;

    constructor(db: FirebaseFirestore.Firestore, now = new Date()) {
        this.ref = db.collection('autoImportHistory').doc();
        this.run = {
            startedAt: now, finishedAt: null, expiresAt: new Date(now.getTime() + 30 * 86400000),
            status: 'Running', postedReceived: 0, postedAdded: 0, postedSkipped: 0,
            pendingReceived: 0, pendingAdded: 0, pendingRemoved: 0,
            balances: 'Not updated', amazon: 'Not run', linked: 0,
            months: [], issues: [], transactions: [],
        };
    }

    issue(message: string) {
        if (!this.run.issues.includes(message)) this.run.issues.push(message);
    }

    touch(month: string) {
        if (!this.run.months.includes(month)) this.run.months.push(month);
    }

    added(month: string, t: Omit<ImportRun<Date>['transactions'][number], 'month'>) {
        this.touch(month);
        if (t.status === 'Posted') this.run.postedAdded++;
        else this.run.pendingAdded++;
        const { date, description, category, amount, status } = t;
        const entry = { date, description, category, amount, status, month };
        // Leave space for metadata under Firestore's document size limit.
        this.bytes += Buffer.byteLength(JSON.stringify(entry)) + 64;
        if (this.bytes <= 800000) this.run.transactions.push(entry);
        else this.issue('Transaction details truncated for a large import. Counts are complete.');
    }

    async save() {
        try {
            await this.ref.set(this.run);
        } catch {
            console.error('Unable to save auto import history', this.ref.id);
        }
    }

    async finish(failed = false) {
        if (failed) this.issue(this.stage + ' failed.');
        this.run.status = failed ? 'Failed' : this.run.issues.length ? 'Warning' : 'Success';
        this.run.finishedAt = new Date();
        await this.save();
    }
}
