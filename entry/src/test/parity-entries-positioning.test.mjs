import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { fixture, screen, rawSession, human, agent, visible, click, settle, deferred } from './parity/entries-fixture.mjs';
import { paint } from './parity/transcript-fixture.mjs';
import { transcriptPosition } from './parity/transcript-position.mjs';

const detailSource = readFileSync(new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url), 'utf8');
const propWatches = [...detailSource.matchAll(/@Prop\s+@Watch\('([^']+)'\)\s+(\w+):/g)];
const outline = [
  { pos: 2, entryId: 'old', text: 'Old prompt' },
  { pos: 45, entryId: 'near', text: 'Near prompt' },
  { pos: 55, entryId: 'loaded', text: 'Loaded prompt' },
];

async function historyFixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const history = Array.from({ length: 70 }, (_, pos) => agent(`a-${pos}`, `A reply ${pos}`));
  for (const row of outline) history[row.pos] = human(row.entryId, row.text);
  const other = Array.from({ length: 20 }, (_, pos) => human(`b-${pos}`, `B message ${pos}`));
  other[1] = human('loaded', 'B decoy loaded prompt');
  other[17] = human('old', 'B decoy old prompt');
  const snapshots = {
    S: { session: rawSession({ title: 'Session A' }), entries: history.slice(50), seq: 0, older: 50 },
    B: { session: rawSession({ id: 'B', title: 'Session B' }), entries: other, seq: 0 },
  };
  const f = fixture(t, { session: snapshots.S.session, entries: snapshots.S.entries, thread: { older: 50 } });
  const failures = [], receipts = new Map();
  f.page = params => {
    assert.equal(params.sessionId, 'S');
    assert.ok(Number.isInteger(params.before) && params.before > 0 && params.before <= history.length);
    assert.ok(Object.keys(params).every(key => ['sessionId', 'before', 'from'].includes(key)));
    let start = Math.max(0, params.before - 20);
    if (params.from !== undefined) {
      assert.ok(Number.isInteger(params.from) && params.from >= 0 && params.from < params.before);
      start = outline.filter(row => row.pos <= params.from).at(-1)?.pos ?? 0;
    }
    return { entries: history.slice(start, params.before), ...(start > 0 ? { older: start } : {}) };
  };
  f.replies.set('sessions.open', request => structuredClone(snapshots[request.params.sessionId]));
  f.replies.set('sessions.snapshot', request => structuredClone(snapshots[request.params.sessionId]));
  f.replies.set('sessions.list', () => Object.values(snapshots).map(snapshot => snapshot.session));
  f.replies.set('sessions.outline', () => ({ entries: outline }));
  f.replies.set('sessions.outlineTitles', () => ({ titles: [] }));
  f.replies.set('sessions.page', request => f.page(request.params));
  f.replies.set('sessions.find', request => ({ matches: outline.filter(row =>
    row.text.toLowerCase().includes(request.params.query.toLowerCase())).map(row =>
    ({ entryId: row.entryId, pos: row.pos, role: 'user' })), capped: false }));
  const client = new HostSessions('H', 'Desktop H', async json => {
    const request = JSON.parse(json);
    f.calls.push({ hostId: 'H', ...request });
    try {
      const result = f.replies.has(request.method) ? await f.replies.get(request.method)(request, 'H') : null;
      const receipt = { type: 'response', id: request.id, result };
      receipts.set(request.id, receipt);
      client.receive(receipt);
    } catch (error) {
      if (error instanceof assert.AssertionError) failures.push(error);
      throw error;
    }
  }, update => f.store.receiveUpdate('H', update));
  f.clients.get('H').close();
  f.clients.set('H', client); f.store.clients.set('H', client); f.wire = client.wire;
  client.wire.identify('Desktop H', 'phone', false);
  await client.call(client.wire.listSessions());
  for (const request of client.wire.openSession('S')) await client.call(request);
  f.calls.length = 0;
  f.client = client;
  f.replay = request => {
    const receipt = receipts.get(request.id);
    assert.ok(receipt, 'only an actual host response can be replayed');
    client.receive(structuredClone(receipt));
  };
  t.after(() => { if (failures.length) throw failures[0]; });
  return f;
}

