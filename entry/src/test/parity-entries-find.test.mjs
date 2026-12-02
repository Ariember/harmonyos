import test from 'node:test';
import assert from 'node:assert/strict';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { paint, tool } from './parity/transcript-fixture.mjs';
import { transcriptPosition } from './parity/transcript-position.mjs';
import { fixture, visible, absent, click, settle, deferred, rawSession, human, agent } from './parity/entries-fixture.mjs';

// Leave real rendered messages above and below both matches so either can align in the viewport.
const leading = Array.from({ length: 3 }, (_, index) => human(`leading-${index}`, `Earlier message ${index}`));
const trailing = Array.from({ length: 4 }, (_, index) => human(`trailing-${index}`, `Later message ${index}`));
const messages = [...leading, human('first', 'Alpha link from the user.'), agent('middle', 'Unrelated response.'),
  human('between', 'Please continue.'), agent('between-reply', 'Continuing.'),
  agent('last', 'The agent also found ALPHA and LINK.'), ...trailing];
const matches = [{ entryId: 'first', pos: 3, role: 'user' }, { entryId: 'last', pos: 7, role: 'agent' }];
const result = (items = matches, extra = {}) => ({ matches: items, capped: false, ...extra });

async function findFixture(t, { entries = messages, thread = {}, hostId = 'H', searchEntryId = '' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const f = fixture(t, { entries, thread });
  if (hostId === 'H2') f.addHost('H2');
  f.find = () => ({ result: result() });
  const client = new HostSessions(hostId, `Desktop ${hostId}`, async json => {
    const request = JSON.parse(json);
    f.calls.push({ hostId, ...request });
    const answer = request.method === 'sessions.find' ? await f.find(request) : {
      result: f.replies.has(request.method) ? await f.replies.get(request.method)(request, hostId) :
        ['sessions.open', 'sessions.snapshot'].includes(request.method)
          ? { session: rawSession(), entries, seq: 0, ...thread } : null,
    };
    client.receive({ type: answer.error ? 'error' : 'response', id: request.id, ...answer });
  }, update => f.store.receiveUpdate(hostId, update));
  f.clients.get(hostId).close();
  f.clients.set(hostId, client); f.store.clients.set(hostId, client);
  client.wire.identify(`Desktop ${hostId}`, 'phone', false);
  for (const request of client.wire.openSession('S')) await client.call(request);
  f.store.closeSession();
  await f.store.openSession(`${hostId}/S`);
  f.client = client;
  f.id = `${hostId}/S`;
  f.ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id, searchEntryId });
  f.position = transcriptPosition(t, f.ui);
  f.advance = async ms => {
    for (let elapsed = 0; elapsed < ms;) {
      const step = Math.min(10, ms - elapsed);
      await f.position.advance(step);
      elapsed += step;
    }
  };
  await f.advance(20);
  f.position.scrolls.length = 0;
  return f;
}

function input(ui) {
  const node = ui.nodes().find(node => node.type === 'TextInput' && node.args[0]?.placeholder === 'Find in session');
  assert.ok(node, 'the rendered Find text input');
  return node;
}

async function openFind(f, source = 'title') {
  await click(f.ui, source === 'title' ? 'Search repair' : 'Side panel');
  await click(f.ui, 'Find in session');
  input(f.ui);
}

async function typeQuery(f, query) {
  const field = input(f.ui);
  assert.equal(typeof field.attrs.onChange, 'function');
  field.attrs.onChange(query); await settle(); f.ui.refresh();
}

function enabled(ui, label) {
  let node = ui.find(label); assert.ok(node, `Expected ${label}`);
  for (; node?.attrs; node = node.parent) if (node.attrs.enabled === false) return false;
  return true;
}

function entryNodes(f, id) {
  const row = f.ui.nodes().find(node => node.type === 'ThreadEntryView' && node.args[0].row.entries.some(entry => entry.id === id));
  assert.ok(row, `The visible transcript renders entry ${id}`);
  const flatten = node => node.children.flatMap(child => [child, ...flatten(child)]);
  return [row, ...flatten(row)];
}

