const { test } = require('node:test');
const assert = require('node:assert/strict');
const { months, plan, snapshot, checkPlan } = require('./category-keys.cjs');
function record(month, name, id = 'a', categoryKey = null) {
  return { month, name, id, categoryKey };
}
test('reads only 48 monthly category collections with two fields', async () => {
  const calls = [];
  const records = await snapshot({
    collection(path) {
      calls.push(path);
      return {
        select(...fields) {
          assert.deepEqual(fields, ['name', 'categoryKey']);
          return {
            get: async () => ({
              docs: [
                { id: 'a', ref: { path }, data: () => ({ name: 'ABC' }), updateTime: { seconds: 1, nanoseconds: 2 } },
              ],
            }),
          };
        },
      };
    },
  });
  assert.equal(calls.length, 48);
  assert.equal(calls[0], 'monthsPK/012023/categories');
  assert.equal(calls.at(-1), 'monthsPK/122026/categories');
  assert.deepEqual(
    records.map((r) => r.month),
    months,
  );
  assert.deepEqual(months.slice(11, 13), ['122023', '012024']);
  assert.throws(() => plan([record('122022', 'Old')]));
  assert.throws(() => plan([record('012027', 'Future')]));
});
test('groups normalized names and aliases, supports explicit separation and idempotence', () => {
  const records = [
    record('012023', 'Gas'),
    record('022023', ' GAS '),
    record('052023', 'Fuel'),
    record('062023', 'Gas'),
  ];
  const rules = { mappings: [['Gas', 'Fuel']], separate: { '062023/a': 'new' } };
  const preview = plan(records, rules);
  assert.equal(preview.summary.length, 2);
  assert.ok(preview.summary.some((g) => g.gaps));
  const keys = preview.updates.map((u) => u.categoryKey);
  assert.deepEqual(keys.slice(0, 3), [keys[0], keys[0], keys[0]]);
  assert.notEqual(keys[3], keys[0]);
  assert.equal(
    plan(
      records.map((r, i) => ({ ...r, categoryKey: keys[i] })),
      rules,
    ).updates.length,
    0,
  );
  const review = { records, rules, projectId: 'budgetapp-fcb30', ...preview };
  checkPlan(review, records);
  assert.throws(() => checkPlan(review, records.slice(1)));
  preview.updates[0].id = 'bad';
  assert.throws(() => checkPlan(review, records));
});
test('blocks collisions, unreviewed aliases and conflicting keys', () => {
  assert.ok(plan([record('012023', 'Gas'), record('012023', 'gas', 'b')]).conflicts.length);
  assert.ok(plan([record('012023', 'Gas', 'a', '1'), record('022023', 'Gas', 'b', '2')]).conflicts.length);
  assert.throws(() => plan([record('012023', 'Gas')], { mappings: [['Gas', 'Unknown']] }));
  const preview = plan([record('012023', 'Gas', 'a', 'existing'), record('022023', 'Gas')]);
  assert.deepEqual(preview.updates, [{ month: '022023', id: 'a', categoryKey: 'existing' }]);
});
