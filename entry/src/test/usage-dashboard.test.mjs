import test from 'node:test';
import assert from 'node:assert/strict';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import { emptyParts, partsTotal } from '../main/ets/state/UsageTypes.ts';
import { UsageFormat } from '../main/ets/components/UsageFormat.ts';
import { addUsageParts, usageActivity, usageBreakdown, usageBusiestHours, usageDayTotals,
  usageFigures, usageHeatLevels, usageHourValues, usageKind, usageScaleTop, usageSeries,
  usageTrend, usageValue } from '../main/ets/components/UsageStats.ts';

const calendar = new UsageCalendar(1);
const day = (n) => new Date(2026, 10, n).getTime();
const parts = (values = {}) => ({ ...emptyParts(), ...values });
const row = (index, agentId, values) => ({ day: index, agentId, parts: parts(values) });
const summary = (values = {}) => ({ days: [], clock: [], models: [], projects: [], sources: {},
  first: null, agents: [], pricesAsOf: '', ...values });

test('nested parts sum all token categories and preserve absent versus zero cost', () => {
  const sum = emptyParts();
  addUsageParts(sum, parts({ input: 20, output: 10, reasoning: 4, cacheRead: 100, cacheWrite: 6, turns: 2 }));
  assert.equal(partsTotal(sum), 140);
  assert.equal(sum.cost, null);
  addUsageParts(sum, parts({ input: 10, cost: 0, requests: 3 }));
  assert.equal(sum.cost, 0);
  addUsageParts(sum, parts({ cost: 1.5, cacheSaved: 0.4, unpricedTokens: 10 }));
  assert.equal(sum.cost, 1.5);
  assert.equal(sum.cacheSaved, 0.4);
  assert.equal(sum.unpricedTokens, 10);
  assert.equal(usageKind('requests', 'kettu'), 'turns');
  assert.equal(usageValue(sum, 'requests', 'kettu'), 2);
  assert.equal(usageValue(sum, 'requests', 'computer'), 3);
});

test('days include zero days, sum agents, ignore invalid indices and apply the agent filter', () => {
  const starts = calendar.dayStarts({ from: day(1), to: day(4) });
  const rows = [row(0, 'a', { input: 10 }), row(0, 'a', { output: 5 }), row(0, 'b', { input: 20 }),
    row(2, 'a', { input: 7 }), row(-1, 'a', { input: 100 }), row(3, 'a', { input: 100 }), row(0.5, 'a', { input: 100 })];
  const totals = usageDayTotals(rows, starts);
  assert.deepEqual(totals.map(value => partsTotal(value.parts)), [35, 0, 7]);
  assert.equal(partsTotal(totals[0].agents.get('a')), 15);
  assert.deepEqual(usageDayTotals(rows, starts, 'a').map(value => partsTotal(value.parts)), [15, 0, 7]);
  assert.equal(totals[2].to, day(4));
  assert.equal(rows[0].parts.output, 0);
});

test('figures average token-active days, clip the range, keep first peak and use scope requests', () => {
  const starts = calendar.dayStarts({ from: day(1), to: day(6) });
  const totals = usageDayTotals([row(0, 'a', { input: 10, turns: 2 }), row(2, 'a', { input: 10, turns: 4 }),
    row(3, 'a', { input: 99, cost: 1 }), row(4, 'a', { requests: 2 })], starts);
  const facts = usageFigures(totals, { from: day(1), to: day(4) });
  assert.equal(facts.total, 20);
  assert.equal(facts.days, 3);
  assert.equal(facts.activeDays, 2);
  assert.equal(facts.average, 10);
  assert.deepEqual(facts.peak, { day: day(1), total: 10 });
  assert.equal(facts.priced, false);
  assert.equal(usageFigures(totals, { from: day(1), to: day(4) }, 'requests', 'kettu').total, 6);
  const empty = usageFigures(totals, { from: day(2), to: day(3) });
  assert.equal(empty.average, undefined);
  assert.equal(empty.peak, undefined);
});