function highlightColors(f, id, word) {
  return entryNodes(f, id).filter(node => ['Span', 'Text'].includes(node.type) &&
    typeof node.args[0] === 'string' && node.args[0].trim().toLowerCase() === word.toLowerCase())
    .flatMap(node => [node.attrs.textBackgroundStyle?.color, node.attrs.backgroundColor])
    .filter(color => color !== undefined && !['Transparent', '#00000000'].includes(color));
}

function selected(f, id) {
  f.position.assertAt(id);
  assert.ok(highlightColors(f, id, 'alpha').length > 0, `The alpha span in ${id} is highlighted`);
  assert.ok(highlightColors(f, id, 'link').length > 0, `The link span in ${id} is highlighted`);
}

function findCalls(f) { return f.rpc('sessions.find').map(({ hostId, params }) => ({ hostId, params })); }

for (const source of ['title', 'panel']) for (const hostId of ['H', 'H2']) {
  test(`R13 ${source} on ${hostId}/S trims and debounces the real find request`, async t => {
    const f = await findFixture(t, { hostId }); await openFind(f, source);
    await typeQuery(f, ' \tALPHA link\n');
    await f.advance(249); assert.deepEqual(findCalls(f), []);
    await f.advance(1);
    assert.deepEqual(findCalls(f), [{ hostId, params: { sessionId: 'S', query: 'ALPHA link' } }]);
    await f.advance(500); visible(f.ui, '2 / 2'); selected(f, 'last');
    assert.equal(enabled(f.ui, 'Earlier match'), true); assert.equal(enabled(f.ui, 'Later match'), false);
  });
}

test('R13 exactly two characters start a debounced search and highlight the matching substring', async t => {
  const f = await findFixture(t);
  await openFind(f); await typeQuery(f, 'al');
  await f.advance(249); assert.deepEqual(findCalls(f), []);
  await f.advance(1);
  assert.deepEqual(findCalls(f), [{ hostId: 'H', params: { sessionId: 'S', query: 'al' } }]);
  await f.advance(500); visible(f.ui, '2 / 2'); f.position.assertAt('last');
  assert.ok(highlightColors(f, 'last', 'al').length > 0);
});

test('R13 a successful empty result displays zero, stays editable and does not substitute loaded matches', async t => {
  const f = await findFixture(t);
  f.find = () => ({ result: result([]) });
  await openFind(f); await typeQuery(f, 'alpha link');
  const offset = f.position.offset;
  await f.advance(750);
  visible(f.ui, '0');
  assert.equal(enabled(f.ui, 'Earlier match'), false); assert.equal(enabled(f.ui, 'Later match'), false);
  assert.equal(f.position.offset, offset);
  assert.equal(f.rpc('sessions.page').length, 0);
  f.find = () => ({ result: result() });
  await typeQuery(f, 'ALPHA LINK'); await f.advance(750);
  visible(f.ui, '2 / 2'); selected(f, 'last');
});

for (const submit of [false, true]) for (const capped of [false, true]) {
  test(`R13 deduplicated oldest-first results capped=${capped} earlier via ${submit ? 'Search submit' : 'button'}`, async t => {
    const f = await findFixture(t);
    f.find = () => ({ result: result([matches[0], matches[0], matches[1]],
      { capped, ...(capped ? { indexing: { done: 1, total: 3 } } : {}) }) });
    await openFind(f); await typeQuery(f, 'alpha link'); await f.advance(750);
    visible(f.ui, '2 / 2'); selected(f, 'last');
    const offset = f.position.offset;
    await click(f.ui, 'Later match'); await f.advance(500);
    assert.equal(f.position.offset, offset, 'disabled newer button does not move past the newest hit');
    if (submit) {
      const field = input(f.ui); assert.equal(typeof field.attrs.onSubmit, 'function');
      field.attrs.onSubmit(); await settle(); f.ui.refresh();
    } else await click(f.ui, 'Earlier match');
    await f.advance(500); visible(f.ui, '1 / 2'); selected(f, 'first');
    assert.equal(enabled(f.ui, 'Earlier match'), false); assert.equal(enabled(f.ui, 'Later match'), true);
    const oldestOffset = f.position.offset;
    await click(f.ui, 'Earlier match'); await f.advance(500);
    assert.equal(f.position.offset, oldestOffset, 'disabled earlier button does not move past the oldest hit');
    await click(f.ui, 'Later match'); await f.advance(500); visible(f.ui, '2 / 2'); selected(f, 'last');
    assert.equal(findCalls(f).length, 1, 'moving between matches uses the existing result');
  });
}

