const {test} = require('node:test');
const assert = require('node:assert/strict');

// Load the HTTP handler with local stand-ins for cloud services and request decoding.
function stub(name, exports) {
  require.cache[require.resolve(name)] = {loaded:true,exports};
}
stub('firebase-functions/v1',{https:{onRequest:fn=>fn}});
stub('crypto-js',{AES:{decrypt:value=>value},enc:{Utf8:null}});
stub('../lib/src/environments/environment.prod',{environment:{firebase:{apiKey:'test'}}});
stub('../lib/functions/src/environments/environments.prod',{environment:{autoImport:{key:'unused'}}});
const runs=[];
const writes=[];
const db={collection(path){
  if(path==='autoImportHistory')return {doc:()=>({set:async run=>runs.push(structuredClone(run))})};
  if(path==='additionalData')return {doc:()=>({set:async()=>{throw Error('sensitive details')}})};
  if(path.endsWith('/categories'))return {get:async()=>({docs:[]})};
  assert.ok(['monthsPK/122026/transactions','monthsPK/012027/transactions'].includes(path));
  return {
    where:(_field,_op,status)=>({get:async()=>({docs:status==='Pending' ? [{ref:{delete:async()=>{}}}] :
      path.includes('122026')?[{data:()=>({date:'12/30/2026'})}]:[]})}),
    add:async transaction=>writes.push([path,transaction.date,transaction.amount])
  };
}};
stub('firebase-admin',{initializeApp:()=>{},firestore:()=>db});
stub('../lib/functions/src/amazon-matching',{matchPostedAmazon:async (_db,months)=> {
  assert.deepEqual(months,['122026']);
  return 1;
}});
const {autoImport}=require('../lib/functions/src/index');

test('logs a partial bank import across January 1, excluding raw errors and skipped transactions',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2027,0,1,12).getTime()});
  const request={header:()=> 'test',body:{
    balances:'{}',pendingTransactions:'[]',
    postedTransactions:JSON.stringify([
      ['', '12/30/2026','Already present','','10.00'],
      ['', '12/31/2026','Amazon','','15.00'],
      ['', '01/01/2027','Books','$1,234.50','']
    ])
  }};
  let response;
  await autoImport(request,{send:result=>{response=result}});
  assert.match(response,/Amazon payments linked: 1/);
  assert.deepEqual(writes,[['monthsPK/012027/transactions','01/01/2027','1234.50'],['monthsPK/122026/transactions','12/31/2026','-15.00']]);
  assert.equal(runs[0].status,'Running');
  const run=runs[1];
  assert.equal(run.status,'Warning');
  assert.equal(run.pendingRemoved,2);
  assert.equal(run.postedReceived,3);
  assert.equal(run.postedAdded,2);
  assert.equal(run.postedSkipped,1);
  assert.equal(run.linked,1);
  assert.equal(run.balances,'Failed');
  assert.doesNotMatch(JSON.stringify(run),/sensitive details|Already present/);
});
