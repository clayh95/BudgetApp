import { ImportHistory } from './import-history';
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import * as CryptoJS from 'crypto-js';
import { ITransactionStatus } from '../../src/app/core/transaction';
import { formatCurrency, getLocaleId } from '@angular/common';
import { matchPostedAmazon } from './amazon-matching';
import moment = require('moment');
import { environment } from './environments/environments.prod';
import * as appEnviroment from '../../src/environments/environment.prod';
import { QueryDocumentSnapshot } from '@google-cloud/firestore';

//CHANGE THIS!
// var serviceAccount = require("credential json");
// admin.initializeApp({
//     credential: admin.credential.cert(serviceAccount),
//     databaseURL: "",              
// });
admin.initializeApp(functions.config().firebase);

const MMYY_FORMAT = {
    parse: {
      dateInput: 'MM/YYYY',
    },
    display: {
      dateInput: 'MM/YYYY',
      monthYearLabel: 'MMM YYYY',
      dateA11yLabel: 'LL',
      monthYearA11yLabel: 'MMMM YYYY',
      noSlash: 'MMYYYY'
    },
  };

export const autoImport = functions.https.onRequest(async (request, response) => {

    //Decrypt credentials
    const fireID = decrypt(request.header("fireID"));
    if (fireID !== appEnviroment.environment.firebase.apiKey) {
        response.send('App not authorized!');
        return;
    }

    const history = new ImportHistory(admin.firestore());
    await history.save();
    try {
        const result = await importTransactions(request.body, history);
        await history.finish();
        response.send(result);
    } catch (error) {
        await history.finish(true);
        throw error;
    }
});

async function importTransactions(body: Record<string, string>, history: ImportHistory) {
    const run = history.run;
    const encPend:string = body["pendingTransactions"];
    const encPost:string = body["postedTransactions"];
    const encBalances:string = body['balances'];

    const pendIn = JSON.parse(decrypt(encPend));
    const postIn = JSON.parse(decrypt(encPost));
    const balancesIn = JSON.parse(decrypt(encBalances));

    run.pendingReceived = Object.keys(pendIn).length;
    run.postedReceived = Object.keys(postIn).length;
    history.stage = 'Preparing transactions';
    //Get Latest date
    let currDate:moment.Moment;
    currDate = moment(run.startedAt);
    const monthPK:string = currDate.format(MMYY_FORMAT.display.noSlash); 
    const previousMonthPK:string = currDate.clone().add(-1, "month").format(MMYY_FORMAT.display.noSlash);
    const transactionCollection = admin.firestore().collection(`monthsPK/${monthPK}/transactions`);
    const categoryCollection = admin.firestore().collection(`monthsPK/${monthPK}/categories`);
    const previousMonthTransactionCollection = admin.firestore().collection(`monthsPK/${previousMonthPK}/transactions`);
    const cats = await categoryCollection.get().then(qs => {return qs.docs}); //Sort of assuming these will be acceptable for both months
    const additionalDataCollection = admin.firestore().collection('additionalData');
    let latestDate:string
    let previousMonthLatestDate:string

    const pendTrans = Object.keys(pendIn).reduce((obj, key, idx) => {
        obj[idx] = ConvertScrapeToTransaction(pendIn[key], ITransactionStatus.pending, cats);
        return obj;
    }, []);

    const postTrans = Object.keys(postIn).reduce((obj, key, idx) => {
        obj[idx] = ConvertScrapeToTransaction(postIn[key], ITransactionStatus.posted, cats);
        return obj;
    }, []);

    latestDate = await getLatestDate(transactionCollection);
    previousMonthLatestDate = await getLatestDate(previousMonthTransactionCollection);

    // This means there are no posted transactions in the current month,
    // so we use the last day of the previous month
    if (latestDate === null) latestDate = currDate.clone().add(-1, "month").endOf('month').format("MM/DD/YYYY");

    let retVal:String = `latestDate: ${latestDate}\n`;
    retVal += `currDate: ${currDate.format('MM/DD/YYYY')}\n`
    retVal += `monthPK: ${monthPK}\n`;
    retVal += `previousMonthLatestDate: ${previousMonthLatestDate}\n`;
    retVal += `previousMonthPK: ${previousMonthPK}\n`;

    const current = postTrans.filter(t => moment(t.date, "MM/DD/YYYY").isAfter(moment(latestDate, "MM/DD/YYYY")));
    const previous = postTrans.filter(t => moment(t.date, "MM/DD/YYYY").isAfter(moment(previousMonthLatestDate, "MM/DD/YYYY"))
        && moment(t.date, "MM/DD/YYYY").isBefore(currDate.clone().startOf('month')));
    run.postedSkipped = postTrans.length - new Set([...current, ...previous]).size;

    history.stage = 'Removing pending transactions';
    // Delete all pending transactions for curr and previous months
    retVal = await deletePendingTransactions(transactionCollection, retVal, history, monthPK);
    retVal = await deletePendingTransactions(previousMonthTransactionCollection, retVal, history, previousMonthPK);

    history.stage = 'Saving transactions and balances';
    const affectedMonths = new Set<string>();
    async function addTransaction(t: ReturnType<typeof ConvertScrapeToTransaction>, month: string, collection: FirebaseFirestore.CollectionReference) {
        try {
            await collection.add(t);
            history.added(month, t);
            retVal += `Add ${t.status}: ${JSON.stringify(t)} to ${month}\n`;
            if (t.status === ITransactionStatus.posted && /amazon|amzn/i.test(t.description)) {
                affectedMonths.add(month);
            }
        } catch (error) {
            history.issue(`Could not add ${t.status} transactions for ${month}.`);
            retVal += error.toString();
        }
    }

    await Promise.all([
        ...pendTrans.map(t => addTransaction(t, monthPK, transactionCollection)),
        ...current.map(t => addTransaction(t, monthPK, transactionCollection)),
        ...previous.map(t => addTransaction(t, previousMonthPK, previousMonthTransactionCollection)),
        additionalDataCollection.doc('balances').set(balancesIn).then(() => {
            run.balances = 'Updated';
        }).catch(error => {
            run.balances = 'Failed';
            history.issue('Could not update balances.');
            retVal += error.toString();
        }),
    ]);

    run.amazon = 'Not needed';
    if (affectedMonths.size) {
        try {
            const linked = await matchPostedAmazon(admin.firestore(), Array.from(affectedMonths));
            run.amazon = 'Completed';
            run.linked = linked;
            retVal += `Amazon payments linked: ${linked}\n`;
        } catch (error) {
            run.amazon = 'Failed';
            history.issue('Amazon matching failed. Retry Sync Amazon.');
            console.error('Amazon matching failed after bank import', error);
            retVal += 'Amazon matching failed. Retry Sync Amazon.\n';
        }
    }

    return retVal;
}