test('R13 Earlier and Later move the active background between user and agent matches', async t => {
  const f = await findFixture(t);
  await openFind(f); await typeQuery(f, 'alpha link'); await f.advance(750);
  visible(f.ui, '2 / 2'); selected(f, 'last');
  const styles = id => ['alpha', 'link'].map(word => {
    const colors = highlightColors(f, id, word);
    assert.ok(colors.length > 0, `${id} visibly marks ${word}`);
    return structuredClone(colors);
  });
  const current = styles('last');
  const other = styles('first');
  assert.notDeepEqual(current, other, 'the active match must look different from other matches');
  await click(f.ui, 'Earlier match'); await f.advance(500);
  visible(f.ui, '1 / 2'); selected(f, 'first');
  assert.deepEqual(styles('first'), current, 'the user match gains the active background');
  assert.deepEqual(styles('last'), other, 'the agent match loses the active background');
  await click(f.ui, 'Later match'); await f.advance(500);
  visible(f.ui, '2 / 2'); selected(f, 'last');
  assert.deepEqual(styles('first'), other);
  assert.deepEqual(styles('last'), current);
});

for (const query of ['', 'a', ' \ta\n']) test(`R13 short query ${JSON.stringify(query)} clears results and highlighting`, async t => {
  const f = await findFixture(t); await openFind(f);
  await typeQuery(f, 'alpha link'); await f.advance(750); visible(f.ui, '2 / 2'); selected(f, 'last');
  await typeQuery(f, query); await f.advance(500);
  absent(f.ui, '2 / 2');
  // FindBar trims spaces for its badge. SessionFinder also trims newlines for the request.
  if (query === ' \ta\n') visible(f.ui, '0');
  else absent(f.ui, '0');
  assert.equal(enabled(f.ui, 'Earlier match'), false); assert.equal(enabled(f.ui, 'Later match'), false);
  assert.deepEqual(highlightColors(f, 'first', 'alpha'), []); assert.deepEqual(highlightColors(f, 'last', 'link'), []);
  assert.equal(findCalls(f).length, 1);
});

test('R13 replacing a query cancels its pending debounce', async t => {
  const f = await findFixture(t); await openFind(f);
  await typeQuery(f, 'alpha'); await f.advance(200);
  await typeQuery(f, 'alpha link'); await f.advance(249); assert.deepEqual(findCalls(f), []);
  await f.advance(1);
  assert.deepEqual(findCalls(f), [{ hostId: 'H', params: { sessionId: 'S', query: 'alpha link' } }]);
  await f.advance(500); selected(f, 'last');
});

for (const phase of ['debounce', 'response']) test(`R13 Close during ${phase} cancels late search UI`, async t => {
  const f = await findFixture(t); const pending = deferred();
  f.find = () => pending.promise;
  await openFind(f); await typeQuery(f, 'alpha link'); await f.advance(phase === 'debounce' ? 200 : 250);
  await click(f.ui, 'Close'); visible(f.ui, 'Search repair');
  assert.ok(!f.ui.nodes().some(node => node.type === 'TextInput' && node.args[0]?.placeholder === 'Find in session'));
  const offset = f.position.offset;
  pending.resolve({ result: result() }); await f.advance(750);
  assert.equal(findCalls(f).length, phase === 'debounce' ? 0 : 1);
  assert.equal(f.position.offset, offset); absent(f.ui, '2 / 2');
  assert.deepEqual(highlightColors(f, 'first', 'alpha'), []);
});

