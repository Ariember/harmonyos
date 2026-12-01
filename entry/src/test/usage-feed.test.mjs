import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import { UsageFeed, mergeUsageSummaries, mergeUsageStatuses } from '../main/ets/state/UsageFeed.ts';
import { parseUsageStatus, parseUsageSummary, parseUsageTotal } from '../main/ets/state/UsageProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const now = new Date(2026, 11, 1, 12).getTime();
const status = { fromComputer: false, scanning: null, recordSince: null, logs: [], unavailable: false };
const total = { total: 12, byAgent: { codex: 12 }, requests: 2, turns: 1, cost: null, unpricedTokens: 12, cacheSaved: 0 };
const host = id => ({ id, name: id, online: true });
const summary = (params, input = 12, first = now) => ({
  days: [{ day: params.dayStarts.length - 2, agentId: 'codex', input }],
  models: [{ agentId: 'codex', model: 'gpt', input }],
  projects: [{ agentId: 'codex', project: null, input }],
  clock: params.clock ? [{ hour: 12, agentId: 'codex', input }] : [],
  sources: { codex: 'log' }, agents: ['codex'], first, pricesAsOf: '2026-12-01',
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function settle() {
  for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
}

function setup(t, response) {
  const calls = [];
  const updates = [];
  const fixture = { calls, updates, time: now, state: null };
  fixture.feed = new UsageFeed(async (id, method, params) => {
    calls.push({ id, method, params });
    const value = response?.(id, method, params);
    if (value !== undefined) return value;
    if (method === 'usage.status') return structuredClone(status);
    if (method === 'usage.total') return structuredClone(total);
    if (method === 'usage.summary') return summary(params);
    return null;
  }, state => { fixture.state = state; updates.push(state); }, () => new UsageCalendar(1), () => fixture.time);
  t.after(() => fixture.feed.close());
  return fixture;
}

test('wire rows decode flattened counts, nullable pricing and older summaries without a clock', () => {
  const raw = summary({ dayStarts: [1, 2] });
  delete raw.clock;
  const parsed = parseUsageSummary(raw);
  assert.equal(parsed.days[0].parts.input, 12);
  assert.equal(parsed.days[0].parts.cost, null);
  assert.equal(parsed.projects[0].scratch, false);
  assert.deepEqual(parsed.clock, []);
  assert.throws(() => parseUsageSummary({ ...raw, days: [{ day: -1, agentId: 'codex' }] }));
  assert.throws(() => parseUsageSummary({ ...raw, days: [{ day: 0, agentId: 'codex', input: Infinity }] }));
  assert.throws(() => parseUsageTotal({ ...total, total: -1 }));
  assert.throws(() => parseUsageStatus({ ...status, fromComputer: 'true' }));
});

test('generic calls share session IDs, return raw data and preserve host reset error codes', async () => {
  const sent = [];
  const client = new HostSessions('host', 'Computer', async raw => sent.push(JSON.parse(raw)), () => {});
  const sessions = client.call(client.wire.listAgents());
  const usage = client.call(client.wire.request('usage.total', { from: 1, to: 2 }));
  assert.deepEqual(sent.map(item => item.id), [1, 2]);
  client.receive({ type: 'response', id: 2, result: total });
  client.receive({ type: 'response', id: 1, result: [] });
  assert.deepEqual((await usage).result, total);
  assert.deepEqual((await sessions).agents, []);
  const reset = client.call(client.wire.request('agents.spendReset', {}));
  client.receive({ type: 'error', id: 3, error: { code: 'credit_expired', message: 'Credit expired', data: { reason: 'expired' } } });
  await assert.rejects(reset, error => error.code === 'credit_expired' && error.reason === 'expired');
  client.close();
});

test('cancelling usage requests preserves a session request and ignores late usage replies', async () => {
  const client = new HostSessions('host', 'Computer', async () => {}, () => {});
  const sessions = client.call(client.wire.listAgents());
  const usage = client.call(client.wire.request('usage.total', {}));
  client.cancelCalls('usage.');
  await assert.rejects(usage, /offline/);
  client.receive({ type: 'response', id: 2, result: total });
  client.receive({ type: 'response', id: 1, result: [] });
  assert.deepEqual((await sessions).agents, []);
  client.close();
});

test('one-day reads include the trailing 53 weeks, separate hourly trend and thirty-day clock', async t => {
  const f = setup(t);
  f.feed.open([host('a')]);
  await settle();
  const calendar = new UsageCalendar(1);
  const today = calendar.day(now);
  const requests = f.calls.filter(call => call.method === 'usage.summary');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].params.dayStarts[0], calendar.heatmapRange(today).from);
  assert.equal(requests[0].params.clock.from, calendar.add(-29, today));
  assert.equal(requests[0].params.from, today);
  assert.equal(requests[1].params.clock, undefined);
  assert.equal(f.state.page.hours.starts.length, 25);
  assert.equal(f.state.page.summary.days[0].parts.input, 12);
  assert.equal(f.state.today.a.total, 12);
  assert.equal(f.state.loading, false);
  const updates = f.updates.length;
  f.time += 30000;
  f.feed.tick();
  assert.equal(f.updates.length, updates);
  assert.equal(f.calls.length, 4);
});

