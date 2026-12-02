import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, screen, visible, absent, click, change, settle, deferred, response, event, rawSession } from './parity/entries-fixture.mjs';
import { nativeModules, render } from './parity/arkui.mjs';
import { notificationChoices } from './parity/entries-notification-choices.mjs';

function summaries(f, sessions, hostId = 'H') {
  const wire = f.clients.get(hostId).wire;
  f.store.receiveUpdate(hostId, response(wire, wire.listSessions(), sessions));
}

function summaryEvent(f, session) {
  f.receive(event(f.wire, { type: 'session.summary', summary: session }));
}

async function home(t, sessions = [rawSession()]) {
  const f = fixture(t);
  f.addHost('H2');
  summaries(f, sessions);
  summaries(f, [rawSession({ title: 'Other computer session' })], 'H2');
  f.store.selectedHostId = 'H';
  const routes = [], clipboard = [];
  const native = nativeModules({ pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain',
    createData: (mime, text) => ({ mime, text }),
    getSystemPasteboard: () => ({ async setData(data) { clipboard.push(data); } }) } });
  const ui = native.render('HomeSessionsTab', 'pages/HomeSessionsTab.ets', { store: f.store,
    onSelectSession: id => routes.push(id) });
  t.after(() => ui.instance.aboutToDisappear?.());
  return { ...f, ui, routes, clipboard };
}

async function menu(ui) { await ui.longPress('Search repair'); await settle(); }

// Invoke the native ListItem swipe builder on the requested edge, as BotsTabView does.
// shortcut: OS gesture recognition and RTL layout need the device pass in Build.
function swipe(ui, title, edge) {
  let row = ui.find(title);
  assert.ok(row, `visible row ${title}`);
  while (row?.attrs && !row.attrs.swipeAction) row = row.parent;
  assert.ok(row?.attrs?.swipeAction, `${title} has native swipe actions`);
  const action = row.attrs.swipeAction[edge];
  const builder = typeof action === 'function' ? action : action?.builder;
  assert.equal(typeof builder, 'function', `${edge} swipe action builder`);
  return render('SwipeActions', {}, { view: { build() { builder.call(row.instance); } } });
}