test('R13 Close clears active and other marks, restores the header and reopens an empty Find bar', async t => {
  const f = await findFixture(t);
  await openFind(f); await typeQuery(f, 'alpha link'); await f.advance(750); selected(f, 'last');
  assert.ok(highlightColors(f, 'first', 'alpha').length > 0);
  await click(f.ui, 'Close'); await f.advance(500);
  visible(f.ui, 'Search repair'); absent(f.ui, '2 / 2');
  assert.ok(!f.ui.nodes().some(node => node.type === 'TextInput' && node.args[0]?.placeholder === 'Find in session'));
  for (const id of ['first', 'last']) for (const word of ['alpha', 'link']) assert.deepEqual(highlightColors(f, id, word), []);
  await openFind(f); await f.advance(500);
  assert.equal(input(f.ui).args[0].text ?? '', '');
  absent(f.ui, '2 / 2'); absent(f.ui, '0');
  assert.equal(findCalls(f).length, 1);
});

test('R13 a replaced query cannot regain selection after its delayed response', async t => {
  const f = await findFixture(t); const pending = deferred();
  f.find = request => request.params.query === 'alpha' ? pending.promise : { result: result([matches[0]]) };
  await openFind(f); await typeQuery(f, 'alpha'); await f.advance(250);
  await typeQuery(f, 'alpha link'); await f.advance(750); visible(f.ui, '1 / 1'); selected(f, 'first');
  pending.resolve({ result: result([matches[1]]) }); await f.advance(500);
  visible(f.ui, '1 / 1'); selected(f, 'first');
  assert.deepEqual(findCalls(f).map(call => call.params.query), ['alpha', 'alpha link']);
});