function mounted(t, f, sessionId = 'H/S', searchEntryId = 'loaded') {
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId, searchEntryId });
  const position = transcriptPosition(t, ui);
  // ArkUI delivers changes to these real @Prop/@Watch declarations when a split
  // detail pane is reused. Run the declared lifecycle, never a test scroll target.
  function props(values) {
    const changed = new Set(Object.keys(values).filter(key => ui.instance[key] !== values[key]));
    Object.assign(ui.instance, values);
    for (const [_, handler, property] of propWatches) if (changed.has(property)) ui.instance[handler]();
    position.layout();
  }
  async function advance(ms = 500) {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) await position.advance(Math.min(50, ms - elapsed));
  }
  async function show(sessionId, target) {
    await f.store.openSession(sessionId);
    props({ sessionId, searchEntryId: target });
    await advance();
    position.assertAt(target);
  }
  return { ui, position, props, advance, show };
}

async function tapBeforeMount(t, f) {
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: 390 }, { shallow: true });
  const home = root.nodes().find(node => node.type === 'HomeSessionsTab');
  assert.ok(home, 'the session list is rendered before its destination page');
  const list = await screen(t, 'HomeSessionsTab', home.args[0]);
  list.instance.aboutToAppear?.();
  await settle(); list.refresh();
  await click(list, 'Session A');
  assert.equal(root.instance.overlayRoute, 'session');
  assert.equal(f.rpc('sessions.open').length, 1, 'tapping starts the host read before mounting the detail');
}

// a1961418 SessionScreen cancels scrub/reveal on a new model; page reads retain
// their original session. The same native pane is reused for A -> B -> A.
for (const late of ['open', 'page', 'find', 'prefetch']) for (const completesOn of ['B', 'returned A']) {
  test(`R04 delayed ${late} completes on ${completesOn} and preserves A/B native positions`, async t => {
    const f = await historyFixture(t), pending = deferred();
    const method = late === 'page' ? 'sessions.page' : late === 'find' ? 'sessions.find' : 'sessions.open';
    const ordinary = f.replies.get(method);
    let first;
    f.replies.set(method, request => {
      if (request.params.sessionId === 'S' && !first) { first = request; return pending.promise; }
      return ordinary(request);
    });
    let pane;
    if (late === 'open' || late === 'prefetch') {
      f.store.closeSession();
      if (late === 'prefetch') await tapBeforeMount(t, f);
      else void f.store.openSession('H/S');
      if (late === 'open') pane = mounted(t, f, 'H/S', 'a-52');
    } else {
      pane = mounted(t, f);
      await pane.advance();
      pane.position.assertAt('loaded');
      if (late === 'page') await click(pane.ui, 'Load older messages');
      else {
        await click(pane.ui, 'Session A');
        await click(pane.ui, 'Find in session');
        const input = pane.ui.nodes().find(node => node.type === 'TextInput' && node.args[0]?.placeholder === 'Find in session');
        assert.ok(input, 'find input is materialized');
        input.attrs.onChange('old');
        await pane.advance(250);
      }
    }
    await settle();
    assert.ok(first, `${method} is in flight for A`);
    assert.equal(first.params.sessionId, 'S');
    if (late === 'find') assert.deepEqual(first.params, { sessionId: 'S', query: 'old' });
    if (late === 'page') assert.deepEqual(first.params, { sessionId: 'S', before: 50 });
    await f.store.openSession('H/B');
    if (!pane) pane = mounted(t, f, 'H/B', 'b-4');
    else pane.props({ sessionId: 'H/B', searchEntryId: 'b-4' });
    await pane.advance();
    pane.position.assertAt('b-4');
    for (const id of ['old', 'loaded']) {
      visible(pane.ui, `B decoy ${id} prompt`);
      assert.equal(pane.position.entry(id).visible, false, `B's ${id} decoy is outside the current viewport`);
      assert.notEqual(pane.position.entry(id).top, pane.position.entry('b-4').top);
    }
    if (completesOn === 'returned A') await pane.show('H/S', 'loaded');
    const target = completesOn === 'B' ? 'b-4' : 'loaded';
    const viewportTop = pane.position.entry(target).viewportTop;
    pending.resolve(ordinary(first));
    await pane.advance();
    assert.equal(f.store.activeSessionId, completesOn === 'B' ? 'H/B' : 'H/S');
    pane.position.assertAt(target, viewportTop);
    if (completesOn === 'B') for (const id of ['old', 'loaded']) {
      assert.equal(pane.position.entry(id).visible, false, `late A work cannot reveal B's ${id} decoy`);
      const row = pane.ui.nodes().find(node => node.type === 'ThreadEntryView' &&
        node.args[0].row.entries.some(entry => entry.id === id));
      assert.notEqual(row.args[0].searchTarget, true, `late A work cannot select B's ${id} decoy`);
      assert.throws(() => pane.position.assertHighlighted(id, id), assert.AssertionError);
    }
    if (completesOn === 'B') await pane.show('H/S', 'loaded');
    assert.equal(f.store.activeThread.sessionId, 'H/S');
    visible(pane.ui, 'Loaded prompt');
    pane.position.assertAt('loaded');
  });
}

