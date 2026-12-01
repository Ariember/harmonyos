import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../kettu_kit/src/main/ets/index.ts';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';

const host = (id, online = true) => ({ id, name: `Computer ${id}`, online });
const window = (percent = 42, observedAt = 100) => ({ window: 'five_hour', label: 'Session', usedPercent: percent,
  resetsAt: null, state: 'ok', observedAt });
const agent = (id = 'codex', overrides = {}) => ({ id, name: `Agent ${id}`, state: 'ready', limits: [window()], ...overrides });
const account = { kind: 'account', label: 'ChatGPT Plus', email: 'User@Example.com', tier: null };
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(rows, response = async () => null) {
  const calls = [], published = [];
  const fixture = { now: 1000, rows, calls, published, response, state: null };
  fixture.feed = new UsageLimitsFeed(async (hostId, method, params) => {
    calls.push({ hostId, method, params });
    if (method === 'agents.list') return fixture.rows[hostId] ?? [];
    return fixture.response(hostId, method, params);
  }, state => { fixture.state = state; published.push(state); }, () => fixture.now);
  fixture.refreshes = () => calls.filter(call => call.method === 'agents.refreshLimits');
  return fixture;
}

test('lists real agents and consumes wrapped or direct status with provider/reset data', async () => {
  const f = setup({ a: [agent()] });
  f.feed.setUsed({ a: ['codex', 'api'] });
  f.feed.open([host('a')]);
  await f.feed.refresh();
  assert.equal(f.state.hosts[0].agents[0].name, 'Agent codex');
  assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 42);
  assert.equal(f.state.busy, false);
  assert.equal(f.feed.receive('a', { type: 'event', event: { type: 'agent.status', status: agent('codex', {
    account, limits: [window(81, 200)], resets: { count: 1, observedAt: 200, each: [{ id: 'credit', until: null }] },
  }) } }), true);
  assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 81);
  assert.equal(f.state.limits.cards[0].resets.each[0].id, 'credit');
  f.feed.receive('a', { type: 'agent.status', status: agent('opencode', { harnessId: 'opencode', limits: [], providers: [
    { id: 'vendor', name: 'Vendor', usage: { state: 'ready', limits: [], balances: [{ label: 'Credits', amount: 12, currency: 'USD' }], observedAt: 300 } },
  ] }) });
  assert.equal(f.state.limits.cards.find(card => card.provider).balances[0].amount, 12);
  f.feed.receive('a', { type: 'agent.status', status: agent('api', { limits: [], account: { kind: 'api_key', label: 'API' } }) });
  assert.equal(f.state.limits.unreported[0].id, 'api');
  assert.equal(f.feed.receive('a', { type: 'usage.changed' }), false);
});

test('shared account prefers ready, falls back to available, and only reads once on success', async () => {
  const f = setup({ a: [agent('codex~a', { state: 'available', account })], b: [agent('codex~b', { account })],
    c: [agent('codex~c', { account })] }, async id => { if (id === 'b' || id === 'c') throw new Error('busy'); });
  f.feed.open([host('a'), host('b'), host('c')]);
  await f.feed.refresh();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['b', 'c', 'a']);
  assert.equal(f.state.limits.cards.length, 1);
  assert.equal(f.state.limits.cards[0].state, 'ready');
  f.response = async () => null;
  f.calls.length = 0;
  await f.feed.refresh();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['b']);
});

test('unidentified accounts and provider reports read independently and disabled agents are skipped', async () => {
  const f = setup({ a: [agent(), agent('opencode', { state: 'available', providers: [], limits: [] }),
    agent('disabled', { disabled: true }), agent('catalog', { registered: false }), agent('idle', { state: 'available' })],
    b: [agent()] });
  f.feed.open([host('a'), host('b')]);
  await f.feed.refresh();
  assert.deepEqual(f.refreshes().map(call => `${call.hostId}/${call.params.agentId}`).sort(), ['a/codex', 'a/opencode', 'b/codex']);
});