async function deletePendingTransactions(transactionCollection: FirebaseFirestore.CollectionReference, retVal: String, history: ImportHistory, month: string) {
    let ret = retVal;
    const pending = await transactionCollection.where("status", "==", "Pending").get();
    let failure: Error;
    await Promise.all(pending.docs.map(async doc => {
        try {
            await doc.ref.delete();
        } catch (error) {
            failure = error;
            return;
        }
        history.run.pendingRemoved++;
        history.touch(month);
        ret += `Deleted doc ${doc.ref.id}\n`;
    }));
    if (failure) throw failure;
    ret += 'Delete complete\n';
    return ret;
}

async function getLatestDate(transactionCollection: FirebaseFirestore.CollectionReference) {
    let ret:string = null;
    await transactionCollection.where("status", "==", "Posted").get().then(querySnapshot => {
        if (querySnapshot.docs.length > 0) {
            const arr = querySnapshot.docs;
            arr.sort((a, b) => {
                return +moment(b.data().date, "MM/DD/YYYY") - +moment(a.data().date, "MM/DD/YYYY");
            });
            ret = arr[0].data().date;
        }
    });
    return ret;
}

//FUNCTIONS
function decrypt(encString:string) {
    const testBytes = CryptoJS.AES.decrypt(encString, environment.autoImport.key);
    return testBytes.toString(CryptoJS.enc.Utf8);
}

function ConvertScrapeToTransaction(strTrans: Object, status:ITransactionStatus, cats: QueryDocumentSnapshot[]) {
    const desc:string = strTrans[2].replace(/\s\s+/g, ' ');
    const category:string = status === ITransactionStatus.pending ? '' : SetCategoryFromKeywords(desc, cats);
    const t = {
        "date" : moment(strTrans[1], "MM/DD/YYYY").format("MM/DD/YYYY"),
        "amount" : strTrans[4].trim() === "" ? Currency(strTrans[3], "+") : Currency(strTrans[4], "-"),
        "description" : desc,
        "category" : category,
        "notes" : "",
        "status": status
    }
    return t;
}

function SetCategoryFromKeywords(tDesc: string, cats: QueryDocumentSnapshot[]): string {
    const desc = tDesc.toUpperCase();
    let ret = '';
    cats.map(qds => {
        if (qds.data().keywords) {
            qds.data().keywords.map((k: string) => {
                if (desc.indexOf(k.toUpperCase()) >= 0) {
                    ret = qds.data().name;
                    return;
                }
            });
        }
    });
    return ret;
  }

function Currency(val:string, sign:string) {
    const tmp = val.replace(/\$/g,"").replace(/,/g,"");
    let nVal = +tmp;
    if (sign === "-")
        nVal = -nVal;
    return formatCurrency(nVal, getLocaleId('en-US'), '','USD').replace(/,/g,"");
}