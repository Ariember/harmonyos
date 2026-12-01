import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationLookup } from '../main/ets/state/ConversationLookup.ts';

test('only the current query publishes answers and each computer can finish independently', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  const answers = [];
  const lookup = new ConversationLookup();
  const run = q => lookup.run(q, ['work', 'home'], (host, query) =>
    new Promise((resolve, reject) => requests.push({ host, query, resolve, reject })),
    (host, result) => answers.push([host, result]));
  run('a');
  t.mock.timers.tick(200);
  run('ab');
  run('abc');
  t.mock.timers.tick(120);
  assert.deepEqual(requests.map(r => r.query), ['abc', 'abc']);
  run('代码');
  requests[0].resolve({ hits: [], indexing: false });
  await Promise.resolve();
  assert.deepEqual(answers, []);
  t.mock.timers.tick(120);
  const result = { hits: [], indexing: true };
  requests[3].resolve(result);
  await Promise.resolve();
  assert.deepEqual(answers, [['home', result]]);
  requests[2].reject(new Error('offline'));
  await Promise.resolve();
  assert.deepEqual(answers, [['home', result], ['work', null]]);
  lookup.cancel();
  requests[1].reject(new Error('late'));
  await Promise.resolve();
  assert.equal(answers.length, 2);
});
