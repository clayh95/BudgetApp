export interface ImportRun<T> {
  startedAt: T;
  finishedAt: T | null;
  expiresAt: T;
  status: 'Running' | 'Success' | 'Warning' | 'Failed';
  postedReceived: number;
  postedAdded: number;
  postedSkipped: number;
  pendingReceived: number;
  pendingAdded: number;
  pendingRemoved: number;
  balances: 'Not updated' | 'Updated' | 'Failed';
  amazon: 'Not run' | 'Not needed' | 'Completed' | 'Failed';
  linked: number;
  months: string[];
  issues: string[];
  transactions: {
    date: string;
    description: string;
    category: string;
    amount: string;
    status: string;
    month: string;
  }[];
}