test('an unanswered host does not delay other hosts and events coalesce to one follow-up read', async t => {
  const waiting = deferred();
  let reads = 0;
  const f = setup(t, (id, method, params) => {
    if (id === 'a' && method === 'usage.summary' && ++reads === 1) return waiting.promise;
  });
  f.feed.setRange({ kind: 'days', days: 7 });
  f.feed.open([host('a'), host('b')]);
  await settle();
  assert.equal(f.state.page.summary.days.length, 1);
  for (let i = 0; i < 20; i++) f.feed.receive('a', { type: 'event', event: { type: 'usage.changed' } });
  await settle();
  assert.equal(reads, 1);
  waiting.resolve(summary(f.calls.find(call => call.id === 'a' && call.method === 'usage.summary').params));
  await settle();
  assert.equal(reads, 2);
  assert.equal(f.state.page.summary.days.length, 2);
  assert.equal(f.state.loading, false);
});

test('old responses stay in their range cache and cannot enter the newly selected scope', async t => {
  const waiting = deferred();
  const f = setup(t, (id, method, params) => method === 'usage.summary' && params.scope === 'computer' ? waiting.promise : undefined);
  f.feed.setRange({ kind: 'days', days: 7 });
  f.feed.open([host('a')]);
  await settle();
  const old = f.calls.find(call => call.method === 'usage.summary');
  f.feed.setScope('kettu');
  waiting.resolve(summary(old.params, 999));
  await settle();
  assert.equal(f.state.page.scope, 'kettu');
  assert.equal(f.state.page.summary.days[0].parts.input, 12);
  f.feed.updateHosts([{ ...host('a'), online: false }]);
  f.feed.setScope('computer');
  assert.equal(f.state.page.summary.days[0].parts.input, 999);
  f.feed.setRange({ kind: 'days', days: 90 });
  assert.equal(f.state.page, null);
});

test('all-time reads catch up every host to the earliest local day', async t => {
  const calendar = new UsageCalendar(1);
  const oldest = calendar.add(-500, calendar.day(now));
  const f = setup(t, (id, method, params) => method === 'usage.summary' ? summary(params, 12, id === 'a' ? now : oldest) : undefined);
  f.feed.setRange({ kind: 'all' });
  f.feed.open([host('a'), host('b')]);
  await settle();
  assert.equal(f.state.page.range.from, oldest);
  assert.equal(f.state.page.starts[0], oldest);
  assert.equal(f.state.page.summary.days.length, 2);
  assert.equal(f.state.loading, false);
  assert.ok(f.calls.filter(call => call.method === 'usage.summary').length < 9);
});

test('status events win over an older status reply and sync is only requested for computer logs', async t => {
  const waiting = deferred();
  let reads = 0;
  const f = setup(t, (id, method) => method === 'usage.status' && ++reads === 1 ? waiting.promise : undefined);
  f.feed.open([host('a')]);
  await settle();
  const newer = { ...status, fromComputer: true, scanning: { files: 2, bytes: 20, doneFiles: 1, doneBytes: 10 } };
  f.feed.receive('a', { type: 'usage.status', status: newer });
  waiting.resolve(status);
  await settle();
  assert.ok(f.calls.some(call => call.method === 'usage.sync'));
  assert.equal(f.state.syncing, false);
  const count = f.calls.filter(call => call.method === 'usage.sync').length;
  await f.feed.refresh();
  assert.equal(f.calls.filter(call => call.method === 'usage.sync').length, count);
});