test('R13 unloaded earlier match uses its first position before highlighting and scrolling', async t => {
  const f = await findFixture(t, { entries: messages.slice(7), thread: { older: 7 } });
  f.find = () => ({ result: result([matches[0], { ...matches[0], pos: 6 }, matches[1]]) });
  f.replies.set('sessions.page', () => ({ entries: messages.slice(3, 7), older: 3 }));
  await openFind(f); await typeQuery(f, 'alpha link'); await f.advance(750); selected(f, 'last');
  await click(f.ui, 'Earlier match'); await f.advance(750);
  assert.deepEqual(f.rpc('sessions.page').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S', before: 7, from: 3 } }]);
  visible(f.ui, '1 / 2'); selected(f, 'first');
});

const fallbackEntries = [
  ...leading,
  human('first', 'Alpha has LINK'), agent('last', 'link and **alpha**'),
  human('partial-user', 'alpha only'), agent('partial-agent', 'link only'),
  tool({ title: 'alpha link', content: [{ type: 'markdown', markdown: 'alpha link' }] }),
  { id: 'thought', kind: 'thought', markdown: 'alpha link', streaming: false },
  { id: 'notice', kind: 'notice', title: 'alpha link', severity: 'info' },
  ...trailing,
];

for (const code of ['unknown_method', 'internal']) for (const query of ['alpha link', 'ALPHA LINK', 'missing words']) {
  test(`R14 typed ${code} falls back to loaded user text and agent Markdown for ${query}`, async t => {
    const f = await findFixture(t, { entries: fallbackEntries });
    f.find = () => ({ error: { code, message: 'Find unavailable on this host' } });
    await openFind(f); await typeQuery(f, query); await f.advance(750);
    assert.deepEqual(findCalls(f), [{ hostId: 'H', params: { sessionId: 'S', query } }]);
    assert.notEqual(input(f.ui).attrs.enabled, false);
    if (query === 'missing words') {
      visible(f.ui, '0'); assert.equal(enabled(f.ui, 'Earlier match'), false); assert.equal(enabled(f.ui, 'Later match'), false);
      assert.equal(f.position.scrolls.length, 0);
      await typeQuery(f, 'alpha link'); await f.advance(750);
    }
    visible(f.ui, '2 / 2'); selected(f, 'last');
    await click(f.ui, 'Earlier match'); await f.advance(500); visible(f.ui, '1 / 2'); selected(f, 'first');
    assert.equal(f.rpc('sessions.page').length, 0, 'fallback searches only loaded messages');
  });
}

for (const target of ['first', 'last']) test(`R13 find fixture scrolls to ${target} through production searchEntryId lifecycle`, async t => {
  const f = await findFixture(t, { searchEntryId: target });
  await f.advance(500);
  f.position.assertAt(target);
  assert.throws(() => f.position.assertAt(target === 'first' ? 'last' : 'first'), assert.AssertionError);
  assert.deepEqual(highlightColors(f, 'first', 'alpha'), [], 'plain visible text does not satisfy a highlight assertion');
});

test('R13 find fixture reveals an unloaded earlier entry through the production paging lifecycle', async t => {
  const f = await findFixture(t, { entries: messages.slice(7), thread: { older: 7 }, searchEntryId: 'first' });
  f.replies.set('sessions.page', () => ({ entries: messages.slice(3, 7), older: 3 }));
  await f.advance(500);
  assert.deepEqual(f.rpc('sessions.page').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S', before: 7 } }]);
  assert.deepEqual(f.store.activeThread.entries.map(entry => entry.id), messages.slice(3).map(entry => entry.id));
  assert.equal(f.store.activeThread.older, 3);
  f.position.assertAt('first');
  assert.throws(() => f.position.assertAt('last'), assert.AssertionError);
});

test('R13 find fixture observes a native Markdown textBackgroundStyle and rejects plain spans', async t => {
  const f = await findFixture(t, { entries: [...leading, agent('styled', 'Plain alpha and `link`'),
    agent('unmarked', 'link'), ...trailing] });
  assert.ok(highlightColors(f, 'styled', 'link').length > 0, 'native inline-code background calibrates styled-span detection');
  assert.deepEqual(highlightColors(f, 'unmarked', 'link'), [], 'the same word without a native background is unmarked');
  assert.deepEqual(highlightColors(f, 'styled', 'alpha'), []);
  assert.deepEqual(highlightColors(f, 'styled', 'absent'), []);
});

test('R14 find fixture loads both message roles and excluded kinds through the production wire', async t => {
  const f = await findFixture(t, { entries: fallbackEntries });
  assert.deepEqual(f.store.activeThread.entries.map(({ id, kind }) => ({ id, kind })), fallbackEntries.map(({ id, kind }) =>
    ({ id, kind: kind === 'agent' ? 'assistant' : kind })));
  for (const id of ['first', 'last', 'partial-user', 'partial-agent']) assert.ok(entryNodes(f, id).length > 0);
  assert.ok(f.ui.find('Alpha has LINK'));
  assert.ok(f.ui.find('alpha'), 'agent Markdown reaches native spans');
});

test('R14 find fixture decodes actual wire errors as HostCallError and preserves valid result fields', async t => {
  const f = await findFixture(t);
  for (const code of ['unknown_method', 'internal']) {
    f.find = () => ({ error: { code, message: 'Find unavailable', data: { reason: 'Upgrade required' } } });
    await assert.rejects(f.client.call(f.client.wire.request('sessions.find', { sessionId: 'S', query: 'alpha link' })),
      error => error instanceof HostCallError && error.code === code && error.message === 'Upgrade required');
  }
  const expected = result(matches, { capped: true, indexing: { done: 1, total: 4 } });
  f.find = () => ({ result: expected });
  const update = await f.client.call(f.client.wire.request('sessions.find', { sessionId: 'S', query: 'alpha link' }));
  assert.deepEqual(update.result, expected);
});
