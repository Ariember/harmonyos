import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import {
  keepUsageFilterSelection, loadUsageFilterSelection, sameUsageRange, usageCalendarDays,
  usageDateBounds, usageFilterCount, usageRangePresets,
} from '../main/ets/components/UsageFilterState.ts';

const day = (year, month, date) => new Date(year, month - 1, date).getTime();

const uiSource = readFileSync(new URL('../main/ets/components/UsageFilters.ets', import.meta.url), 'utf8');
const stringsSource = stripTypeScriptTypes(readFileSync(
  new URL('../main/ets/theme/UsageFilterStrings.ets', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const words = new Function(stringsSource + '\nreturn usageFilterStrings;')();

function delimited(source, start, open, close) {
  let depth = 1;
  let end = start + 1;
  for (; depth > 0; end++) {
    if (end >= source.length) throw new Error('Unclosed UI expression');
    if (source[end] === open) depth++;
    if (source[end] === close) depth--;
  }
  return source.slice(start + 1, end - 1);
}

function method(name) {
  const start = uiSource.indexOf(`private ${name}(`);
  assert.ok(start >= 0, `Missing ${name}`);
  const body = uiSource.indexOf('{', start);
  return { header: uiSource.slice(start, body), body: delimited(uiSource, body, '{', '}') };
}

function renderedExpression(methodName, attribute) {
  const body = method(methodName).body;
  const start = body.indexOf(attribute + '(');
  assert.ok(start >= 0, `Missing ${attribute}`);
  return delimited(body, start + attribute.length, '(', ')');
}

// Re-evaluate the expressions captured by a mounted builder after its owner's props change.
const readbackMethods = ['option', 'optionLabel', 'segmentTitle'].map(name => {
  const found = method(name);
  return found.header + '{' + found.body + '}';
}).join('\n');
const Readback = new Function('usageFilterStrings', stripTypeScriptTypes(
  `class Readback { ${readbackMethods} }`) + '\nreturn Readback;')(words);

test('range sheet exposes the nine iOS presets using the shared calendar', () => {
  const calendar = new UsageCalendar(1);
  const today = day(2026, 12, 1);
  const presets = usageRangePresets(calendar, today);
  assert.equal(presets.length, 9);
  assert.deepEqual(presets.slice(0, 3).map(item => item.range), [
    { kind: 'days', days: 90 }, { kind: 'days', days: 365 }, { kind: 'all' },
  ]);
  assert.deepEqual(presets.find(item => item.id === 'lastMonth').range,
    { kind: 'custom', from: day(2026, 11, 1), to: day(2026, 11, 30) });
  assert.deepEqual(presets.find(item => item.id === 'thisWeek').range,
    { kind: 'custom', from: day(2026, 11, 30), to: today });
  assert.deepEqual(presets.slice(3).map(item => ({ period: item.id, from: item.range.from, to: item.range.to })),
    calendar.presets(today));
});

test('month grid covers leap days and pads complete locale-aligned weeks', () => {
  for (const firstWeekday of [0, 1]) {
    const calendar = new UsageCalendar(firstWeekday);
    const days = usageCalendarDays(calendar, day(2024, 2, 1));
    const actual = days.filter(value => value >= 0);
    assert.equal(days.length % 7, 0);
    assert.equal(actual.length, 29);
    assert.equal(actual[0], day(2024, 2, 1));
    assert.equal(actual.at(-1), day(2024, 2, 29));
    assert.equal(days.indexOf(actual[0]), (4 - firstWeekday + 7) % 7);
  }
});

test('reversed custom picks normalize local days and include the final day in the request', () => {
  const calendar = new UsageCalendar();
  const bounds = usageDateBounds(new Date(2026, 11, 8, 15).getTime(), new Date(2026, 11, 2, 20).getTime());
  assert.deepEqual(bounds, { from: day(2026, 12, 2), to: day(2026, 12, 8) });
  assert.deepEqual(calendar.range({ kind: 'custom', ...bounds }, day(2026, 12, 10), null),
    { from: day(2026, 12, 2), to: day(2026, 12, 9) });
  assert.deepEqual(usageDateBounds(bounds.to, bounds.to), { from: bounds.to, to: bounds.to });
});

test('calendar days stay at midnight across daylight saving changes', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const calendar = new UsageCalendar();
    for (const month of [3, 11]) {
      const dates = usageCalendarDays(calendar, day(2026, month, 1)).filter(value => value >= 0);
      assert.ok(dates.every(value => new Date(value).getHours() === 0));
      assert.equal(new Set(dates).size, dates.length);
      assert.equal(dates.length, month === 3 ? 31 : 30);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('range matching compares only the fields belonging to that range', () => {
  assert.equal(sameUsageRange({ kind: 'days' }, { kind: 'days', days: 1 }), true);
  assert.equal(sameUsageRange({ kind: 'days', days: 7 }, { kind: 'days', days: 7 }), true);
  assert.equal(sameUsageRange({ kind: 'days', days: 7 }, { kind: 'days', days: 30 }), false);
  assert.equal(sameUsageRange({ kind: 'all' }, { kind: 'custom', from: 1, to: 2 }), false);
  assert.equal(sameUsageRange({ kind: 'custom', from: 1, to: 2 }, { kind: 'custom', from: 1, to: 2 }), true);
  assert.equal(sameUsageRange({ kind: 'custom', from: 1, to: 2 }, { kind: 'custom', from: 1, to: 3 }), false);
});

test('filter badge counts agent, metric and a visible source override', () => {
  assert.equal(usageFilterCount('computer', 'tokens', '', true), 0);
  assert.equal(usageFilterCount('kettu', 'cost', 'codex', true), 3);
  assert.equal(usageFilterCount('kettu', 'requests', '', false), 1);
});

test('in-memory choices survive page recreation without sharing mutable range objects', () => {
  const previous = loadUsageFilterSelection();
  try {
    const selection = { range: { kind: 'custom', from: 10, to: 20 }, scope: 'kettu', metric: 'cost', agentId: 'codex' };
    keepUsageFilterSelection(selection);
    selection.range.to = 30;
    const restored = loadUsageFilterSelection();
    assert.equal(restored.range.to, 20);
    assert.equal(restored.agentId, 'codex');
    assert.equal(restored.scope, 'kettu');
    assert.equal(restored.metric, 'cost');
    restored.range.to = 40;
    assert.equal(loadUsageFilterSelection().range.to, 20);
  } finally {
    keepUsageFilterSelection(previous);
  }
});

test('mounted filter selection reads current props after selection and reset', () => {
  const state = { hostId: '', agentId: '', scope: 'computer', metric: 'tokens' };
  const option = new Function('id', 'agent', 'return ' + renderedExpression('Option', '.accessibilitySelected'));
  const segment = new Function('value', 'return ' + renderedExpression('Segment', '.accessibilitySelected'));
  const hostRow = () => option.call(state, 'host', false);
  const agentRow = () => option.call(state, 'codex', true);
  const costButton = () => segment.call(state, 'cost');
  assert.equal(hostRow(), false);
  assert.equal(agentRow(), false);
  assert.equal(costButton(), false);
  Object.assign(state, { hostId: 'host', agentId: 'codex', scope: 'kettu', metric: 'cost' });
  assert.equal(hostRow(), true);
  assert.equal(agentRow(), true);
  assert.equal(costButton(), true);
  assert.equal(segment.call(state, 'kettu'), true);
  Object.assign(state, { hostId: '', agentId: '', scope: 'computer', metric: 'tokens' });
  assert.equal(hostRow(), false);
  assert.equal(agentRow(), false);
  assert.equal(costButton(), false);
  assert.equal(option.call(state, '', false), true);
  assert.equal(option.call(state, '', true), true);
  assert.equal(segment.call(state, 'computer'), true);
  assert.equal(segment.call(state, 'tokens'), true);
});

test('stable option IDs show replaced data and current totals without recreating the row', () => {
  const state = Object.assign(new Readback(), { language: 'en', scope: 'computer', allHostsValue: '10', allAgentsValue: '4',
    hosts: [{ id: 'host', name: 'Desktop', value: '10', online: true }],
    agents: [{ id: 'codex', name: 'Codex', value: '4' }] });
  const hostRow = () => state.optionLabel('host', false);
  const agentRow = () => state.optionLabel('codex', true);
  assert.equal(hostRow(), 'Desktop, 10, Online');
  assert.equal(agentRow(), 'Codex, 4');
  state.hosts = [{ id: 'host', name: 'Workstation', value: '20', online: false }];
  state.agents = [{ id: 'codex', name: 'Codex', value: '$0.20' }];
  state.allHostsValue = '20';
  state.allAgentsValue = '$0.20';
  state.scope = 'kettu';
  assert.equal(hostRow(), 'Workstation, 20, Offline');
  assert.equal(agentRow(), 'Codex, $0.20');
  assert.equal(state.optionLabel('', false), 'All computers, 20');
  assert.equal(state.optionLabel('', true), 'All agents, $0.20');
  assert.equal(state.segmentTitle('requests'), 'Turns');
  state.language = 'zh-CN';
  assert.equal(state.segmentTitle('requests'), '轮次');
});

test('date fields read the latest selected endpoints when their text updates', () => {
  const body = method('DateField').body;
  const start = body.indexOf('Text((end');
  assert.ok(start >= 0);
  const expression = delimited(body, start + 4, '(', ')');
  const text = new Function('end', 'return ' + expression);
  const state = { start: 1, end: 2, date: value => String(value) };
  const startField = () => text.call(state, false);
  const endField = () => text.call(state, true);
  assert.equal(startField(), '1');
  assert.equal(endField(), '2');
  Object.assign(state, { start: 3, end: 6 });
  assert.equal(startField(), '3');
  assert.equal(endField(), '6');
});
