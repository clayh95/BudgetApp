import { amazonSearchText, automaticMatches, bankLinkFields, paymentWindow } from '../../src/app/amazon/amazon-matching';
import { AmazonOrder, AmazonPayment, BankRecord } from '../../src/app/amazon/amazon.models';
import { ITransaction } from '../../src/app/core/transaction';

export async function matchPostedAmazon(db: FirebaseFirestore.Firestore, months: string[]) {
  if (!months.length) return 0;
  const windows = months.map(paymentWindow);
  const start = windows.map(w => w.start).sort()[0];
  const end = windows.map(w => w.end).sort().pop();

  // Consider both affected months together so a payment with two candidates stays unlinked.
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(db.collection('amazonPayments').where('date', '>=', start).where('date', '<=', end));
    if (snapshot.empty) return 0;
    const payments = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as AmazonPayment));
    const banks: BankRecord[] = [];
    for (const month of months) {
      const records = await tx.get(db.collection(`monthsPK/${month}/transactions`));
      records.forEach(doc => banks.push({
        month,
        path: doc.ref.path,
        transaction: { ...doc.data(), id: doc.id } as ITransaction,
      }));
    }

    const matches = automaticMatches(payments, banks);
    const orderIds = new Set<string>();
    matches.forEach(({ payment }) => payment.orders.forEach(order => orderIds.add(order.orderId)));
    const orders: AmazonOrder[] = [];
    if (orderIds.size) {
      const docs = await tx.getAll(...Array.from(orderIds, id => db.collection('amazonOrders').doc(id)));
      docs.forEach(doc => {
        if (doc.exists) orders.push(doc.data() as AmazonOrder);
      });
    }

    for (const { payment, group } of matches) {
      const fields = bankLinkFields([payment.id], 'automatic', amazonSearchText(payment, orders));
      const paths = group.records.map(record => record.path);
      paths.forEach(path => tx.update(db.doc(path), fields));
      tx.update(db.collection('amazonPayments').doc(payment.id), {
        linkedGroupId: group.key,
        linkedTransactionPaths: paths,
      });
    }
    return matches.length;
  });
}