test('filter totals include all paired hosts and late replies cannot resurrect a forgotten host', async t => {
  const waiting = deferred();
  const f = setup(t, (id, method) => id === 'c' && method === 'usage.total' ? waiting.promise : undefined);
  f.feed.open([host('a')], [host('a'), host('b'), host('c')]);
  await settle();
  f.feed.readTodayForFilters();
  f.feed.readTodayForFilters();
  await settle();
  assert.deepEqual(Object.keys(f.state.today), ['a', 'b']);
  assert.deepEqual(f.state.hosts.map(host => host.id), ['a']);
  assert.equal(f.calls.filter(call => call.id === 'b' && call.method === 'usage.total').length, 1);
  f.feed.forget('c');
  waiting.resolve(total);
  await settle();
  assert.equal(f.state.today.c, undefined);
  f.feed.forget('b');
  assert.equal(f.state.today.b, undefined);
});

test('day rollover excludes yesterday totals and refreshes local day boundaries', async t => {
  const f = setup(t);
  f.feed.open([host('a')]);
  await settle();
  const yesterday = f.state.page.today;
  f.time = new UsageCalendar().add(1, f.time);
  f.feed.tick();
  assert.equal(f.state.today.a, undefined);
  await settle();
  assert.equal(f.state.page.today, new UsageCalendar().add(1, yesterday));
  assert.equal(f.state.today.a.total, 12);
});

test('an offline historical custom range keeps its original page and read time across midnight', async t => {
  const f = setup(t);
  const calendar = new UsageCalendar(1);
  const today = calendar.day(now);
  f.feed.setRange({ kind: 'custom', from: calendar.add(-30, today), to: calendar.add(-24, today) });
  f.feed.open([host('a')]);
  await settle();
  const original = f.state.page;
  const readAt = f.state.hosts[0].readAt;
  const reads = f.calls.length;
  f.feed.updateHosts([{ ...host('a'), online: false }]);
  f.time = calendar.add(1, f.time);
  f.feed.tick();
  assert.deepEqual(f.state.page, original);
  assert.equal(f.state.hosts[0].readAt, readAt);
  assert.equal(f.calls.length, reads);
  f.feed.close();
  f.feed.open([{ ...host('a'), online: false }]);
  assert.deepEqual(f.state.page, original);
  assert.equal(f.state.hosts[0].readAt, readAt);
  f.feed.updateHosts([host('a')]);
  await settle();
  assert.equal(f.state.page.today, calendar.day(f.time));
  assert.notDeepEqual(f.state.page.starts, original.starts);
  assert.equal(f.state.hosts[0].readAt, f.time);
});