test('60-second opening throttle is per host, force refresh bypasses it, and reopen uses snapshots', async () => {
  const f = setup({ a: [agent()], b: [agent()] });
  f.feed.open([host('a'), host('b', false)]);
  await f.feed.refresh();
  f.feed.close();
  f.now += 59999;
  f.feed.open([host('a'), host('b')]);
  await flush();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['a', 'b']);
  assert.equal(f.state.limits.cards.length, 2);
  f.now++;
  f.feed.updateHosts([host('a'), host('b')]);
  await flush();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['a', 'b', 'a']);
  await f.feed.refresh();
  assert.deepEqual(f.refreshes().slice(-2).map(call => call.hostId), ['a', 'b']);
});

test('filters preserve other snapshots and newer shared readings remain authoritative', async () => {
  const f = setup({ a: [agent('codex', { account, limits: [window(20, 100)] })],
    b: [agent('codex', { account, limits: [window(70, 200)] })] });
  f.feed.open([host('a'), host('b')]);
  await f.feed.refresh();
  f.feed.updateHosts([host('a'), host('b', false)], ['a']);
  assert.equal(f.state.limits.cards.length, 1);
  assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 70);
  assert.equal(f.state.limits.cards[0].readOn, 'b');
  assert.equal(f.state.hosts.length, 2);
  assert.equal(f.state.hosts[1].connected, false);
  f.feed.forget('b');
  assert.equal(f.state.hosts.length, 1);
  assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 20);
});

test('status received during agents.list wins over its earlier snapshot', async () => {
  const pending = deferred();
  const f = setup({ a: pending.promise });
  f.feed.open([host('a')]);
  await flush();
  f.feed.receive('a', { type: 'agent.status', status: agent('codex', { limits: [window(90, 300)] }) });
  pending.resolve([agent('codex', { limits: [window(10, 100)] })]);
  await f.feed.refresh();
  assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 90);
});

test('unpair invalidates pending snapshots, including when the same host is paired again', async () => {
  const pending = deferred();
  const f = setup({ a: pending.promise });
  f.feed.open([host('a')]);
  await flush();
  f.feed.forget('a');
  f.rows.a = [agent('new')];
  f.feed.open([host('a')]);
  pending.resolve([agent('old')]);
  await flush();
  assert.deepEqual(f.state.hosts[0].agents.map(agent => agent.id), ['new']);
  assert.deepEqual(f.refreshes().map(call => call.params.agentId), ['new']);
});

test('closing during list stops follow-up reads while late data remains cached for reopening', async () => {
  const pending = deferred();
  const f = setup({ a: pending.promise });
  f.feed.open([host('a')]);
  await flush();
  f.feed.close();
  pending.resolve([agent()]);
  await flush();
  assert.equal(f.refreshes().length, 0);
  assert.equal(f.state.busy, false);
  assert.equal(f.state.hosts[0].agents.length, 1);
  f.feed.open([host('a')]);
  await f.feed.refresh();
  assert.equal(f.refreshes().length, 1);
});

test('filter changes during a pending list read the newly selected host and keep the old host due', async () => {
  const pending = deferred();
  const f = setup({ a: pending.promise, b: [agent()] });
  f.feed.open([host('a'), host('b')], ['a']);
  await flush();
  f.feed.updateHosts([host('a'), host('b')], ['b']);
  pending.resolve([agent()]);
  await flush();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['b']);
  f.feed.updateHosts([host('a'), host('b')], ['a']);
  await flush();
  assert.deepEqual(f.refreshes().map(call => call.hostId), ['b', 'a']);
});

