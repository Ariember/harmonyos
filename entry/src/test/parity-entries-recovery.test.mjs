import test from 'node:test';
import assert from 'node:assert/strict';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { arkModule } from './parity/arkui.mjs';
import { paint } from './parity/transcript-fixture.mjs';
import { bottomFixture, bottomOrder, releasable, bottomNodes, expectBottom, bottomClick } from './parity/bottom-fixture.mjs';
import { fixture, screen, visible, absent, click, change, settle, deferred,
  LiveSessions, openWire, response, event, patch, rawSession, human, agent } from './parity/entries-fixture.mjs';

const page = (t, f, props = {}) => screen(t, 'SessionDetailPage', { store: f.store, sessionId: f.id, ...props });

for (const result of ['delayed', 'empty', 'failed']) test(`R01 uncached open ${result} and recovery`, async t => {
  const f = fixture(t);
  const pending = deferred();
  f.store.closeSession();
  f.store.threads = {};
  f.replies.set('sessions.open', () => pending.promise);
  const opening = f.store.openSession(f.id);
  const ui = await page(t, f);
  assert.ok(ui.nodes().some(node => node.type === 'LoadingProgress'));
  if (result === 'failed') pending.reject(new Error('Open failed'));
  else pending.resolve({ session: rawSession(), entries: [], seq: 0 });
  await opening; ui.refresh();
  if (result === 'failed') {
    visible(ui, ui.instance.strings.chatFailed);
    f.replies.set('sessions.open', () => ({ session: rawSession(), entries: [], seq: 0 }));
    await click(ui, 'Retry'); await settle(); ui.refresh();
    absent(ui, ui.instance.strings.chatFailed);
  }
  assert.equal(f.store.readySession, f.id);
  assert.equal(f.store.threadError, null);
  assert.ok(ui.nodes().some(node => node.type === 'TextArea'));
  assert.equal(ui.nodes().filter(node => node.type === 'LoadingProgress').length, 0);
});

test('R02 offline saved thread survives and online snapshot replaces it', async t => {
  const f = fixture(t, { signal: 'offline', entries: [agent('cached', 'Saved reply')] });
  f.store.closeSession();
  await f.store.openSession(f.id);
  const ui = await page(t, f);
  visible(ui, 'Saved reply'); visible(ui, 'Desktop H is disconnected');
  assert.equal(f.rpc('sessions.open').length, 0);
  f.store.hosts[0] = { ...f.store.hosts[0], signal: 'connected' }; f.store.syncSelection();
  f.replies.set('sessions.open', () => ({ session: rawSession(), entries: [agent('fresh', 'Fresh reply')], seq: 8 }));
  await f.store.retrySession(f.id); ui.refresh();
  visible(ui, 'Fresh reply'); absent(ui, 'Saved reply');
});

async function observedSession(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const f = fixture(t, { session: { updatedAt: Date.now() }, entries: [agent('initial', 'Initial reply')] });
  f.store.closeSession();
  await settle();
  f.calls.length = 0;
  let watched = false;
  const snapshot = { session: rawSession({ updatedAt: Date.now() }), entries: [agent('initial', 'Initial reply')], seq: 0 };
  f.replies.set('sessions.watch', () => { watched = true; return null; });
  f.replies.set('sessions.unwatch', () => { watched = false; return null; });
  f.replies.set('sessions.open', () => structuredClone(snapshot));
  f.replies.set('sessions.snapshot', () => structuredClone(snapshot));
  return Object.assign(f, {
    append(text) {
      const entry = agent(`reply-${++snapshot.seq}`, text);
      snapshot.entries.push(entry);
      // A host sends patches only while this device owns a watch.
      if (watched) f.patch(snapshot.seq, [{ op: 'entry.add', entry }]);
    },
    async open() {
      // The app shell is initialized by fixture(); each list tap and detail
      // appear/disappear still follows the production navigation callbacks.
      const root = await screen(t, 'Index', { store: f.store, viewportWidth: 390 }, { shallow: true });
      const home = root.nodes().find(node => node.type === 'HomeSessionsTab');
      assert.ok(home, 'the session list is the navigation entry');
      const list = paint(t, 'HomeSessionsTab', home.args[0]);
      await list.click('Search repair');
      list.unmount();
      root.refresh();
      const route = root.nodes().find(node => node.type === 'SessionDetailPage');
      assert.ok(route, 'the list tap opens the production detail route');
      assert.equal(route.args[0].sessionId, f.id);
      const ui = paint(t, 'SessionDetailPage', route.args[0]);
      await ui.settle();
      visible(ui, 'Initial reply');
      return Object.assign(ui, {
        async close() {
          await ui.click('Back');
          ui.unmount();
          root.refresh();
          assert.equal(root.instance.overlayRoute, 'none');
        },
      });
    },
  });
}

