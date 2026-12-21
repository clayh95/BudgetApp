export interface ITransaction {
  id: string;
  date: string;
  amount: number;
  description: string;
  category: string;
  notes?: string;
  status?: string;
  changeAction?: string;
  xId?: string;
  xIndex?: number;
  amazonPaymentIds?: string[];
  amazonMatchMethod?: 'automatic' | 'manual' | null;
  amazonAutoMatchDisabled?: boolean;
  amazonSearchText?: string;
}

export enum ITransactionStatus {
  pending = 'Pending',
  posted = 'Posted',
}