async function showOutline(pane) {
  const { ui, position } = pane;
  const scroll = ui.nodes().find(node => node.type === 'Scroll' && node.args[0] === ui.instance.scroller);
  assert.equal(typeof scroll?.attrs.onDidScroll, 'function', 'the transcript exposes its native scroll callback');
  scroll.attrs.onTouch?.({ type: 'Down' });
  scroll.attrs.onScrollStart?.();
  position.setOffset(position.offset + 6);
  scroll.attrs.onDidScroll(0, 6, 'Scroll');
  await pane.advance(10);
  scroll.attrs.onDidScroll(0, 0, 'Idle');
  scroll.attrs.onScrollStop?.();
  await pane.advance(10);
}

// a1961418 ThreadOutlineBarLayout has maxStep=44 and a padded central hit strip.
// All these drags start while reading the last turn, whose thumb is on the last
// tick. Native input contains coordinates only, never a destination entry id.
async function outlineDrag(pane) {
  const { ui, position } = pane;
  const control = ui.find('Your messages');
  assert.ok(control, 'R12 renders the outline scrollbar control Your messages');
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  let gesture, strip, scope;
  // The accessibility area and the gesture strip are siblings in iOS. Walk
  // their enclosing native tree instead of delivering input to the label.
  for (scope = control.parent; scope; scope = scope.parent) {
    const nodes = descendants(scope);
    const pans = nodes.filter(node => node.type === 'PanGesture' &&
      typeof node.attrs.onActionUpdate === 'function' && typeof node.attrs.onActionEnd === 'function');
    const strips = nodes.filter(node => ['gesture', 'parallelGesture', 'priorityGesture'].some(key => node.attrs?.[key]));
    if (pans.length === 1 && strips.length === 1) { [gesture] = pans; [strip] = strips; break; }
  }
  assert.ok(gesture && strip, 'outline scrollbar exposes a native gesture strip with drag update/end handlers');
  for (let node = strip; node?.attrs; node = node.parent) {
    assert.notEqual(node.attrs.enabled, false, 'outline drag recipient is enabled');
    assert.notEqual(node.attrs.hitTestBehavior, 'None', 'outline drag recipient accepts native hits');
    assert.notEqual(node.attrs.opacity, 0, 'outline drag recipient is shown after scrolling');
    assert.ok(!['Hidden', 'None'].includes(node.attrs.visibility), 'outline drag recipient is visible');
  }
  const height = position.viewportHeight;
  assert.equal(height, 360, 'this fixture calibrates the three-tick 360vp outline');
  assert.ok(position.entry('loaded').viewportTop <= 24, 'the current reading line is in the last turn, placing its thumb at 224vp');
  const viewport = { width: 390, height, position: { x: 0, y: 0 }, globalPosition: { x: 0, y: 80 } };
  scope.attrs?.onAreaChange?.({ ...viewport, height: 0 }, viewport);
  const width = typeof strip.attrs.width === 'number' ? strip.attrs.width : viewport.width;
  const stripHeight = typeof strip.attrs.height === 'number' ? strip.attrs.height : height;
  const origin = { x: strip.attrs.position?.x ?? 0, y: strip.attrs.position?.y ?? 0 };
  const area = { width, height: stripHeight, position: origin,
    globalPosition: { x: origin.x, y: origin.y + 80 } };
  strip.attrs.onAreaChange?.({ ...area, height: 0 }, area);
  const targetY = index => [136, 180, 224][index];
  let y = targetY(2);
  const start = y;
  const nativeEvent = () => {
    assert.ok(y >= 112 && y <= 248, 'pointer stays inside the baseline interactive strip');
    assert.ok(380 >= origin.x && 380 <= origin.x + width && y >= origin.y && y <= origin.y + stripHeight,
      'pointer hits the rendered gesture recipient');
    return { offsetX: 0, offsetY: y - start, velocityX: 0, velocityY: 0,
      fingerList: [{ id: 1, localX: 380 - origin.x, localY: y - origin.y, globalX: 380, globalY: y + 80 }],
      target: { area }, timestamp: Date.now() };
  };
  gesture.attrs.onActionStart?.(nativeEvent());
  return {
    async move(index) {
      // Moving away and back also crosses the grab threshold when choosing the
      // current thumb's own tick, without selecting another message first.
      if (targetY(index) === start) {
        y = start - 10;
        gesture.attrs.onActionUpdate(nativeEvent());
        await pane.advance(10);
      }
      y = targetY(index);
      gesture.attrs.onActionUpdate(nativeEvent());
      await pane.advance(50);
    },
    async drop() {
      gesture.attrs.onActionEnd(nativeEvent());
      await pane.advance(100);
    },
  };
}