test('R03 each observer enters and leaves its production lifecycle exactly once', async t => {
  const prototype = arkModule('pages/SessionDetailPage.ets').SessionDetailPage.View.prototype;
  const appear = t.mock.method(prototype, 'aboutToAppear');
  const disappear = t.mock.method(prototype, 'aboutToDisappear');
  const f = await observedSession(t);
  const first = await f.open();
  const second = await f.open();
  assert.deepEqual(appear.mock.calls.map(call => call.this), [first.instance, second.instance]);
  f.append('Both observers receive this');
  await first.settle();
  await second.settle();
  visible(first, 'Both observers receive this');
  visible(second, 'Both observers receive this');
  assert.equal(appear.mock.callCount(), 2, 'a rerender must not register another observer');
  await first.close();
  assert.deepEqual(disappear.mock.calls.map(call => call.this), [first.instance]);
  await second.close();
  first.unmount();
  second.unmount();
  assert.deepEqual(disappear.mock.calls.map(call => call.this), [first.instance, second.instance]);
});

for (const firstClosed of [0, 1]) {
  for (const result of ['watch ownership', 'remaining patch', 'last release', 'recent reopen', 'fresh reopen']) {
    test(`R03 ${result} when observer ${firstClosed + 1} closes first`, async t => {
      const f = await observedSession(t);
      const observers = [await f.open(), await f.open()];
      assert.notEqual(observers[0].instance, observers[1].instance);
      assert.deepEqual(f.rpc('sessions.watch').map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
      await observers[firstClosed].close();
      const remaining = observers[1 - firstClosed];
      if (result === 'watch ownership') {
        assert.equal(f.rpc('sessions.unwatch').length, 0, 'one remaining screen still owns its watch');
        assert.deepEqual(f.rpc('sessions.show').at(-1).params, { sessionIds: ['S'] });
      } else if (result === 'remaining patch') {
        f.append('Still observed');
        await remaining.settle();
        visible(remaining, 'Still observed');
        assert.equal(remaining.texts().filter(text => text === 'Still observed').length, 1);
      } else {
        await remaining.close();
        assert.deepEqual(f.rpc('sessions.show').at(-1).params, { sessionIds: [] });
        if (result === 'last release') {
          // iOS SessionScreens keeps an off-screen watch for 300 seconds.
          assert.equal(f.rpc('sessions.unwatch').length, 0, 'the recently closed session remains watched');
          t.mock.timers.tick(300000);
          await settle();
          assert.deepEqual(f.rpc('sessions.unwatch').map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
        } else {
          if (result === 'fresh reopen') {
            t.mock.timers.tick(300000);
            await settle();
            assert.equal(f.rpc('sessions.unwatch').length, 1);
          }
          f.append('Written while no screen was open');
          const opensBefore = f.rpc('sessions.open').length + f.rpc('sessions.snapshot').length;
          const reopened = await f.open();
          visible(reopened, 'Written while no screen was open');
          assert.equal(f.rpc('sessions.open').length + f.rpc('sessions.snapshot').length,
            opensBefore + (result === 'fresh reopen' ? 1 : 0),
            result === 'fresh reopen' ? 'an expired watch reads the latest host snapshot' : 'a retained watch already has the latest patches');
          f.append('Live after reopening');
          await reopened.settle();
          visible(reopened, 'Live after reopening');
          assert.deepEqual(f.store.getThread(f.id).entries.map(entry => entry.text),
            ['Initial reply', 'Written while no screen was open', 'Live after reopening']);
          await reopened.close();
        }
      }
    });
  }
}

for (const late of ['open', 'page']) test(`R04 late ${late} for A never replaces B`, async t => {
  const f = fixture(t, { entries: [agent('a', 'A')], thread: { older: 10 } });
  const pending = deferred();
  f.store.sessions.push({ ...f.store.activeSummary, id: 'H/B', title: 'B' });
  let old;
  if (late === 'open') {
    f.store.closeSession();
    f.replies.set('sessions.open', req => req.params.sessionId === 'S' ? pending.promise :
      { session: rawSession({ id: 'B', title: 'B' }), entries: [agent('b', 'B')], seq: 0 });
    old = f.store.openSession(f.id);
  } else {
    f.replies.set('sessions.page', () => pending.promise);
    old = f.store.loadOlder(f.id);
    f.replies.set('sessions.open', () => ({ session: rawSession({ id: 'B', title: 'B' }), entries: [agent('b', 'B')], seq: 0 }));
  }
  await f.store.openSession('H/B');
  pending.resolve({ session: rawSession(), entries: [agent('late', 'Late A')], seq: 0 });
  await old;
  assert.equal(f.store.activeSessionId, 'H/B');
  assert.deepEqual(f.store.activeThread.entries.map(entry => entry.text), ['B']);
});

for (const action of ['open', 'draft', 'cancel', 'removed', 'offline']) test(`R05 same raw ID isolated between H and H2 during ${action}`, async t => {
  const f = fixture(t, { session: { status: 'running' }, entries: [agent('a', 'H reply')] });
  const other = f.addHost('H2');
  f.store.setDraft('H/S', 'H draft'); f.store.setDraft('H2/S', 'H2 draft');
  await f.store.openSession('H2/S');
  if (action === 'cancel') await f.store.sessionAction('H2/S', 'cancel');
  if (action === 'removed') f.receive(event(f.wire, { type: 'session.removed', sessionId: 'S' }));
  if (action === 'offline') { f.store.clients.get('H').close(); f.store.hosts[0].signal = 'offline'; }
  assert.equal(f.store.activeSessionId, 'H2/S');
  assert.equal(f.store.activeDraft.text, 'H2 draft');
  assert.ok(other.thread('S'));
  if (action === 'cancel') assert.deepEqual(f.rpc('sessions.cancel').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H2', params: { sessionId: 'S' } }]);
});

for (const width of [390, 1024]) test(`R06 navigation at width ${width} retains source and excludes current waiting count`, async t => {
  const f = fixture(t, { session: { status: 'awaiting_permission', attention: 'permission' } });
  f.store.sessions.push({ ...f.store.activeSummary, id: 'H/other', title: 'Other approval' });
  f.store.hosts[0].needsYouCount = 2;
  const ui = await screen(t, 'Index', { store: f.store, viewportWidth: width }, { shallow: true });
  ui.instance.openStandaloneSession(f.id); ui.refresh();
  assert.equal(ui.instance.overlayRoute, width >= 720 ? 'none' : 'session');
  const details = ui.nodes().find(node => node.type === 'SessionDetailPage');
  assert.ok(details);
  assert.equal(details.args[0].showBackButton, width < 720);
  if (width < 720) {
    const renderedDetail = await screen(t, 'SessionDetailPage', details.args[0]);
    const header = renderedDetail.nodes().find(node => node.type === 'SessionHeader');
    assert.ok(header, 'the real detail header is rendered');
    visible(renderedDetail, '1 waiting for you');
    absent(renderedDetail, '2 waiting for you');
    details.args[0].onBack(); assert.equal(ui.instance.overlayRoute, 'none');
  }
  else assert.equal(f.store.activeSessionId, f.id);
});

test('R07 long thread initially renders newest rows and requests history by cursor', async t => {
  const entries = Array.from({ length: 200 }, (_, i) => agent(`e${i}`, `Reply ${i}`));
  const f = fixture(t, { entries, thread: { older: 50 } });
  f.replies.set('sessions.page', () => ({ entries: [agent('old', 'Earlier reply')], older: 10 }));
  const ui = await page(t, f);
  visible(ui, 'Reply 199');
  assert.ok(ui.nodes().filter(node => node.type === 'ThreadEntryView').length < 200, 'initial render must window long history');
  await click(ui, 'Load older messages');
  assert.deepEqual(f.rpc('sessions.page')[0].params, { sessionId: 'S', before: 50 });
});

for (const scenario of ['streaming', 'duplicate cursor', 'failure']) test(`R08 history ${scenario}`, async t => {
  const f = fixture(t, { entries: [agent('tail', 'A')], thread: { older: 10 } });
  const pending = deferred();
  f.replies.set('sessions.page', () => pending.promise);
  const loading = f.store.loadOlder(f.id);
  if (scenario === 'duplicate cursor') await f.store.loadOlder(f.id);
  if (scenario === 'streaming') f.patch(1, [{ op: 'entry.appendText', id: 'tail', text: 'B' }]);
  if (scenario === 'failure') pending.reject(new Error('Page failed'));
  else pending.resolve({ entries: [agent('head', 'Older'), agent('tail', 'Stale')], older: 5 });
  await loading;
  assert.equal(f.rpc('sessions.page').length, 1);
  assert.equal(f.store.pageLoading, false);
  assert.equal(f.store.activeThread.entries.at(-1).text, scenario === 'streaming' ? 'AB' : 'A');
  if (scenario === 'failure') {
    assert.equal(f.store.activeThread.older, 10);
    f.replies.set('sessions.page', () => ({ entries: [agent('head', 'Retry succeeds')], older: 5 }));
    await f.store.loadOlder(f.id);
    assert.equal(f.rpc('sessions.page').length, 2);
  }
});

for (const atBottom of [true, false]) test(`R09 replies follow only at bottom=${atBottom}`, async t => {
  const f = fixture(t, { entries: [agent('reply', 'A')] });
  const ui = await page(t, f);
  const scrolls = [];
  ui.instance.scroller = { isAtEnd: () => atBottom, scrollEdge: edge => scrolls.push(edge) };
  ui.instance.didScroll(atBottom ? 10 : -10, 'Scroll');
  f.patch(1, [{ op: 'entry.appendText', id: 'reply', text: 'B' }]);
  ui.refresh();
  assert.equal(ui.instance.followReplies, atBottom);
  if (!atBottom) { visible(ui, 'Go to latest message'); await click(ui, 'Go to latest message'); }
  assert.equal(ui.instance.followReplies, true);
  clearTimeout(ui.instance.scrollTimer);
});

for (const state of ['failed', 'awaiting_permission', 'running', 'new', 'ready']) {
  test(`R10 jump control describes ${state} and returns to latest`, async t => {
    const f = fixture(t, { session: { status: state === 'new' ? 'ready' : state } });
    const ui = await page(t, f);
    ui.instance.followReplies = false; ui.refresh();
    const jump = ui.find('Go to latest message'); assert.ok(jump);
    const expected = state === 'failed' ? 'Failed' : state === 'awaiting_permission' ? 'Waiting for your approval' :
      state === 'running' ? 'Working' : state === 'new' ? 'New messages' : 'Go to latest message';
    assert.ok([jump.attrs.accessibilityDescription, ...ui.texts()].includes(expected));
    await click(ui, 'Go to latest message'); assert.equal(ui.instance.followReplies, true);
    clearTimeout(ui.instance.scrollTimer);
  });
}

for (const count of [0, 1, 3]) for (const titles of [false, true]) test(`R11 outline count=${count} titles=${titles}`, async t => {
  const f = fixture(t, { entries: Array.from({ length: count }, (_, i) => human(`u${i}`, `\nPrompt ${i}`)) });
  f.replies.set('sessions.outline', () => ({ entries: Array.from({ length: count }, (_, i) =>
    ({ pos: i, entryId: `u${i}`, text: `\nPrompt ${i}`, ...(titles ? { title: `Title ${i}` } : {}) })) }));
  const ui = await page(t, f);
  if (count < 2) { absent(ui, 'Outline'); return; }
  await click(ui, 'Outline'); visible(ui, titles ? 'Title 0' : 'Prompt 0');
});
test('R11 failed outline falls back to loaded direct human messages', async t => {
  const f = fixture(t, { entries: [human('u1', 'First'), human('u2', 'Second'),
    human('approval', 'Approval', { approval: true }), human('forward', 'Forwarded', { from: { sessionId: 'other' } })] });
  f.replies.set('sessions.outline', () => { throw new Error('Unavailable'); });
  const ui = await page(t, f); await click(ui, 'Outline');
  visible(ui, 'First'); visible(ui, 'Second'); absent(ui, 'Approval'); absent(ui, 'Forwarded');
});
for (const action of ['preview', 'release', 'replace']) test(`R12 outline unloaded target ${action}`, async t => {
  const f = fixture(t, { entries: [human('tail', 'Latest')], thread: { older: 50 } });
  f.replies.set('sessions.outline', () => ({ entries: [{ pos: 2, entryId: 'old', text: 'Old' }, { pos: 45, entryId: 'near', text: 'Near' }] }));
  const ui = await page(t, f); await click(ui, 'Outline');
  visible(ui, 'Old');
  assert.equal(f.rpc('sessions.page').length, 0);
  if (action !== 'preview') {
    await click(ui, action === 'release' ? 'Old' : 'Near');
    assert.equal(f.rpc('sessions.page').length, 1);
    assert.ok(f.rpc('sessions.page')[0].params.before >= (action === 'release' ? 2 : 45));
  }
});

for (const query of ['a', 'alpha']) for (const source of ['title', 'panel']) test(`R13 Find ${source} query=${query}`, async t => {
  const f = fixture(t, { entries: [human('first', 'alpha'), agent('last', 'alpha')] });
  f.replies.set('sessions.find', () => ({ hits: [{ entryId: 'first', pos: 0 }, { entryId: 'last', pos: 1 }, { entryId: 'last', pos: 1 }] }));
  const ui = await page(t, f);
  await click(ui, source === 'title' ? 'Search repair' : 'Side panel'); await click(ui, 'Find in session');
  change(ui, 'TextInput', query); await settle(); ui.refresh();
  assert.equal(f.rpc('sessions.find').length, query.length < 2 ? 0 : 1);
  if (query.length >= 2) { visible(ui, '1 of 2'); await click(ui, 'Previous'); visible(ui, '2 of 2'); }
  await click(ui, 'Close'); visible(ui, 'Search repair');
});
for (const query of ['alpha link', 'ALPHA LINK', 'missing words']) test(`R14 local Find fallback ${query}`, async t => {
  const f = fixture(t, { entries: [human('human', 'Alpha has LINK'), agent('agent', 'link and alpha'),
    agent('partial', 'alpha only'), { id: 'tool', kind: 'tool', title: 'alpha link', status: 'completed' }] });
  f.replies.set('sessions.find', () => { throw new Error('unknown_method'); });
  const ui = await page(t, f); await click(ui, 'Search repair'); await click(ui, 'Find in session');
  change(ui, 'TextInput', query); await settle(); ui.refresh();
  visible(ui, query === 'missing words' ? '0 of 0' : '1 of 2');
  assert.ok(ui.nodes().some(node => node.type === 'TextInput' && node.attrs.enabled !== false));
});

for (const viewers of [[], [{ kind: 'host' }, { kind: 'device', id: 'other', name: 'Tablet' }], [{ kind: 'future', name: 'Named viewer' }]]) {
  for (const online of [false, true]) test(`R15 viewers=${JSON.stringify(viewers)} online=${online}`, async t => {
    const f = fixture(t, { signal: online ? 'connected' : 'offline' });
    f.receive(event(f.wire, { type: 'session.viewers', sessionId: 'S', viewers }));
    const ui = await page(t, f);
    if (!online || viewers.length === 0) { absent(ui, 'Viewers'); return; }
    await click(ui, 'Viewers'); visible(ui, 'This device');
    for (const viewer of viewers) if (viewer.name) visible(ui, viewer.name);
  });
}

for (const [name, steps, running, shown] of [
  ['none', [], false, false], ['unfinished', [{ title: 'Implement', status: 'in_progress' }], false, true],
  ['done running', [{ title: 'Implement', status: 'done' }], true, true],
  ['done idle', [{ title: 'Implement', status: 'done' }], false, false],
]) test(`R16 plan ${name}`, async t => {
  const ui = await screen(t, 'PlanStrip', { steps, running, label: 'Plan' });
  if (shown) { await click(ui, 'Implement'); assert.equal(ui.instance.expanded, true); await click(ui, 'Implement'); assert.equal(ui.instance.expanded, false); }
  else assert.deepEqual(ui.texts(), []);
});

test('R17 snapshot seq=8 ignores old patches and replays seq=9 exactly once into store', t => {
  const f = fixture(t, { entries: [agent('reply', 'Old')] });
  const request = f.wire.snapshotSession('S');
  f.patch(8, [{ op: 'entry.appendText', id: 'reply', text: 'stale' }]);
  f.patch(9, [{ op: 'entry.appendText', id: 'reply', text: '9' }]);
  f.receive(response(f.wire, request, { session: rawSession(), entries: [agent('reply', 'Fresh8')], seq: 8 }));
  f.patch(8, [{ op: 'entry.appendText', id: 'reply', text: 'duplicate8' }]);
  f.patch(9, [{ op: 'entry.appendText', id: 'reply', text: '9' }]);
  assert.deepEqual(f.store.activeThread.entries.map(entry => entry.text), ['Fresh89']);
  assert.deepEqual(f.store.getThread(f.id).entries.map(entry => entry.text), ['Fresh89']);
});

for (const scenario of ['duplicate', 'gap', 'merged range', 'unloaded update', 'malformed']) test(`R18 patch ${scenario}`, () => {
  const wire = new LiveSessions('H', 'Desktop H');
  openWire(wire, [agent('reply', 'A')], { older: 10 });
  let result;
  if (scenario === 'duplicate') {
    patch(wire, 1, [{ op: 'entry.appendText', id: 'reply', text: 'B' }]);
    result = patch(wire, 1, [{ op: 'entry.appendText', id: 'reply', text: 'B' }]);
    assert.equal(result.thread.entries[0].text, 'AB');
  } else if (scenario === 'merged range') {
    const request = wire.snapshotSession('S');
    patch(wire, 4, [{ op: 'entry.appendText', id: 'reply', text: 'D' }], { from: 2 });
    result = response(wire, request, { session: rawSession(), entries: [agent('reply', 'A')], seq: 1 });
    assert.equal(result.thread.entries[0].text, 'AD');
  } else if (scenario === 'unloaded update') {
    result = patch(wire, 1, [{ op: 'entry.update', id: 'old', changes: { streaming: false } }]);
    assert.equal(result.error, undefined); assert.equal(result.thread.entries[0].text, 'A');
  } else {
    result = patch(wire, scenario === 'gap' ? 3 : 1, [{ op: 'entry.appendText', id: 'reply', text: 'B' },
      ...(scenario === 'malformed' ? [{ op: 'not-an-operation' }] : [])]);
    assert.equal(result.resyncSessionId, 'S');
    assert.equal(wire.thread('S').entries[0].text, 'A');
  }
});

for (const channel of ['patch', 'snapshot', 'history']) for (const origin of ['own', 'other', 'twice']) {
  test(`R19 optimistic echo ${channel} ${origin}`, () => {
    const wire = new LiveSessions('H', 'Desktop H'); wire.identify('Desktop H', 'phone', false);
    openWire(wire, [], { older: 10 });
    wire.beginOptimistic('S', 'local1', 'Same', false, 100);
    if (origin === 'twice') wire.beginOptimistic('S', 'local2', 'Same', false, 100);
    const echoes = [human('echo1', 'Same', { device: { id: origin === 'other' ? 'desktop' : 'phone' }, at: 101 })];
    if (origin === 'twice') echoes.push(human('echo2', 'Same', { device: { id: 'phone' }, at: 102 }));
    if (channel === 'patch') patch(wire, 1, echoes.map(entry => ({ op: 'entry.add', entry })));
    if (channel === 'snapshot') response(wire, wire.snapshotSession('S'), { session: rawSession(), entries: echoes, seq: 1 });
    if (channel === 'history') response(wire, wire.page('S', 10), { entries: echoes });
    assert.equal(wire.thread('S').entries.length, origin === 'own' ? 1 : 2);
    assert.equal(wire.hasOptimistic('S'), origin === 'other');
    assert.equal(new Set(wire.thread('S').entries.map(entry => entry.id)).size, wire.thread('S').entries.length);
  });
}
for (const operation of ['reset', 'truncate', 'delete']) test(`R20 ${operation} cannot revive old rows`, () => {
  const wire = new LiveSessions('H', 'Desktop H'); openWire(wire, [agent('a', 'A'), agent('b', 'B')]);
  if (operation === 'delete') {
    const read = wire.snapshotSession('S'); event(wire, { type: 'session.removed', sessionId: 'S' });
    const late = response(wire, read, { session: rawSession(), entries: [agent('a', 'A')], seq: 0 });
    assert.equal(late.thread, undefined); assert.equal(wire.thread('S'), undefined);
  } else {
    patch(wire, 1, [operation === 'reset' ? { op: 'thread.reset' } : { op: 'thread.truncate', id: 'b' }]);
    assert.deepEqual(wire.thread('S').entries.map(entry => entry.id), operation === 'reset' ? [] : ['a']);
  }
});

for (const resumed of [false, true]) test(`R21 reconnect resumed=${resumed} keeps appropriate watch state`, () => {
  const wire = new LiveSessions('H', 'Desktop H'); openWire(wire, [agent('a', 'A')]);
  wire.identify('Desktop H', 'phone', resumed);
  assert.deepEqual(wire.resync(), resumed ? ['S'] : []);
  if (resumed) assert.equal(wire.thread('S').entries[0].text, 'A');
  else {
    const requests = wire.openSession('S');
    assert.deepEqual(requests.map(request => request.method), ['sessions.watch', 'sessions.open']);
  }
});

for (const [name, host, expected] of [
  ['host offline', { signal: 'offline', lastSeenAt: 100 }, 'Desktop H is disconnected'],
  ['unreachable', { signal: 'unreachable' }, 'Can’t reach Desktop H'],
  ['upgrade restart', { signal: 'reconnecting', connectionReason: 'stopping' }, 'Reconnecting to Desktop H'],
  ['restored', { signal: 'connected', restoredAt: 1700000000000 }, 'Connection restored'],
]) test(`R22 header ${name}`, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const f = fixture(t);
  const ui = await screen(t, 'SessionHeader', { session: f.store.activeSummary, host: { ...f.store.activeHost, ...host } });
  ui.instance.syncRestored(); ui.refresh(); visible(ui, expected);
  if (host.restoredAt) {
    t.mock.timers.tick(2500);
    ui.refresh();
    assert.ok(!ui.find('Connection restored'));
  }
  if (host.signal === 'offline' || host.signal === 'unreachable') visible(ui, 'Retry');
});
for (const [reason, expected] of [
  ['update_client', 'Update Kettu on this device to connect.'], ['update_host', 'Update Kettu on this computer to connect.'],
  ['invalid', 'Invalid connection'], ['removed', 'This device was removed from the computer.'],
  ['rejected', 'This device was removed from the computer.'], ['other_account', 'This computer is signed in to another account.'],
  ['remote_off', 'Remote access is off'], ['stopping', 'Reconnecting'], ['unavailable', 'Unavailable'],
]) test(`R23 remote close ${reason} explains actual reason`, async t => {
  const f = fixture(t);
  const ui = await screen(t, 'SessionHeader', { session: f.store.activeSummary,
    host: { ...f.store.activeHost, signal: 'unreachable', connectionReason: reason } });
  assert.ok(ui.texts().some(text => text.includes(expected)), ui.texts().join(' | '));
});

for (const operation of ['open', 'write']) for (const [code, explanation] of [
  ['offline', 'not connected'], ['host_restarted', 'interrupted'], ['timeout', 'reply'],
  ['unknown_method', 'Update'], ['busy', 'busy'], ['not_found', 'changed'], ['internal', 'Host supplied explanation'],
]) test(`R24 ${operation} error ${code}`, async t => {
  const f = fixture(t);
  f.replies.set(operation === 'open' ? 'sessions.open' : 'sessions.retry', () => {
    throw new HostCallError(code, code === 'internal' ? explanation : '');
  });
  if (operation === 'open') await f.store.retrySession(f.id); else await f.store.sessionAction(f.id, 'retry');
  const ui = await page(t, f);
  assert.ok(ui.texts().some(text => text.toLowerCase().includes(explanation.toLowerCase())), ui.texts().join(' | '));
});

for (const state of ['heldOutside', 'auth_required']) test(`R25 ${state} keeps history and replaces composer`, async t => {
  const f = fixture(t, { session: state === 'heldOutside' ? { heldOutside: true } : { status: 'auth_required' }, entries: [agent('old', 'Retained history')] });
  const ui = await page(t, f); visible(ui, 'Retained history');
  assert.equal(ui.nodes().filter(node => node.type === 'TextArea').length, 0);
  assert.ok(ui.texts().some(text => state === 'heldOutside' ? text.includes('outside') : text.includes('Desktop H') && text.includes('sign in')));
});

for (let i = 0; i < bottomOrder.length; i++) for (const second of bottomOrder.slice(i + 1)) {
  const first = bottomOrder[i];
  test(`R26 bottom precedence ${first} before ${second}`, async t => {
    const { ui } = await bottomFixture(t, [first, second]);
    expectBottom(ui, first);
  });
  // SubagentBar has no conversion action and WorktreeGoneBar only offers Archive.
  // Remote releases require a live connection; offline pairs retain their snapshot.
  if (releasable.has(first) && second !== 'offline') {
    test(`R26 releasing ${first} exposes ${second} through the production update path`, async t => {
      const f = await bottomFixture(t, [first, second]);
      await f.release(first);
      expectBottom(f.ui, second);
    });
  }
}

test('R26 ordinary session has exactly one bottom composer', async t => {
  const { ui } = await bottomFixture(t);
  expectBottom(ui, 'composer');
});

for (const signal of ['connecting', 'reconnecting', 'unreachable']) {
  test(`R26 ${signal} keeps the editor because only offline selects AwayBar`, async t => {
    const f = await bottomFixture(t);
    f.signal(signal); await f.ui.settle();
    expectBottom(f.ui, 'composer');
  });
}

test('R26 bottom selector excludes the offline header and inline permission card', async t => {
  const { ui } = await bottomFixture(t, ['offline', 'permission']);
  visible(ui, 'Desktop H is disconnected');
  const selected = new Set(bottomNodes(ui));
  for (const node of ui.nodes()) {
    let current = node;
    while (current && current.type !== 'SessionHeader' && current.type !== 'Scroll') current = current.parent;
    if (current) assert.ok(!selected.has(node), `${node.type} is outside the bottom area`);
  }
});

test('R26 bottom selector rejects a Bot approval dock misplaced above the detail stack', async t => {
  const { ui } = await bottomFixture(t, [], { bot: true });
  const dock = ui.nodes().find(node => node.type === 'BotWorkApprovalDock');
  assert.ok(bottomNodes(ui).includes(dock), 'the production dock is in the bottom overlay');
  // Mutate only the captured control tree to check this fixture's location filter.
  dock.parent.children = dock.parent.children.filter(node => node !== dock);
  const detail = ui.nodes().find(node => node.type === 'SessionDetailPage');
  const header = detail.parent.parent.parent;
  header.children.unshift(dock);
  dock.parent = header;
  assert.ok(ui.nodes().includes(dock), 'the misplaced dock is still rendered on the page');
  assert.ok(!bottomNodes(ui).includes(dock), 'a dock above the detail stack must not satisfy a bottom assertion');
});

for (const source of ['ledger', 'summary']) {
  test(`R26 BotChat ${source} work replaces input and approves the target H2/S`, async t => {
    const f = await bottomFixture(t, [], { bot: true, source });
    expectBottom(f.ui, 'bot approval');
    assert.equal(f.store.activeSessionId, 'H/S', 'the coordinator chat remains selected');
    assert.ok(f.rpc('sessions.snapshot').some(call => call.hostId === 'H2' && call.params.sessionId === 'S'),
      'the pending ask comes from the target computer');
    await bottomClick(f.ui, 'Allow work S');
    assert.deepEqual(f.rpc('permissions.respond').map(call => [call.hostId, call.params]),
      [['H2', { sessionId: 'S', requestId: 'request-work-S', optionId: 'allow' }]]);
  });

  test(`R26 BotChat ${source} work opens the target H2/S`, async t => {
    const f = await bottomFixture(t, [], { bot: true, source });
    await bottomClick(f.ui, 'Open session');
    assert.deepEqual(f.opened, ['H2/S']);
  });

  test(`R26 BotChat ${source} Message Bot restores input without resolving its work`, async t => {
    const f = await bottomFixture(t, [], { bot: true, source });
    await bottomClick(f.ui, 'Message Bot');
    expectBottom(f.ui, 'composer');
    assert.equal(f.store.waitingBotWorkItems(f.store.bots).length, 1);
    assert.equal(f.rpc('permissions.respond').length, 0);
    const input = bottomNodes(f.ui).find(node => node.type === 'TextArea');
    input.attrs.onChange('Keep this message'); await f.ui.settle();
    assert.equal(f.store.activeDraft.text, 'Keep this message');
    f.workEvent('S'); await f.ui.settle();
    expectBottom(f.ui, 'composer');
  });

  test(`R26 BotChat new ${source} work restores approval over a drafted message`, async t => {
    const f = await bottomFixture(t, [], { bot: true, source });
    await bottomClick(f.ui, 'Message Bot');
    const input = bottomNodes(f.ui).find(node => node.type === 'TextArea');
    assert.ok(input, 'Message Bot reveals the main-chat editor');
    input.attrs.onChange('Draft survives the new approval');
    f.workEvent('T'); await f.ui.settle();
    assert.equal(f.store.activeDraft.text, 'Draft survives the new approval');
    assert.deepEqual(f.store.waitingBotWorkItems(f.store.bots).map(item => item.fullSessionId).sort(), ['H2/S', 'H2/T']);
    expectBottom(f.ui, 'bot approval');
  });

  test(`R26 BotChat finishing the last ${source} work restores input`, async t => {
    const f = await bottomFixture(t, [], { bot: true, source });
    expectBottom(f.ui, 'bot approval');
    f.workEvent('S', 'delivered'); await f.ui.settle();
    assert.equal(f.store.waitingBotWorkItems(f.store.bots).length, 0);
    expectBottom(f.ui, 'composer');
  });
}

test('R26 BotChat without waiting work keeps its main-chat input', async t => {
  const { ui } = await bottomFixture(t, [], { bot: true, waiting: false });
  expectBottom(ui, 'composer');
});

test('R26 Bot ownership alone does not give ordinary SessionDetailPage an approval dock', async t => {
  const f = await bottomFixture(t, [], { bot: true });
  assert.equal(f.store.waitingBotWorkItems(f.store.bots).length, 1);
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  await ui.settle();
  expectBottom(ui, 'composer');
});

// Only states independent of the bot_main origin can cover its approval dock.
for (const first of ['archived', 'gone', 'auth', 'offline', 'held', 'permission']) {
  test(`R26 BotChat ${first} takes precedence over pending work`, async t => {
    const { ui } = await bottomFixture(t, [first], { bot: true });
    expectBottom(ui, first);
  });
  if (releasable.has(first)) {
    test(`R26 BotChat releasing ${first} restores pending-work approval`, async t => {
      const f = await bottomFixture(t, [first], { bot: true });
      await f.release(first);
      expectBottom(f.ui, 'bot approval');
    });
  }
}

for (const tail of ['error', 'out_of_credit', 'user after error', 'information']) test(`R27 last notice ${tail}`, async t => {
  const entries = [{ id: 'notice', kind: 'notice', severity: tail === 'information' ? 'info' : 'error',
    title: 'Readable detail', description: 'Failure detail', cause: tail === 'out_of_credit' ? 'out_of_credit' : undefined }];
  if (tail === 'user after error') entries.push(human('after', 'Continue'));
  const f = fixture(t, { entries }); const ui = await page(t, f);
  if (tail === 'error' || tail === 'out_of_credit') { visible(ui, 'Retry'); visible(ui, 'Copy details'); }
  else absent(ui, 'Retry');
  if (tail === 'out_of_credit') visible(ui, 'Usage');
});
for (const status of ['ready', 'closed', 'running']) for (const online of [false, true]) for (const later of [false, true]) {
  test(`R28 agent_stopped status=${status} online=${online} later=${later}`, async t => {
    const entries = [{ id: 'stopped', kind: 'notice', severity: 'info', title: 'Agent stopped', cause: 'agent_stopped' }];
    if (later) entries.push(human('later', 'Continue'));
    const f = fixture(t, { session: { status }, signal: online ? 'connected' : 'offline', entries });
    const ui = await page(t, f);
    if (online && status !== 'running' && !later) {
      await click(ui, 'Resume'); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].params.sessionId, 'S');
      absent(ui, 'Resume');
    } else absent(ui, 'Resume');
  });
}