test('trend uses daily, weekly and monthly boundaries and clips partial buckets', () => {
  for (const [length, unit] of [[92, 'day'], [93, 'week'], [731, 'week'], [732, 'month']]) {
    const range = { from: day(3), to: calendar.add(length, day(3)) };
    const starts = calendar.dayStarts(range);
    const totals = usageDayTotals([row(0, 'a', { input: 10 }), row(length - 1, 'b', { input: 20 })], starts);
    const trend = usageTrend(totals, range, 'tokens', 'computer', calendar);
    assert.equal(trend.unit, unit);
    assert.equal(trend.bars[0].from, range.from);
    assert.equal(trend.bars.at(-1).to, range.to);
    assert.equal(trend.bars.reduce((sum, bar) => sum + bar.total, 0), 30);
    assert.deepEqual(usageSeries(trend.bars, ['b', 'unused']), ['b', 'a']);
  }
});

test('hour trend follows supplied boundaries including a partial hour', () => {
  const starts = [day(1), day(1) + 1800000, day(1) + 5400000];
  const totals = usageDayTotals([row(0, 'a', { input: 3 }), row(1, 'a', { input: 4 })], starts);
  const trend = usageTrend(totals, { from: starts[0], to: starts[2] }, 'tokens', 'computer', calendar, true);
  assert.equal(trend.unit, 'hour');
  assert.deepEqual(trend.bars.map(bar => [bar.from, bar.to, bar.total]), [[starts[0], starts[1], 3], [starts[1], starts[2], 4]]);
});

test('breakdowns merge models across agents and retain all six rows before folding', () => {
  const models = Array.from({ length: 7 }, (_, i) => ({ agentId: 'a', model: `m${i}`, parts: parts({ input: 10 - i, cost: i === 6 ? null : i }) }));
  const six = usageBreakdown(summary({ models: models.slice(0, 6) }), 'model', 'tokens', 'computer');
  assert.equal(six.length, 6);
  assert.equal(six.at(-1).count, 1);
  const seven = usageBreakdown(summary({ models }), 'model', 'tokens', 'computer');
  assert.equal(seven.length, 6);
  assert.equal(seven.at(-1).count, 2);
  assert.equal(seven.at(-1).value, 9);
  const combined = usageBreakdown(summary({ models: [models[0], { ...models[0], agentId: 'b' }] }), 'model', 'tokens', 'computer');
  assert.equal(combined[0].value, 20);
  assert.equal(usageBreakdown(summary({ models }), 'agent', 'tokens', 'computer', 'b').length, 0);
});

test('cost breakdown sorts priced zero before unknown and preserves unpriced rows', () => {
  const models = [
    { agentId: 'a', model: 'unknown', parts: parts({ input: 100 }) },
    { agentId: 'a', model: 'free', parts: parts({ input: 10, cost: 0 }) },
    { agentId: 'a', model: 'paid', parts: parts({ input: 1, cost: 2 }) }
  ];
  const rows = usageBreakdown(summary({ models }), 'model', 'cost', 'computer');
  assert.deepEqual(rows.map(row => [row.key, row.value]), [['paid', 2], ['free', 0], ['unknown', undefined]]);
});

test('projects combine scratch and unknown paths, keeping full named paths for inspection', () => {
  const projects = [
    { agentId: 'a', project: '/tmp/scratch', scratch: true, parts: parts({ input: 10 }) },
    { agentId: 'b', project: null, scratch: false, parts: parts({ input: 5 }) },
    { agentId: 'a', project: 'C:\\work\\app\\', scratch: false, parts: parts({ input: 20 }) }
  ];
  const rows = usageBreakdown(summary({ projects }), 'project', 'tokens', 'computer');
  assert.equal(rows[0].name, 'app');
  assert.equal(rows[0].path, 'C:\\work\\app\\');
  assert.equal(rows[1].key, '');
  assert.equal(rows[1].value, 15);
});

test('hour values filter agents and nine-hour windows wrap midnight with earliest ties', () => {
  const values = usageHourValues([
    { hour: 23, agentId: 'a', parts: parts({ input: 10 }) },
    { hour: 0, agentId: 'a', parts: parts({ input: 20 }) },
    { hour: 1, agentId: 'b', parts: parts({ input: 100 }) },
    { hour: 24, agentId: 'a', parts: parts({ input: 100 }) }
  ], 'tokens', 'computer', 'a');
  assert.equal(values.length, 24);
  assert.equal(values.reduce((a, b) => a + b), 30);
  assert.deepEqual(usageBusiestHours(values), { from: 16, share: 1 });
  assert.deepEqual(usageBusiestHours(Array(24).fill(1)), { from: 0, share: 9 / 24 });
  assert.equal(usageBusiestHours(Array(24).fill(0)), undefined);
});

