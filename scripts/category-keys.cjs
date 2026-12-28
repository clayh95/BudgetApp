// Default: read-only. See scripts/category-keys.md for review and apply steps.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const projectId = 'budgetapp-fcb30';
const months = Array.from(
  { length: 48 },
  (_, i) => String((i % 12) + 1).padStart(2, '0') + (2023 + Math.floor(i / 12)),
);
const normalize = (name) => name.trim().toLowerCase();
const folder = path.resolve(__dirname, '../backups/category-keys');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

function plan(records, { mappings = [], separate = {} } = {}) {
  const aliases = new Map();
  const known = new Set(records.map((r) => normalize(r.name)));
  for (const group of mappings) {
    assert(Array.isArray(group) && group.length >= 2, 'Expected an array of aliases');
    for (const name of group) {
      const key = normalize(name);
      assert(known.has(key) && !aliases.has(key) && key !== 'income', 'Unknown, duplicate or reserved alias: ' + name);
      aliases.set(key, normalize(group[0]));
    }
  }
  const groups = new Map(),
    conflicts = [],
    seen = new Set();
  for (const record of records) {
    const { month, id, name, categoryKey } = record;
    assert(months.includes(month) && id && !id.includes('/'), 'Invalid category path');
    const ref = month + '/' + id;
    assert(!seen.has(ref), 'Duplicate record ' + ref);
    seen.add(ref);
    const key = normalize(name);
    if (!key || (categoryKey !== null && (typeof categoryKey !== 'string' || !categoryKey.trim())))
      conflicts.push('Invalid category ' + ref);
    const label = separate[ref] ? 'separate:' + separate[ref] : 'name:' + (aliases.get(key) ?? key);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(record);
  }
  for (const ref of Object.keys(separate)) assert(seen.has(ref), 'Unknown category ' + ref);
  const updates = [],
    summary = [],
    occupied = new Map();
  for (const items of groups.values()) {
    const names = [...new Set(items.map((r) => r.name))];
    const existing = new Set(items.map((r) => r.categoryKey).filter(Boolean));
    if (existing.size > 1) conflicts.push('Multiple existing keys for ' + names.join(', '));
    const key = existing.size === 1 ? [...existing][0] : randomUUID();
    const indexes = items.map((r) => months.indexOf(r.month)).sort((a, b) => a - b);
    const gaps = indexes.some((v, i) => i > 0 && v > indexes[i - 1] + 1);
    summary.push({ names, first: months[indexes[0]], last: months[indexes.at(-1)], count: items.length, gaps, key });
    for (const item of items) {
      const slot = item.month + '/' + key;
      if (occupied.has(slot))
        conflicts.push('Same month collision: ' + item.month + ' ' + occupied.get(slot) + ' / ' + item.name);
      occupied.set(slot, item.name);
      if (item.categoryKey === null) updates.push({ month: item.month, id: item.id, categoryKey: key });
    }
  }
  summary.sort((a, b) => a.names[0].localeCompare(b.names[0]));
  return { summary, conflicts, updates };
}

async function snapshot(db) {
  const records = [];
  async function load(month) {
    const query = db.collection('monthsPK/' + month + '/categories').select('name', 'categoryKey');
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await query.get();
        break;
      } catch (e) {
        if (attempt === 2 || !/timeout|timed out|ECONNRESET|UNAVAILABLE/i.test(e.message)) throw e;
      }
    }
    const items = [];
    for (const doc of result.docs) {
      const { name, categoryKey = null } = doc.data();
      assert(typeof name === 'string', 'Invalid category name at ' + doc.ref.path);
      items.push({
        month,
        id: doc.id,
        name,
        categoryKey,
        version: { seconds: doc.updateTime.seconds, nanoseconds: doc.updateTime.nanoseconds },
      });
    }
    return items;
  }
  for (let i = 0; i < months.length; i += 4) {
    const group = await Promise.all(months.slice(i, i + 4).map(load));
    records.push(...group.flat());
    console.log(i + 4, 'months read');
  }
  return records;
}

