const {test} = require('node:test');
const assert = require('node:assert/strict');
const {ImportHistory} = require('../lib/functions/src/import-history');

function fixture() {
  const snapshots = [];
  const db = {collection(name) {
    assert.equal(name,'autoImportHistory');
    return {doc:()=>({set:async run=>snapshots.push(structuredClone(run))})};
  }};
  const history = new ImportHistory(db,new Date('2026-12-31T23:59:59Z'));
  return {history, snapshots};
}

test('records the initial state, 30-day expiration and successful writes across year end',async()=>{
  const {history,snapshots}=fixture();
  await history.save();
  const t={date:'12/31/2026',description:'Books',amount:'-12.00',category:'Gifts',status:'Posted'};
  history.added('122026',t);
  history.added('012027',{...t,date:'01/01/2027',status:'Pending'});
  await history.finish();
  assert.equal(snapshots[0].status,'Running');
  assert.equal(snapshots[0].expiresAt.toISOString(),'2027-01-30T23:59:59.000Z');
  const run=snapshots[1];
  assert.equal(run.status,'Success');
  assert.deepEqual(run.months,['122026','012027']);
  assert.equal(run.postedAdded,1);
  assert.equal(run.pendingAdded,1);
  assert.equal(run.transactions[0].category,'Gifts');
});

test('oversized details preserve accurate totals with a warning',async()=>{
  const {history,snapshots}=fixture();
  history.added('122026',{description:'X'.repeat(850000),status:'Posted'});
  await history.finish();
  assert.equal(snapshots[0].status,'Warning');
  assert.equal(snapshots[0].postedAdded,1);
  assert.equal(snapshots[0].transactions.length,0);
});

test('fatal errors record the stage and history outages do not throw',async t=>{
  const {history,snapshots}=fixture();
  await history.finish(true);
  assert.equal(snapshots[0].status,'Failed');
  assert.deepEqual(snapshots[0].issues,['Reading import data failed.']);
  t.mock.method(console,'error',()=>{});
  const offline=new ImportHistory({collection:()=>({doc:()=>({set:async()=>{throw Error('offline')}})})});
  await offline.save();
  await offline.finish();
});