test('an offline custom range retains its original boundaries after a device time-zone change', async t => {
  const previousZone = process.env.TZ;
  const originalTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  t.after(() => {
    process.env.TZ = originalTimeZone;
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  process.env.TZ = 'Asia/Shanghai';
  const f = setup(t);
  const choice = { kind: 'custom', from: new Date(2026, 9, 1).getTime(), to: new Date(2026, 9, 3).getTime() };
  f.feed.setRange(choice);
  f.feed.open([host('a')]);
  await settle();
  const original = f.state.page;
  const readAt = f.state.hosts[0].readAt;
  f.feed.updateHosts([{ ...host('a'), online: false }]);
  process.env.TZ = 'America/New_York';
  f.feed.tick();
  assert.deepEqual(f.state.page, original);
  assert.equal(f.state.hosts[0].readAt, readAt);
  assert.notEqual(new UsageCalendar().range(choice, 0, null).from, original.range.from);
  f.feed.setScope('kettu');
  assert.equal(f.state.page, null);
  f.feed.setScope('computer');
  assert.deepEqual(f.state.page, original);
  f.feed.setRange({ kind: 'custom', from: choice.from, to: choice.from });
  assert.equal(f.state.page, null);
  f.feed.setRange(choice);
  assert.deepEqual(f.state.page, original);
  f.feed.updateHosts([host('a')]);
  await settle();
  assert.notEqual(f.state.page.range.from, original.range.from);
  assert.notDeepEqual(f.state.page.starts, original.starts);
});

test('a fresh host takes precedence and incompatible offline custom-range indexes stay separate', async t => {
  const f = setup(t, (id, method, params) => method === 'usage.summary' ? summary(params, id === 'a' ? 10 : 20) : undefined);
  const calendar = new UsageCalendar(1);
  const today = calendar.day(now);
  f.feed.setRange({ kind: 'custom', from: calendar.add(-30, today), to: calendar.add(-24, today) });
  f.feed.open([host('a'), { ...host('b'), online: false }]);
  await settle();
  const original = f.state.page;
  f.feed.updateHosts([{ ...host('a'), online: false }, { ...host('b'), online: false }]);
  f.time = calendar.add(1, f.time);
  f.feed.tick();
  f.feed.updateHosts([{ ...host('a'), online: false }, host('b')]);
  await settle();
  assert.equal(f.state.page.today, calendar.day(f.time));
  assert.deepEqual(f.state.page.summary.days.map(row => row.parts.input), [20]);
  f.feed.updateHosts([{ ...host('a'), online: false }, { ...host('b'), online: false }]);
  assert.deepEqual(f.state.page, original);
  assert.deepEqual(f.state.page.summary.days.map(row => row.parts.input), [10]);
  assert.deepEqual(f.state.hosts.map(host => host.readAt), [now, f.time]);
});

test('re-pairing the same host cannot restore a total read before unpairing', async t => {
  const waiting = deferred();
  const f = setup(t, (id, method) => id === 'b' && method === 'usage.total' ? waiting.promise : undefined);
  f.feed.open([host('a')], [host('a'), host('b')]);
  await settle();
  f.feed.readTodayForFilters();
  await settle();
  f.feed.forget('b');
  f.feed.updateHosts([host('a')], [host('a'), host('b')]);
  waiting.resolve(total);
  await settle();
  assert.equal(f.state.today.b, undefined);
});

test('host merges preserve nullable prices, ordered agents and partially available databases', () => {
  const first = parseUsageSummary(summary({ dayStarts: [0, 1] }));
  const second = { ...first, agents: ['claude', 'codex'], first: 1, pricesAsOf: '2027-01-01' };
  const merged = mergeUsageSummaries([first, second]);
  assert.deepEqual(merged.agents, ['codex', 'claude']);
  assert.equal(merged.first, 1);
  assert.equal(merged.days.length, 2);
  assert.equal(merged.days[0].parts.cost, null);
  assert.equal(mergeUsageStatuses([{ ...status, unavailable: true }, status]).unavailable, false);
});

test('calendar respects DST hour counts, quarter-hour offsets and locale week starts', () => {
  const calendarUrl = new URL('../main/ets/state/UsageCalendar.ts', import.meta.url).href;
  const loader = new URL('../../../kettu_kit/src/test/ts-loader.mjs', import.meta.url).href;
  const run = (zone, source) => execFileSync(process.execPath,
    ['--experimental-strip-types', '--import', loader, '--input-type=module', '-e',
      `import assert from 'node:assert/strict'; import { UsageCalendar } from ${JSON.stringify(calendarUrl)}; const c = new UsageCalendar(1); ${source}`],
    { env: { ...process.env, TZ: zone }, encoding: 'utf8' });
  run('America/New_York', `
    for (const [month, day, count] of [[2, 8, 23], [10, 1, 25]]) {
      const from = new Date(2026, month, day).getTime();
      const range = { from, to: c.add(1, from) };
      assert.equal(c.hourStarts(range).length, count + 1);
      assert.equal(c.clockZones(from, range.to).length, 2);
    }
    assert.equal(new Date(c.weekStart(new Date(2026, 2, 8).getTime())).getDay(), 1);
  `);
  run('Australia/Lord_Howe', `
    const from = new Date(2026, 3, 5).getTime(); const to = c.add(1, from);
    assert.equal((to - from) / 3600000, 24.5);
    assert.deepEqual(c.clockZones(from, to).map(zone => zone.offset), [660, 630]);
    const starts = c.hourStarts({ from, to });
    assert.equal(starts.at(-1), to);
    assert.ok(starts.every((at, i) => i === 0 || at > starts[i - 1]));
  `);
  run('Asia/Kathmandu', `assert.equal(c.clockZones(0, 1)[0].offset, 330); assert.equal(c.clockZones(Date.now(), Date.now() + 1)[0].offset, 345);`);
});
