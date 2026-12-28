import { BehaviorSubject } from 'rxjs';
import { vi } from 'vitest';

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<any>();
  return { ...actual,
    collection: vi.fn((_db, path) => ({ path })),
    doc: vi.fn((collection, id = 'generated') => ({ path: `${collection.path}/${id}`, id })),
    getDocs: vi.fn(), getDoc: vi.fn(), updateDoc: vi.fn(), setDoc: vi.fn(), deleteDoc: vi.fn(), writeBatch: vi.fn()
  };
});
import { getDoc, getDocs, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
let DbService: typeof import('./db.service').DbService;
beforeAll(async () => { vi.resetModules(); ({ DbService } = await import('./db.service')); });
import { collectionType, saveState } from './dataTypes';

function service() {
  const db = Object.create(DbService.prototype) as import('./db.service').DbService;
  Object.assign(db, { firestore: {}, monthYear: new BehaviorSubject('10/2026'), saveState: new BehaviorSubject(saveState.done), actionStack: [], actionStackIndex: 0 });
  return db;
}

describe('Persistence and existing action history', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());
  it('pages backwards by at most 12 category collections ending at January 2023', async () => {
    const db = service();
    vi.mocked(getDocs).mockResolvedValue({ docs: [] } as any);
    const page = await db.readCategoryHistory('022024');
    expect(page.next).toBe('022023');
    expect(getDocs).toHaveBeenCalledTimes(12);
    const last = await db.readCategoryHistory(page.next);
    expect(last.next).toBe('');
    await db.readCategoryHistory('012023');
    expect(getDocs).toHaveBeenCalledTimes(13);
    const paths = vi.mocked(getDocs).mock.calls.map(([ref]) => (ref as any).path);
    expect(paths[0]).toBe('monthsPK/012024/categories');
    expect(paths[1]).toBe('monthsPK/122023/categories');
    expect(paths[12]).toBe('monthsPK/012023/categories');
    expect(paths.every(path => path.endsWith('/categories'))).toBe(true);
  });

  it('assigns a new key without looking up history and retains it on redo', async () => {
    const db = service();
    await db.addDocument({ name: 'Gas' }, collectionType.categories);
    const key = db.actionStack[0].newData['categoryKey'];
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    expect(getDocs).not.toHaveBeenCalled();
    expect(getDoc).not.toHaveBeenCalled();
    await db.undo();
    await db.redo();
    expect(setDoc).toHaveBeenLastCalledWith(expect.anything(), { name: 'Gas', categoryKey: key });
  });
  it('preserves monthly identities across December and January and aborts duplicate copies', async () => {
    const db = service();
    db.monthYear.next('12/2026');
    const batch = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(writeBatch).mockReturnValue(batch as any);
    const source = { docs: [
      { data: () => ({ name: 'Gas', categoryKey: 'fixed' }) },
      { data: () => ({ name: 'Food' }), ref: { path: 'monthsPK/122026/categories/a' } },
    ] } as any;
    const empty = { docs: [] } as any;
    vi.mocked(getDocs).mockResolvedValueOnce(source).mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(source).mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(source).mockResolvedValueOnce(source);
    await db.copyCategories('012027');
    await db.copyCategories('022027');
    expect(batch.set.mock.calls[0][1].categoryKey).toBe('fixed');
    expect(batch.set.mock.calls[1][1].categoryKey).toBe(batch.set.mock.calls[3][1].categoryKey);
    await expect(db.copyCategories('012027')).rejects.toThrow('Duplicate category');
    expect(batch.commit).toHaveBeenCalledTimes(2);
  });
  it('reports failed writes without adding history or mutating the caller', async () => {
    const db = service(), input = { id: 't', category: 'Groceries' };
    vi.mocked(getDoc).mockResolvedValue({ data: () => ({ category: '' }) } as any);
    vi.mocked(updateDoc).mockRejectedValue(new Error('offline'));
    expect(await db.updateDocument('t', collectionType.transactions, input)).toBe(false);
    expect(updateDoc).toHaveBeenCalled();
    expect(input.id).toBe('t');
    expect(db.actionStack).toHaveLength(0);
    expect(db.saveState.value).toBe(saveState.error);
  });
  it('records a successful category assignment in the original history engine', async () => {
    const db = service();
    vi.mocked(getDoc).mockResolvedValue({ data: () => ({ category: '' }) } as any);
    vi.mocked(updateDoc).mockResolvedValue(undefined);
    expect(await db.updateDocument('t', collectionType.transactions, { category: 'Groceries' })).toBe(true);
    expect(db.actionStack[0].previousData).toEqual({ category: '' });
    expect(db.actionStack[0].newData).toEqual({ category: 'Groceries' });
  });
  it('moves both documents atomically and adds the same two document history steps only on success', async () => {
    const db = service(), batch = { set: vi.fn(), delete: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(writeBatch).mockReturnValue(batch as any);
    vi.mocked(getDoc).mockImplementation(async ref => ({ exists: () => (ref as any).path.includes('/102026/'), data: () => ({ amount: -20 }) } as any));
    const transaction = { id: 't', amount: -20, category: 'Groceries', date: '11/01/2026', description: 'Shop' };
    expect(await db.moveTransaction(transaction, '102026', '112026')).toBe(true);
    expect(batch.set).toHaveBeenCalledWith(expect.objectContaining({ path: 'monthsPK/112026/transactions/t' }), expect.objectContaining({ amount: -20 }));
    expect(batch.delete).toHaveBeenCalledWith(expect.objectContaining({ path: 'monthsPK/102026/transactions/t' }));
    expect(db.actionStack).toHaveLength(2);
    const failed = service(); batch.commit.mockRejectedValue(new Error('offline'));
    expect(await failed.moveTransaction(transaction, '102026', '112026')).toBe(false);
    expect(failed.actionStack).toHaveLength(0);
    expect(failed.saveState.value).toBe(saveState.error);
  });
});