for (const source of ['long press', 'leading swipe']) for (const [action, initial, method, params, next, changed] of [
  ['Pin', {}, 'sessions.pin', { pinned: true }, 'Unpin', { pinnedAt: 200 }],
  ['Unpin', { pinnedAt: 10 }, 'sessions.pin', { pinned: false }, 'Pin', { pinnedAt: null }],
  ['Mark as unread', { attention: 'none' }, 'sessions.markUnread', { unread: true }, 'Mark as read', { attention: 'unread' }],
  ['Mark as read', { attention: 'unread' }, 'sessions.markUnread', { unread: false }, 'Mark as unread', { attention: 'none' }],
]) test(`L05 ${source} ${action} sends H/S and reverses after the host update`, async t => {
  const f = await home(t, [rawSession(initial)]);
  const receipt = deferred();
  f.replies.set(method, () => receipt.promise);
  let actions = f.ui;
  if (source === 'long press') await menu(f.ui);
  else actions = swipe(f.ui, 'Search repair', 'start');
  const sending = actions.click(action); await settle();
  assert.deepEqual(f.rpc(method).map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H', params: { sessionId: 'S', ...params } }]);
  summaryEvent(f, rawSession({ ...initial, ...changed }));
  receipt.resolve(null); await sending; await settle(); f.ui.refresh();
  const row = f.store.sessions.find(session => session.id === 'H/S');
  assert.equal(method === 'sessions.pin' ? row.pinned : row.unread, Object.values(params)[0]);
  await menu(f.ui); visible(f.ui, next); absent(f.ui, action);
  assert.equal(f.calls.filter(call => call.hostId === 'H2').length, 0);
});

for (const source of ['long press', 'trailing swipe']) for (const action of ['Archive', 'Delete']) {
  test(`L05 ${source} ${action} updates only its source row`, async t => {
    const f = await home(t);
    const method = action === 'Archive' ? 'sessions.archive' : 'sessions.delete';
    f.replies.set(method, () => {
      if (action === 'Archive') summaryEvent(f, rawSession({ archivedAt: 200 }));
      else f.receive(event(f.wire, { type: 'session.removed', sessionId: 'S' }));
      return null;
    });
    let actions = f.ui;
    if (source === 'long press') await menu(f.ui);
    else actions = swipe(f.ui, 'Search repair', 'end');
    await click(actions, action === 'Delete' && source === 'long press' ? 'Delete…' : action);
    f.ui.refresh();
    if (action === 'Delete') {
      assert.equal(f.rpc(method).length, 0, 'deletion waits for confirmation');
      visible(f.ui, 'Cancel'); await click(f.ui, 'Delete');
    }
    assert.deepEqual(f.rpc(method).map(call => ({ host: call.hostId, params: call.params })),
      [{ host: 'H', params: { sessionId: 'S' } }]);
    f.ui.refresh(); absent(f.ui, 'Search repair');
    assert.ok(f.store.sessions.some(session => session.id === 'H2/S'));
  });
}

for (const state of ['unknown', 'unmuted', 'muted']) test(`L05 long press notifications ${state} uses source host choices and the complete receipt`, async t => {
  const f = await home(t);
  const notifications = notificationChoices(f);
  const muted = state === 'muted';
  notifications.seed('H', state === 'unknown' ? undefined : muted ? ['other-session', 'S'] : ['other-session']);
  notifications.seed('H2', muted ? ['other-computer'] : ['S', 'other-computer']);
  await notifications.load('H'); await notifications.load('H2');
  const other = notifications.state('H2');
  await menu(f.ui);
  if (state === 'unknown') {
    absent(f.ui, 'Mute notifications'); absent(f.ui, 'Unmute notifications');
    assert.equal(f.rpc('notifications.set').length, 0);
    return;
  }
  const before = notifications.state('H');
  const receipt = notifications.holdNextSet('H');
  const sending = f.ui.click(muted ? 'Unmute notifications' : 'Mute notifications'); await settle();
  const expected = muted ? ['other-session'] : ['other-session', 'S'];
  assert.deepEqual(f.rpc('notifications.set').map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H', params: { choices: { muted: expected } } }]);
  assert.deepEqual(notifications.state('H'), before, 'host has not acknowledged yet');
  receipt.resolve(); await sending; await settle(); f.ui.refresh();
  assert.deepEqual(notifications.state('H'), { ...before, choices: { ...before.choices, muted: expected } });
  assert.deepEqual(notifications.state('H2'), other);
  await menu(f.ui); visible(f.ui, muted ? 'Mute notifications' : 'Unmute notifications');
  absent(f.ui, muted ? 'Unmute notifications' : 'Mute notifications');
});

for (const action of ['Rename…', 'Fork', 'Pull request #12', 'Copy resume command', 'New sub-session', 'Stop']) {
  test(`L05 long press ${action} observes its actual request, navigation or clipboard`, async t => {
    const pr = { number: 12, url: 'https://github.com/KettuAI/harmonyos/pull/12', state: 'open' };
    const f = await home(t, [rawSession({ status: 'running', acpSessionId: 'acp-1', pr })]);
    f.store.hostAgentsByHost.H = [{ id: 'codex', name: 'Codex', capabilities: { forkSession: false } }];
    f.replies.set('sessions.fork', () => rawSession({ id: 'forked', title: 'Forked conversation' }));
    f.replies.set('sessions.rename', request => { summaryEvent(f, rawSession({ title: request.params.title })); return null; });
    f.replies.set('sessions.cancel', () => { summaryEvent(f, rawSession({ status: 'ready' })); return null; });
    await menu(f.ui); assert.equal(f.calls.length, 0);
    await click(f.ui, action);
    if (action === 'Rename…') {
      change(f.ui, 'TextInput', '  Row renamed  '); await click(f.ui, 'Rename');
      assert.deepEqual(f.rpc('sessions.rename').map(call => ({ host: call.hostId, params: call.params })),
        [{ host: 'H', params: { sessionId: 'S', title: 'Row renamed' } }]);
      f.ui.refresh(); visible(f.ui, 'Row renamed'); absent(f.ui, 'Search repair');
    } else if (action === 'Fork') {
      assert.deepEqual(f.rpc('sessions.fork').map(call => ({ host: call.hostId, params: call.params })), [{ host: 'H', params: { sessionId: 'S' } }]);
      assert.deepEqual(f.routes, ['H/forked'], 'Home fork remains available even when the title-menu capability is false');
    } else if (action === 'Pull request #12') assert.deepEqual(f.ui.links, [pr.url]);
    else if (action === 'Copy resume command') assert.deepEqual(f.clipboard, [{ mime: 'text/plain', text: 'cd /mobile && codex resume acp-1' }]);
    else if (action === 'New sub-session') {
      const form = f.ui.nodes().find(node => node.type.includes('SubSession'));
      assert.ok(form, 'sub-session creation form');
      assert.equal(form.args[0].hostId, 'H'); assert.equal(form.args[0].parentId, 'S');
      assert.equal(f.rpc('sessions.create').length, 0);
    } else {
      assert.deepEqual(f.rpc('sessions.cancel').map(call => ({ host: call.hostId, params: call.params })), [{ host: 'H', params: { sessionId: 'S' } }]);
      f.ui.refresh(); await menu(f.ui); absent(f.ui, 'Stop');
    }
  });
}

for (const version of ['0.1.12', '0.1.13']) for (const mode of ['only', 'all']) for (const outcome of ['success', 'failure', 'undo', 'expired']) {
  test(`L06 archive ${mode} host=${version} ${outcome} follows child state returned by the host`, async t => {
    if (outcome === 'expired') t.mock.timers.enable({ apis: ['setTimeout'] });
    const parent = rawSession(), child = rawSession({ id: 'child', title: 'Child', parentId: 'S', status: 'running' });
    const f = await home(t, [parent, child]); f.store.hosts[0].version = version;
    const stopsChild = mode === 'all' || version === '0.1.12';
    const receipt = deferred();
    f.replies.set('sessions.runningWork', () => ({ sessions: [{ sessionId: 'child', agentId: 'codex', title: 'Child',
      turn: true, waiting: 0, commands: ['pnpm test'], tasks: [], subagents: [], scheduled: 0, unnamed: false }] }));
    f.replies.set('sessions.archive', () => receipt.promise);
    f.replies.set('sessions.unarchive', () => {
      summaryEvent(f, { ...parent, archivedAt: null });
      summaryEvent(f, { ...child, archivedAt: null, status: stopsChild ? 'ready' : 'running', parentId: stopsChild ? 'S' : null });
      return null;
    });
    await menu(f.ui);
    if (mode === 'all') {
      await click(f.ui, 'Archive all'); f.ui.refresh();
      assert.equal(f.rpc('sessions.archive').length, 0);
      visible(f.ui, 'Child');
      assert.ok(f.ui.texts().some(text => text.includes('pnpm test')));
      assert.ok(f.ui.texts().some(text => text.includes('Undo does not bring it back')));
    }
    const sending = f.ui.click(mode === 'all' ? 'Stop and archive all' : 'Archive only this session'); await settle(); f.ui.refresh();
    assert.deepEqual(f.rpc('sessions.archive').map(call => ({ host: call.hostId, params: call.params })),
      [{ host: 'H', params: { sessionId: 'S', ...(mode === 'only' ? { subSessions: false } : {}) } }]);
    absent(f.ui, 'Search repair');
    if (outcome === 'failure') receipt.reject(new Error('Archive refused'));
    else receipt.resolve(null);
    await sending; await settle();
    if (outcome !== 'failure') {
      summaryEvent(f, { ...parent, archivedAt: 1000 });
      summaryEvent(f, { ...child, archivedAt: stopsChild ? 1000 : null,
        parentId: stopsChild ? 'S' : null, status: stopsChild ? 'ready' : 'running' });
    }
    f.ui.refresh();
    if (outcome === 'failure') {
      visible(f.ui, 'Search repair'); visible(f.ui, 'Child');
      assert.ok(f.ui.texts().some(text => text.includes('Archive refused')));
      absent(f.ui, 'Undo');
    } else {
      absent(f.ui, 'Search repair');
      if (stopsChild) absent(f.ui, 'Child'); else visible(f.ui, 'Child');
      if (outcome === 'undo') {
        await click(f.ui, 'Undo'); f.ui.refresh();
        assert.deepEqual(f.rpc('sessions.unarchive').map(call => ({ host: call.hostId, params: call.params })), [{ host: 'H', params: { sessionId: 'S' } }]);
        visible(f.ui, 'Search repair');
        assert.equal(f.store.sessions.find(session => session.id === 'H/child').phase, stopsChild ? 'idle' : 'running');
        assert.equal(f.calls.filter(call => ['sessions.retry', 'sessions.prompt', 'sessions.queue', 'sessions.create'].includes(call.method)).length, 0, 'undo never restarts stopped child work');
      } else if (outcome === 'expired') {
        visible(f.ui, 'Undo');
        t.mock.timers.tick(5001); await settle(); f.ui.refresh();
        absent(f.ui, 'Undo');
        assert.equal(f.rpc('sessions.unarchive').length, 0);
      }
    }
  });
}

for (const source of ['filter', 'computer settings', 'project']) for (const action of ['view', 'restore', 'delete']) {
  test(`L07 archived from ${source} ${action} filters, deduplicates and labels Bot work`, async t => {
    const f = fixture(t); f.addHost('H2');
    f.store.hostProjectsByHost.H = [{ path: '/mobile', name: 'mobile' }, { path: '/other', name: 'Other project' }];
    const records = [rawSession({ id: 'active', title: 'Active session' }),
      rawSession({ archivedAt: 10 }), rawSession({ id: 'recent', title: 'Recently archived', archivedAt: 20 }),
      rawSession({ id: 'child', title: 'Already with parent', parentId: 'S', archivedAt: 21 }),
      rawSession({ id: 'bot', title: 'Bot main', origin: 'bot_main', archivedAt: 30 }),
      rawSession({ id: 'bot-work', title: 'Bot work item', origin: 'bot_work', archivedAt: 25,
        bot: { botId: 'helper', botHandle: 'helper', role: 'work', requestId: 'work-1' } }),
      rawSession({ id: 'subagent', title: 'Subagent', origin: 'subagent', archivedAt: 40 }),
      rawSession({ id: 'other', title: 'Archived elsewhere', projectPath: '/other', archivedAt: 15 })];
    summaries(f, records); summaries(f, [rawSession({ title: 'Other computer archive', archivedAt: 99 })], 'H2');
    f.store.selectedHostId = 'H';
    f.replies.set('sessions.unarchive', request => {
      summaryEvent(f, { ...records.find(row => row.id === request.params.sessionId), archivedAt: null }); return null;
    });
    f.replies.set('sessions.delete', request => {
      f.receive(event(f.wire, { type: 'session.removed', sessionId: request.params.sessionId })); return null;
    });
    const ui = await screen(t, source === 'filter' ? 'HomeSessionsTab' : 'HostsView', { store: f.store });
    if (source === 'filter') await click(ui, 'View options');
    else {
      await click(ui, 'Desktop H');
      await click(ui, source === 'project' ? 'mobile' : 'Settings');
    }
    await click(ui, 'Archived sessions'); ui.refresh();
    const names = new Set(['Search repair', 'Recently archived', 'Bot work item', 'Archived elsewhere']);
    assert.deepEqual(ui.texts().filter(text => names.has(text)), source === 'project'
      ? ['Bot work item', 'Recently archived', 'Search repair']
      : ['Bot work item', 'Recently archived', 'Archived elsewhere', 'Search repair']);
    for (const hidden of ['Active session', 'Already with parent', 'Bot main', 'Subagent', 'Other computer archive']) absent(ui, hidden);
    visible(ui, '@helper');
    if (source === 'project') {
      absent(ui, 'Archived elsewhere'); await click(ui, "Show every project's"); visible(ui, 'Archived elsewhere');
    }
    if (action === 'restore') {
      let parent = ui.find('Bot work item').parent;
      while (parent?.children && !parent.children.some(node => node.type === 'Button' && node.args[0] === 'Restore')) parent = parent.parent;
      assert.ok(parent?.children, 'Bot work row has its own Restore control');
      const restore = parent.children.find(node => node.type === 'Button' && node.args[0] === 'Restore');
      await ui.click(restore); await settle(); ui.refresh();
      assert.deepEqual(f.rpc('sessions.unarchive').map(call => ({ host: call.hostId, params: call.params })), [{ host: 'H', params: { sessionId: 'bot-work' } }]);
      absent(ui, 'Bot work item'); visible(ui, 'Search repair');
    } else if (action === 'delete') {
      const actions = swipe(ui, 'Search repair', 'end'); await click(actions, 'Delete'); ui.refresh();
      assert.equal(f.rpc('sessions.delete').length, 0);
      await click(ui, 'Delete');
      assert.deepEqual(f.rpc('sessions.delete').map(call => ({ host: call.hostId, params: call.params })), [{ host: 'H', params: { sessionId: 'S' } }]);
      ui.refresh(); absent(ui, 'Search repair'); visible(ui, 'Recently archived');
    }
    assert.equal(f.calls.filter(call => call.hostId === 'H2').length, 0);
  });
}