test('invalid status and list payloads preserve valid snapshots', async () => {
  const f = setup({ a: [agent()] });
  f.feed.open([host('a')]);
  await f.feed.refresh();
  for (const invalid of [null, { id: 'codex' }, agent('codex', { limits: [window('bad')] }),
    agent('codex', { resets: { count: -1, observedAt: 1 } }), agent('codex', { disabled: 'yes' })]) {
    assert.equal(f.feed.receive('a', { type: 'agent.status', status: invalid }), true);
    assert.equal(f.state.limits.cards[0].limits[0].usedPercent, 42);
  }
  f.rows.a = { agents: [] };
  await f.feed.refresh();
  assert.equal(f.state.hosts[0].agents[0].id, 'codex');
});

test('per-agent refresh coalesces requests and failures are observable', async () => {
  const f = setup({ a: [agent()] });
  f.feed.open([host('a')]);
  await f.feed.refresh();
  const pending = deferred();
  f.response = () => pending.promise;
  const first = f.feed.refreshAgent('a', 'codex');
  assert.equal(f.feed.refreshAgent('a', 'codex'), first);
  assert.equal(f.state.busy, true);
  pending.reject(new Error('denied'));
  await assert.rejects(first, /denied/);
  assert.equal(f.state.busy, false);
  assert.equal(f.state.limits.cards[0].state, 'failed');
  await assert.rejects(f.feed.refreshAgent('missing', 'codex'), /offline/);
});

test('spend reset keeps the caller idempotency key and returns typed vendor outcomes', async () => {
  const f = setup({ a: [agent()] });
  f.feed.open([host('a')]);
  await f.feed.refresh();
  for (const code of ['reset', 'nothing_to_reset', 'no_credit', 'already_redeemed', 'future_code']) {
    f.response = async () => ({ code });
    assert.equal(await f.feed.spendReset('a', 'codex', 'credit', 'ABC-123'), code === 'future_code' ? 'other' : code);
    assert.deepEqual(f.calls.at(-1), { hostId: 'a', method: 'agents.spendReset',
      params: { agentId: 'codex', creditId: 'credit', requestId: 'abc-123' } });
  }
  f.response = async () => ({ code: true });
  await assert.rejects(f.feed.spendReset('a', 'codex', 'credit', 'ABC-123'), /Invalid plan limits text/);
  f.response = async () => { throw new Error('timeout'); };
  await assert.rejects(f.feed.spendReset('a', 'codex', 'credit', 'ABC-123'), /timeout/);
  f.feed.updateHosts([host('a', false)]);
  await assert.rejects(f.feed.spendReset('a', 'codex', 'credit', 'ABC-123'), /offline/);
});

test('AppStore dedicated hooks publish limits, share requestHost, and follow filters and close', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  class UsageStub {
    open() {} close() {} updateHosts() {}
  }
  const Store = new Function(...Object.keys(kit), 'UsageFeed', 'UsageLimitsFeed', 'UsageCalendar', 'i18n',
    source + '\nreturn AppStore;')(...Object.values(kit), UsageStub, UsageLimitsFeed, class {}, {});
  const store = new Store();
  const calls = [];
  store.hosts = [host('a'), host('b')];
  store.hostOnline = () => true;
  for (const id of ['a', 'b']) store.clients.set(id, {
    wire: { request: (method, params) => ({ method, params }) },
    call: async request => {
      calls.push({ id, ...request });
      return { result: request.method === 'agents.list' ? [agent()] :
        request.method === 'agents.spendReset' ? { code: 'reset' } : null };
    },
  });
  store.openUsage();
  await store.refreshUsageLimits();
  assert.equal(store.usageLimits.cards.length, 2);
  assert.equal(store.usageLimitHosts[0].agents[0].name, 'Agent codex');
  await store.refreshUsageLimit('a', 'codex');
  assert.equal(calls.at(-1).method, 'agents.refreshLimits');
  assert.equal(await store.spendUsageReset('a', 'codex', 'credit', 'ABC'), 'reset');
  store.selectedHostId = 'b';
  store.updateUsageHosts();
  assert.equal(store.usageLimits.cards[0].hostId, 'b');
  assert.equal(store.usageLimits.cards.length, 1);
  store.closeUsage();
  assert.equal(store.usageLimitsBusy, false);
});