test('heat levels use quartiles among positive values, including ties', () => {
  assert.deepEqual(usageHeatLevels([0, 1, 2, 3, 4, 5, 6, 7, 1000]), [0, 1, 1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(usageHeatLevels([0, 5, 5]), [0, 1, 1]);
  assert.deepEqual(usageHeatLevels([0, 0]), [0, 0]);
});

test('activity has 53 weeks, allows an empty today, breaks gaps and keeps earliest longest run', () => {
  const today = day(8);
  const starts = calendar.dayStarts({ from: day(1), to: day(9) });
  const totals = usageDayTotals([row(0, 'a', { input: 1 }), row(1, 'a', { input: 1 }),
    row(5, 'a', { input: 1 }), row(6, 'a', { input: 1 })], starts);
  const activity = usageActivity(totals, today, 'tokens', 'computer', calendar);
  assert.equal(Math.ceil(activity.days.length / 7), 53);
  assert.equal(activity.current, 2);
  assert.deepEqual(activity.longest, { days: 2, from: day(1), to: day(2) });
  assert.equal(activity.weekday, 1);
  assert.equal(activity.weekdayShare, 0.25);
  assert.equal(usageActivity(totals, day(9), 'tokens', 'computer', calendar).current, 0);
  const sparse = [totals[0], totals[6]];
  assert.equal(usageActivity(sparse, today, 'tokens', 'computer', calendar).current, 1);
});

test('activity streaks remain token-based when the metric has no prices', () => {
  const totals = usageDayTotals([row(0, 'a', { input: 1 })], [day(1), day(2)]);
  const activity = usageActivity(totals, day(1), 'cost', 'computer', calendar);
  assert.equal(activity.current, 1);
  assert.equal(activity.weekday, undefined);
  assert.equal(activity.levels.at(-1), 0);
});

test('calendar and aggregation preserve days through daylight saving transitions', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const range = { from: new Date(2026, 2, 7).getTime(), to: new Date(2026, 2, 10).getTime() };
    const starts = calendar.dayStarts(range);
    assert.equal(starts.length, 4);
    assert.equal(starts[2] - starts[1], 23 * 3600000);
    const totals = usageDayTotals([row(0, 'a', { input: 1 }), row(1, 'a', { input: 1 }), row(2, 'a', { input: 1 })], starts);
    assert.equal(usageActivity(totals, starts[2], 'tokens', 'computer', calendar).current, 3);
    const hours = calendar.hourStarts({ from: starts[1], to: starts[2] });
    assert.equal(hours.length, 24);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('formatting uses bilingual compact units, three significant digits and readable slivers', () => {
  assert.equal(UsageFormat.count(48200), '48.2K');
  assert.equal(UsageFormat.count(48200, 'zh-CN'), '4.8万');
  assert.equal(UsageFormat.count(140000000, 'zh-CN'), '1.4亿');
  assert.equal(UsageFormat.figure(1950000), '1.95M');
  assert.equal(UsageFormat.figure(999999), '1M');
  assert.equal(UsageFormat.figure(0), '0');
  assert.equal(UsageFormat.whole(1284), '1,284');
  assert.equal(UsageFormat.usd(12.5), '$12.50');
  assert.equal(UsageFormat.usd(1234.5), '$1,235');
  assert.equal(UsageFormat.share(0.004), '<1%');
  assert.equal(UsageFormat.share(0), '0%');
  assert.equal(UsageFormat.hourSpan(23, 'zh-CN'), '23:00–0:00');
  assert.equal(UsageFormat.hourSpan(23, 'en'), '11:00 PM–12:00 AM');
  assert.equal(UsageFormat.range({ from: day(1), to: day(2) }, 'zh-CN'), UsageFormat.day(day(1), 'zh-CN'));
});

test('chart scale rounds to the reference half-step at low magnitudes', () => {
  assert.equal(usageScaleTop(0), 1);
  assert.equal(usageScaleTop(1950000), 2000000);
  assert.equal(usageScaleTop(6200000), 7000000);
  assert.equal(usageScaleTop(0.11), 0.15000000000000002);
});