function checkPlan(review, live) {
  assert.equal(review.projectId, projectId);
  assert.deepEqual(live, review.records, 'Categories changed since preview. Generate a fresh preview.');
  const checked = plan(live, review.rules);
  assert.deepEqual(checked.conflicts, []);
  assert.deepEqual(
    checked.summary.map(({ key, ...group }) => group),
    review.summary.map(({ key, ...group }) => group),
  );
  const ids = new Map();
  checked.summary.forEach((group, i) => {
    const key = review.summary[i].key;
    assert(typeof key === 'string' && key.length > 0);
    if (live.some((r) => r.categoryKey === group.key)) assert.equal(group.key, key);
    else assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    if (ids.has(group.key)) assert.equal(ids.get(group.key), key);
    ids.set(group.key, key);
  });
  assert.equal(new Set(ids.values()).size, ids.size);
  assert.deepEqual(
    checked.updates.map((u) => ({ ...u, categoryKey: ids.get(u.categoryKey) })),
    review.updates,
  );
}

async function main() {
  const [mode = 'preview', file, rulesFile, ...extra] = process.argv.slice(2);
  assert(['preview', 'regroup', 'apply'].includes(mode) && !extra.length, 'Expected preview, regroup or apply');
  assert(!process.env.FIRESTORE_EMULATOR_HOST, 'Use the offline tests for fixtures');
  const review = mode === 'preview' ? null : read(file);
  if (review) assert.equal(review.projectId, projectId);
  const run = path.join(folder, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  let db;
  if (mode !== 'regroup') {
    const admin = require('firebase-admin');
    const credential = admin.credential.applicationDefault();
    await credential.getAccessToken();
    admin.initializeApp({ credential, projectId });
    db = admin.firestore();
    db.settings({ preferRest: true });
  }
  const records = db ? await snapshot(db) : review.records;
  if (mode !== 'apply') {
    const rules = mode === 'regroup' ? read(rulesFile) : { mappings: [], separate: {} };
    const result = plan(records, rules);
    save(run + '.json', { projectId, records, rules, ...result });
    console.table(
      result.summary.map(({ names, first, last, count, gaps }) => ({
        names: names.join(' / '),
        first,
        last,
        count,
        gaps,
      })),
    );
    console.log(records.length, 'categories,', result.updates.length, 'proposed updates. No writes.', run + '.json');
    if (result.conflicts.length) {
      console.error(result.conflicts);
      process.exitCode = 2;
    }
    return;
  }
  assert.equal(rulesFile, '--confirm-budgetapp-fcb30', 'Apply requires explicit confirmation');
  checkPlan(review, records);
  const { Timestamp } = require('firebase-admin/firestore');
  const versions = new Map(records.map((r) => [r.month + '/' + r.id, r.version]));
  save(run + '-before.json', review);
  const log = run + '-committed.jsonl';
  console.log('Recovery log:', log);
  for (let i = 0; i < review.updates.length; i += 400) {
    const changes = review.updates.slice(i, i + 400);
    const batch = db.batch();
    for (const { month, id, categoryKey } of changes) {
      const version = versions.get(month + '/' + id);
      batch.update(
        db.doc('monthsPK/' + month + '/categories/' + id),
        { categoryKey },
        { lastUpdateTime: new Timestamp(version.seconds, version.nanoseconds) },
      );
    }
    await batch.commit();
    fs.appendFileSync(log, JSON.stringify(changes) + '\n', { mode: 0o600 });
  }
  const after = await snapshot(db);
  const expected = new Map(review.updates.map((r) => [r.month + '/' + r.id, r.categoryKey]));
  const withoutVersion = ({ version, ...r }) => r;
  assert.deepEqual(
    after.map(withoutVersion),
    records
      .map(withoutVersion)
      .map((r) => ({ ...r, categoryKey: expected.get(r.month + '/' + r.id) ?? r.categoryKey })),
  );
  console.log('Verified', review.updates.length, 'category keys.');
}
module.exports = { months, plan, checkPlan, snapshot };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
