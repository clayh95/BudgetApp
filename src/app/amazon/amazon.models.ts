import { ITransaction } from '../core/transaction';

export interface AmazonItem {
  title: string;
  quantity: number | null;
  unitPriceMinorUnits: number | null;
  productUrl: string | null;
  refundStatus: 'refunded' | null;
}
export interface AmazonOrder {
  orderId: string;
  orderUrl: string;
  orderDate: string;
  currency: 'USD';
  items: AmazonItem[];
  summary: Record<string, number>;
  otherTotals: { label: string; amountMinorUnits: number }[];
  itemAllocation: 'full-order-unconfirmed';
}
export interface AmazonPayment {
  id: string;
  marketplace: 'amazon.com';
  currency: 'USD';
  dateSource: 'wallet';
  date: string;
  type: 'charge' | 'refund';
  status: 'completed';
  amountMinorUnits: number;
  orders: { orderId: string; orderUrl: string }[];
  instrumentKind: 'card' | 'gift-card' | 'unknown';
  instrumentName: string | null;
  lastFour: string | null;
  merchant: string | null;
  sourcePaymentId: null;
  observationFingerprint: string;
  occurrence: number;
  automaticBankMatchEligible: boolean;
  linkedGroupId?: string | null;
  linkedTransactionPaths?: string[];
}
export interface AmazonImport {
  schemaVersion: 1;
  payments: AmazonPayment[];
  orders: AmazonOrder[];
  complete: boolean;
}
export interface BankRecord {
  path: string;
  month: string;
  transaction: ITransaction;
}
export interface BankGroup {
  key: string;
  records: BankRecord[];
  amountMinorUnits: number;
}
export const amazonFields = [
  'amazonPaymentIds',
  'amazonMatchMethod',
  'amazonAutoMatchDisabled',
  'amazonSearchText',
] as const;
export const amazonOrderUrl = (id: string) => `https://www.amazon.com/your-orders/order-details?orderID=${id}`;
export const signedAmazonAmount = (payment: AmazonPayment) =>
  ((payment.type === 'charge' ? -1 : 1) * payment.amountMinorUnits) / 100;
export const paymentIds = (transaction: ITransaction): string[] => transaction.amazonPaymentIds || [];
