import firestore from 'firebase/compat/app';

export { ITransactionStatus } from './transaction';
export type { ITransaction } from './transaction';

export interface IUser {
  uid: string;
  email: string;
  displayName: string;
}

export interface ICategory {
  id: string;
  /** Shared by monthly copies. Older categories may only have a name. */
  categoryKey?: string;
  name: string;
  keywords: Array<string>;
  budgeted: number;
  spent: number;
  notes: string;
  emoji?: string;
}

export interface IDocumentAction {
  id?: string;
  collectionPath: string;
  action: documentActionType;
  undoAction: documentActionType;
  previousData?: firestore.firestore.DocumentData;
  newData?: firestore.firestore.DocumentData;
}

export enum documentActionType {
  add,
  remove,
  set,
  update,
}

export enum editorActionType {
  initial,
  undo,
  redo,
}

export enum collectionType {
  transactions = 'transactions',
  categories = 'categories',
  users = 'users',
  monthsPK = 'monthsPK',
  additionalData = 'additionalData',
}

export enum saveState {
  done,
  saving,
  error,
}

export class ConfirmModalConfig {
  amount?: number;

  title: string;

  message: string;

  buttons: Array<number>;

  matIconName: string;
}

export enum ConfirmModalButtons {
  ok,
  yes,
  no,
  cancel,
}