for (const index of [0, 2]) test(`R12 outline drag previews ${index === 0 ? 'unloaded' : 'materialized'} message without paging`, async t => {
  const f = await historyFixture(t), pane = mounted(t, f, 'H/S', 'a-60');
  await pane.advance();
  await showOutline(pane);
  const drag = await outlineDrag(pane);
  const before = pane.position.offset;
  await drag.move(0);
  if (index === 2) await drag.move(2);
  visible(pane.ui, outline[index].text);
  assert.equal(f.rpc('sessions.page').length, 0, 'drag preview reads only materialized history');
  if (index === 0) {
    assert.equal(pane.position.entry('old'), undefined);
    assert.equal(pane.position.offset, before);
  } else pane.position.assertAt('loaded');
});

test('R12 dropping on an unloaded outline message requests its turn position and scrolls the rendered row', async t => {
  const f = await historyFixture(t), pane = mounted(t, f);
  await pane.advance();
  await showOutline(pane);
  const drag = await outlineDrag(pane);
  await drag.move(0);
  assert.equal(f.rpc('sessions.page').length, 0);
  await drag.drop();
  await pane.advance(600);
  assert.deepEqual(f.rpc('sessions.page').map(call => ({ hostId: call.hostId, params: call.params })),
    [{ hostId: 'H', params: { sessionId: 'S', before: 50, from: 2 } }]);
  visible(pane.ui, 'Old prompt');
  pane.position.assertAt('old');
  assert.notEqual(pane.position.entry('near').viewportTop, pane.position.entry('old').viewportTop);
});

for (const index of [1, 2]) test(`R12 later ${index === 1 ? 'unloaded' : 'materialized'} outline target wins over delayed first page and replay`, async t => {
  const f = await historyFixture(t), pending = deferred();
  let first;
  f.replies.set('sessions.page', request => {
    if (!first) { first = request; return pending.promise; }
    return f.page(request.params);
  });
  const pane = mounted(t, f);
  await pane.advance();
  await showOutline(pane);
  const initial = await outlineDrag(pane);
  await initial.move(0);
  await initial.drop();
  assert.ok(first, 'first drop starts its position page');
  assert.deepEqual(first.params, { sessionId: 'S', before: 50, from: 2 });
  // The strip is still visible. Only the newer outline drag may cancel the
  // first reveal; a second transcript scroll here would mask that regression.
  const newer = await outlineDrag(pane);
  await newer.move(index);
  await newer.drop();
  // iOS waits briefly for a page. A cancelled read may be fetched again by a
  // newer reveal, so only the eventual rendered target constrains that race.
  if (index === 2) {
    await pane.advance(1200);
    pane.position.assertAt('loaded');
  }
  pending.resolve(f.page(first.params));
  await pane.advance(700);
  const target = outline[index].entryId;
  pane.position.assertAt(target);
  const viewportTop = pane.position.entry(target).viewportTop;
  f.replay(first);
  await pane.advance(500);
  pane.position.assertAt(target, viewportTop);
});

