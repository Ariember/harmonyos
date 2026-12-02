import test from 'node:test';
import assert from 'node:assert/strict';
import { arkModule } from './parity/arkui.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { agent, user, tool, transcript, storeFor, screen, paint, visible, contentOrder } from './parity/transcript-fixture.mjs';

test('fixture response feedback updates AppStore, active rows and the mounted transcript', async t => {
  const f = transcript([agent({ markdown: 'Before refresh' })]);
  const ui = screen(t, f, { respond: request => {
    assert.equal(request.method, 'sessions.snapshot');
    return { session: { id: 'session', title: 'Transcript', agentId: 'codex', status: 'ready', updatedAt: 2 },
      entries: [agent({ markdown: 'After refresh' })], seq: 1 };
  } });
  const oldView = ui.views[0];
  const client = ui.store.clients.get('host');
  await client.call(f.wire.snapshotSession('session'));
  assert.equal(ui.store.threads['host/session'].entries[0].text, 'After refresh');
  assert.equal(ui.store.activeThread.entries, ui.store.threads['host/session'].entries);
  assert.equal(f.thread.entries[0].text, 'After refresh');
  visible(ui, 'After refresh');
  assert.equal(ui.find('Before refresh'), undefined);
  assert.throws(() => oldView.refresh(), /unmounted/);
  assert.equal(ui.calls.length, 1);
});

test('fixture malformed response rejects with HostCallError and preserves the visible thread', async t => {
  const f = transcript([agent({ markdown: 'Retained reply' })]);
  const ui = screen(t, f, { respond: () => ({ entries: 'bad snapshot' }) });
  await assert.rejects(ui.store.clients.get('host').call(f.wire.snapshotSession('session')), HostCallError);
  visible(ui, 'Retained reply');
  assert.equal(ui.store.activeThread.entries[0].text, 'Retained reply');
});

test('fixture transport failure can retry without accepting the failed request later', async t => {
  const f = transcript([agent()]);
  let attempts = 0;
  const { store } = storeFor(t, f, () => {
    if (++attempts === 1) throw Error('Disconnected');
    return [];
  });
  const client = store.clients.get('host');
  const failed = f.wire.listSessions();
  await assert.rejects(client.call(failed), /Disconnected/);
  assert.equal(f.receive({ type: 'response', id: failed.id, result: [] }), null);
  const result = await client.call(f.wire.listSessions());
  assert.deepEqual(result.sessions, []);
  assert.deepEqual(store.sessions, []);
  assert.equal(attempts, 2);
});

test('fixture live patch keeps expansion through the production page toggle and updated row keys', async t => {
  const f = transcript([tool({ status: 'in_progress' })]);
  const ui = screen(t, f);
  const before = ui.views[0];
  await ui.click('Read');
  visible(ui, 'read output');
  f.patch([{ op: 'entry.appendOutput', id: 'tool', text: ' continued' }]);
  assert.deepEqual(ui.views[0].instance.expandedKeys, [f.rows[0].id]);
  visible(ui, 'read output continued');
  assert.notEqual(ui.views[0], before);
  assert.throws(() => before.refresh(), /unmounted/);
  assert.equal(ui.store.activeThread.entries[0].tool.output, f.thread.entries[0].tool.output);
  await ui.click('Read');
  assert.equal(ui.nodes().some(node => node.type === 'MarkdownText'), false);
});

for (const searchTarget of [false, true]) {
  test(`fixture ThreadEntryView mount and watch reveal searchTarget=${searchTarget}`, t => {
    const f = transcript([user()]);
    const ui = paint(t, 'ThreadEntryView', { row: f.rows[0], searchTarget });
    assert.equal(ui.instance.expanded, searchTarget);
    ui.instance.searchTarget = true;
    ui.refresh();
    assert.equal(ui.instance.expanded, true);
    assert.equal(ui.nodes().find(node => node.type === 'Scroll').attrs.constraintSize.maxHeight, 100000);
  });
}

test('fixture WorkLine mounts once, observes changed entries and clears each interval', t => {
  const prototype = arkModule('components/WorkLine.ets').WorkLine.View.prototype;
  const appear = t.mock.method(prototype, 'aboutToAppear');
  const disappear = t.mock.method(prototype, 'aboutToDisappear');
  const clear = t.mock.method(globalThis, 'clearInterval');
  const f = transcript([tool({ status: 'in_progress' })]);
  const ui = paint(t, 'WorkLine', { entries: f.thread.entries });
  const firstClock = ui.instance.clock;
  assert.equal(appear.mock.callCount(), 1);
  assert.ok(ui.instance.now > 0);
  ui.refresh();
  assert.equal(ui.instance.clock, firstClock);
  assert.equal(appear.mock.callCount(), 1);
  f.patch([{ op: 'entry.update', id: 'tool', changes: { status: 'completed' } }]);
  ui.instance.entries = f.thread.entries;
  ui.refresh();
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === firstClock));
  f.patch([{ op: 'entry.update', id: 'tool', changes: { status: 'in_progress' } }]);
  ui.instance.entries = f.thread.entries;
  ui.refresh();
  const lastClock = ui.instance.clock;
  assert.notEqual(lastClock, firstClock);
  ui.unmount();
  ui.unmount();
  assert.equal(disappear.mock.callCount(), 1);
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === lastClock));
});

test('fixture nested WorkLine mounts once and unmounts when its parent removes it', t => {
  const f = transcript([tool({ status: 'in_progress' })]);
  const { store } = storeFor(t, f);
  store.hosts = store.hosts.map(host => ({ ...host, connection: 'offline', signal: 'offline' }));
  store.syncSelection();
  const prototype = arkModule('components/WorkLine.ets').WorkLine.View.prototype;
  const appear = t.mock.method(prototype, 'aboutToAppear');
  const disappear = t.mock.method(prototype, 'aboutToDisappear');
  const ui = paint(t, 'SessionDetailPage', { store, sessionId: 'host/session', hideHeader: true, hideComposer: true });
  assert.equal(appear.mock.callCount(), 1);
  ui.refresh();
  assert.equal(appear.mock.callCount(), 1);
  store.conversation = [];
  ui.refresh();
  assert.equal(disappear.mock.callCount(), 1);
  ui.unmount();
  assert.equal(disappear.mock.callCount(), 1);
});

test('fixture native openLink boundary records the complete URL from a production Span click', async t => {
  const target = 'https://example.org/path?q=one%20two#section';
  const f = transcript([agent({ markdown: `[Reference](${target})` })]);
  const ui = screen(t, f);
  await ui.click('Reference');
  assert.deepEqual(ui.views[0].links, [target]);
});

test('fixture text assertions combine syntax spans and distinguish repeated text positions', t => {
  const f = transcript([agent({ markdown: '```sh\nprintf parity\n```\n\nMiddle\n\n```sh\nprintf parity\n```' })]);
  const ui = screen(t, f);
  visible(ui, 'printf parity');
  contentOrder(ui, ['printf parity', 'Middle', 'printf parity']);
  assert.throws(() => contentOrder(ui, ['printf parity', 'printf parity', 'Middle']));
});