test('R04/R12 positioning fixture uses actual position pages and oldest-first find responses', async t => {
  const f = await historyFixture(t);
  const found = await f.client.call(f.wire.request('sessions.find', { sessionId: 'S', query: 'prompt' }));
  assert.deepEqual(found.result, { matches: outline.map(row => ({ entryId: row.entryId, pos: row.pos, role: 'user' })), capped: false });
  const firstDrop = f.page({ sessionId: 'S', before: 50, from: 2 });
  assert.equal(firstDrop.older, 2);
  assert.equal(firstDrop.entries[0].id, 'old');
  assert.equal(firstDrop.entries[43].id, 'near', 'the first position page contains the newer unloaded target');
  assert.equal(firstDrop.entries.length, 48);
  const request = f.wire.request('sessions.page', { sessionId: 'S', before: 50, from: 45 });
  const update = await f.client.call(request);
  assert.equal(update.error, undefined);
  assert.equal(f.store.activeThread.entries[0].id, 'near');
  assert.equal(f.store.activeThread.older, 45);
  assert.equal(f.store.activeThread.entries.length, 25);
  const pane = mounted(t, f, 'H/S', 'near');
  await pane.advance();
  pane.position.assertAt('near');
  assert.throws(() => pane.position.assertAt('loaded'), assert.AssertionError);
  assert.equal(pane.position.entry('old'), undefined);
});

test('R12 native gesture adapter starts at the current thumb and hits the sibling strip at each tick', async () => {
  for (const index of [0, 1, 2]) {
    const events = [], scrollEvents = [], scroller = {};
    const root = { children: [], attrs: { opacity: 0 } };
    const control = { parent: root, children: [], attrs: { hitTestBehavior: 'None' } };
    const strip = { parent: root, children: [], attrs: {
      gesture: {}, width: 36, height: 136, position: { x: 354, y: 112 },
    } };
    const gesture = { type: 'PanGesture', parent: root, children: [], attrs: {
      onActionStart: event => events.push(['start', event]),
      onActionUpdate: event => events.push(['move', event]),
      onActionEnd: event => events.push(['end', event]),
    } };
    const scroll = { type: 'Scroll', args: [scroller], attrs: { onDidScroll(_x, _y, state) {
      scrollEvents.push(state);
      if (state === 'Scroll') root.attrs.opacity = 1;
    } } };
    root.children = [strip, gesture, control];
    const pane = { ui: { instance: { scroller }, find: label => label === 'Your messages' ? control : undefined,
      nodes: () => [scroll, root, ...root.children] }, position: { viewportHeight: 360, offset: 0,
      setOffset(value) { this.offset = value; }, entry: () => ({ viewportTop: 16 }) }, advance: async () => {} };
    await showOutline(pane);
    const drag = await outlineDrag(pane);
    await drag.move(index);
    await drag.drop();
    assert.deepEqual(scrollEvents, ['Scroll', 'Idle']);
    assert.equal(events[0][1].fingerList[0].globalY, 80 + 224, 'the initial pointer is on the current thumb');
    assert.ok(events.some(([kind, event]) => kind === 'move' && Math.abs(event.offsetY) > 4),
      'every selection crosses the drag threshold');
    const end = events.at(-1)[1];
    assert.equal(end.fingerList[0].globalY, 80 + [136, 180, 224][index]);
    assert.equal(end.fingerList[0].localY, [24, 68, 112][index], 'local coordinates belong to the gesture strip');
    assert.deepEqual(end.fingerList, events.at(-2)[1].fingerList);
    await outlineDrag(pane);
    assert.deepEqual(scrollEvents, ['Scroll', 'Idle'], 'a second grab does not scroll the transcript');
    strip.attrs.hitTestBehavior = 'None';
    await assert.rejects(outlineDrag(pane), /recipient accepts native hits/);
  }
});
