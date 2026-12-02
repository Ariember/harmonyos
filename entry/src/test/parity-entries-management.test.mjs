import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { fixture, screen, visible, absent, click, change, settle, agent, human, rawSession, deferred, event, response } from './parity/entries-fixture.mjs';
import { seedTask, taskSession } from './parity/entries-records.mjs';
import { notificationChoices } from './parity/entries-notification-choices.mjs';
import { nativeBoundary } from './parity/workspace-native.mjs';
import { bottomFixture, bottomNodes, bottomText, bottomClick, expectBottom } from './parity/bottom-fixture.mjs';

async function detail(t, options = {}, boundary) {
  const f = fixture(t, options);
  const routes = [];
  const ui = await screen(t, 'SessionDetailPage', { store: f.store, sessionId: f.id,
    onOpenSession: id => routes.push(id), onOpenBot: (host, bot) => routes.push([host, bot]),
    onBack: () => routes.push('back') }, boundary ? {
      view: new (boundary.load('pages/SessionDetailPage.ets').SessionDetailPage.View)(),
    } : {});
  return { ...f, ui, routes };
}
async function menu(t, options = {}, boundary) {
  const f = await detail(t, options, boundary);
  await click(f.ui, 'Search repair');
  return f;
}

function summaryEvent(f, summary, hostId = 'H') {
  f.store.receiveUpdate(hostId, event(f.clients.get(hostId).wire, { type: 'session.summary', summary }));
}

function row(ui, title) {
  let node = ui.find(title);
  assert.ok(node, `Expected session row ${title}`);
  while (node && node.type !== 'ListItem') node = node.parent;
  assert.ok(node, `Expected list item for ${title}`);
  return node;
}

function descendants(node) { return node.children.flatMap(child => [child, ...descendants(child)]); }

async function reopenMenu(ui) {
  if (!ui.find('Copy session ID')) await click(ui, 'Search repair');
}

for (const dismiss of ['title', 'outside']) test(`M01 title menu shows agent/model/tokens and dismisses by ${dismiss}`, async t => {
  const f = await menu(t, { session: { model: 'gpt-5', tokensUsed: 1234 } });
  visible(f.ui, 'Codex');
  assert.ok(f.ui.texts().some(text => text.includes('gpt-5')));
  assert.ok(f.ui.texts().some(text => text.includes('1,234') || text.includes('1234')));
  assert.ok(f.ui.nodes().some(node => ['Scroll', 'List'].includes(node.type)), 'menu must scroll');
  if (dismiss === 'title') await click(f.ui, 'Search repair');
  else {
    const outside = f.ui.nodes().find(node => node.attrs.onClick && node.attrs.backgroundColor === f.ui.instance.palette.scrim);
    assert.ok(outside, 'outside dismissal target');
    await f.ui.click(outside);
  }
  absent(f.ui, 'Rename…');
  assert.deepEqual(f.calls, []);
});

test('M02 child navigates to same-host parent and hides independent management', async t => {
  const f = await menu(t, { session: { parentId: 'parent' } });
  f.store.sessions.push({ ...f.store.activeSummary, id: 'H/parent', title: 'Parent' });
  f.ui.refresh();
  absent(f.ui, 'Pin'); absent(f.ui, 'Archive'); absent(f.ui, 'Remove worktree…');
  await click(f.ui, 'Back to Parent');
  assert.deepEqual(f.routes, ['H/parent']);
});

async function subagent(t, session, online = true) {
  const f = await bottomFixture(t, ['subagent', ...(online ? [] : ['offline'])], { session });
  f.addHost('H2');
  summaryEvent(f, rawSession({ origin: 'subagent', parentId: 'parent', title: 'Other child' }), 'H2');
  summaryEvent(f, rawSession({ id: 'parent', title: 'Other parent' }), 'H2');
  f.store.selectedHostId = 'H2';
  await f.ui.settle();
  return f;
}

function bottomControl(ui, label) {
  return bottomNodes(ui).find(node => node.args[0] === label || node.attrs.accessibilityText === label);
}

function isEnabled(node) {
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) {
    if (ancestor.attrs?.enabled === false) return false;
  }
  return true;
}

function contextLine(ui, label, tokens, percent) {
  let line = ui.find(label);
  assert.ok(line, `Context shows ${label}`);
  while (line && line.type !== 'Row') line = line.parent;
  assert.ok(line, `${label} has its own value row`);
  const values = descendants(line).filter(node => ['Text', 'Span'].includes(node.type)).map(node => node.args[0]);
  assert.ok(values.includes(String(tokens)), `${label} shows ${tokens} tokens`);
  assert.ok(values.includes(percent), `${label} shows ${percent}`);
}

for (const parentId of [undefined, 'parent']) test(`M03 ordinary title opens its menu parent=${parentId ?? 'none'}`, async t => {
  const f = await detail(t, { session: { origin: 'user', parentId } });
  await click(f.ui, 'Search repair');
  visible(f.ui, 'Rename…');
});

test('M03 subagent title shows its owner and tapping it never opens the ordinary menu', async t => {
  const { ui } = await subagent(t, { status: 'ready' });
  const title = ui.find('Search repair');
  assert.ok(title, 'the child title is visible');
  let header = title;
  while (header && header.type !== 'SessionHeader') header = header.parent;
  assert.ok(header, 'the child title belongs to the session header');
  const heading = descendants(header).filter(node => ['Text', 'Span'].includes(node.type))
    .map(node => node.args[0]).join(' ').replace(/\s+/g, ' ');
  // SessionScreen's subagent title is a passive SessionTitleLabel. Dispatch any
  // installed handler to catch an accidental ordinary menu, otherwise a tap is inert.
  let target = title;
  while (target?.attrs && !target.attrs.onClick && !target.attrs.bindMenu) target = target.parent;
  if (target?.attrs) await ui.click(title);
  absent(ui, 'Rename…'); absent(ui, 'Archive');
  assert.ok(!ui.nodes().some(node => node.type === 'Menu'), 'the subagent title has no session menu');
  assert.match(heading, /Sub-agent of Parent session/);
  assert.ok(!heading.includes('Other parent'), 'the title resolves its parent on H');
});

test('M03 subagent bottom identifies its same-host parent and is read-only', async t => {
  const { ui } = await subagent(t, { status: 'ready' });
  expectBottom(ui, 'subagent');
  const text = bottomText(ui);
  assert.ok(text.includes('Search repair') && text.includes('sub-agent of Parent session'));
  assert.ok(text.includes('Done') && !text.includes('Other child') && !text.includes('Other parent'));
});

// A missing SubagentInfo is valid on older hosts. When present, its canCancel
// and stateKnown fields are required by the fixed iOS decoder.
for (const status of ['running', 'awaiting_permission', 'starting', 'ready', 'failed', 'closed', 'auth_required']) {
  for (const canCancel of [undefined, false, true]) for (const online of [false, true]) {
    test(`M03 Stop status=${status} canCancel=${canCancel ?? 'unset'} online=${online}`, async t => {
      const f = await subagent(t, { status, usage: { used: 25, size: 100 },
        ...(canCancel === undefined ? {} : { subagent: { canCancel, stateKnown: true } }) }, online);
      const stop = bottomControl(f.ui, 'Stop');
      const offered = ['running', 'awaiting_permission'].includes(status) && canCancel !== false;
      assert.equal(Boolean(stop), offered, 'only cancellable running states offer Stop in the bottom bar');
      const contextShown = Boolean(bottomControl(f.ui, '25%'));
      if (offered) {
        assert.equal(isEnabled(stop), online, 'Stop is disabled while the source host is offline');
        await bottomClick(f.ui, 'Stop');
      }
      assert.deepEqual(f.rpc('sessions.cancel').map(call => [call.hostId, call.params]),
        offered && online ? [['H', { sessionId: 'S' }]] : [], 'Stop targets the raw child ID on its source host');
      assert.equal(contextShown, !offered, 'valid context appears when the Stop condition is false');
      assert.equal(bottomNodes(f.ui).filter(node => node.type === 'TextArea').length, 0, 'subagents have no message editor');
      const state = ['running', 'awaiting_permission'].includes(status) ? 'Running' : status === 'failed' ? 'Failed' : 'Done';
      assert.ok(bottomText(f.ui).includes(state), `the bottom reports ${state}`);
    });
  }
}

for (const [name, usage] of [['missing', undefined], ['null', null], ['zero size', { used: 25, size: 0 }],
  ['negative size', { used: 25, size: -1 }]]) {
  for (const status of ['ready', 'running']) test(`M03 ${status} hides context for ${name}`, async t => {
    const { ui } = await subagent(t, { status, usage, subagent: { canCancel: false, stateKnown: true } });
    assert.equal(Boolean(bottomControl(ui, 'Stop')), false, 'Stop is absent when canCancel is false');
    assert.ok(!bottomNodes(ui).some(node => /\d+%/.test(String(node.args[0])) || /Context.*used/.test(node.attrs.accessibilityText ?? '')),
      'a context percentage needs usage.size > 0');
    assert.equal(bottomNodes(ui).filter(node => node.type === 'TextArea').length, 0);
  });
}

for (const [used, size, percent, remaining, remainingPercent] of [
  [25, 100, '25%', 75, '75%'], [0, 100, '0%', 100, '100%'], [125, 100, '125%', 0, '0%'],
]) for (const status of ['starting', 'ready', 'failed', 'running', 'awaiting_permission']) for (const online of [false, true]) {
  test(`M03 context ${used}/${size} status=${status} canCancel=false online=${online}`, async t => {
    const f = await subagent(t, { status, usage: { used, size }, subagent: { canCancel: false, stateKnown: true } }, online);
    assert.equal(Boolean(bottomControl(f.ui, 'Stop')), false, 'Stop is absent when canCancel is false');
    assert.ok(bottomControl(f.ui, percent), `the bottom exposes ${percent} from the child session usage`);
    const editors = bottomNodes(f.ui).filter(node => node.type === 'TextArea').length;
    await bottomClick(f.ui, percent);
    visible(f.ui, 'Context');
    contextLine(f.ui, 'Used', used, percent);
    contextLine(f.ui, 'Remaining', remaining, remainingPercent);
    assert.equal(editors, 0, 'the percentage replaces the child composer');
    assert.equal(f.rpc('sessions.context').length, 0, 'subagent context reads its reported usage without requesting a breakdown');
  });
}

for (const entry of ['title', 'breadcrumb']) for (const existingTask of [false, true]) {
  test(`M04 task step ${entry} returns to task-1 with existingTask=${existingTask}`, async t => {
    const f = fixture(t, { session: taskSession() });
    seedTask(f, 'H');
    const ui = await screen(t, 'Index', { store: f.store, viewportWidth: 390 });
    if (existingTask) {
      // Establish the previous screen through its actual task entry.
      f.store.closeSession(); ui.refresh();
      await click(ui, 'Review task'); await click(ui, 'Review step');
    } else {
      ui.instance.openStandaloneSession(f.id); await settle(); ui.refresh();
    }
    visible(ui, 'Review step'); visible(ui, 'task/review');
    if (entry === 'title') {
      await click(ui, 'Review step');
      absent(ui, 'Pin'); absent(ui, 'Archive'); absent(ui, 'Delete…');
      await click(ui, 'Open Review task');
    } else await click(ui, 'Back to Review task');
    visible(ui, 'Review task');
    const taskReads = f.rpc('tasks.get');
    assert.ok(taskReads.length > 0, 'the destination task is loaded');
    assert.ok(taskReads.every(call => call.hostId === 'H' && call.params.taskId === 'task-1'));
    if (existingTask) {
      await click(ui, 'Back');
      assert.equal(ui.instance.overlayRoute, 'none', 'returning to the existing task must pop the step');
      absent(ui, 'Back to Review task');
    }
  });
}

for (const botExists of [false, true]) for (const outcome of ['success', 'refused', 'not detached']) {
  test(`M05 Bot work session botExists=${botExists} ${outcome}`, async t => {
    const botSession = rawSession({ origin: 'bot_work', bot: { botId: 'bot-1', role: 'work', requestId: 'work-1' } });
    const f = await detail(t, { session: botSession });
    f.addHost('H2');
    summaryEvent(f, botSession);
    summaryEvent(f, botSession, 'H2');
    if (botExists) f.store.bots.push(parseBotView({ id: 'bot-1', name: 'Helper', handle: 'helper', agentId: 'codex',
      mainSessionId: 'main', paused: false, avatar: { kind: 'preset', preset: 'fox', palette: 'amber' } }, 'H'));
    const receipt = deferred(); t.after(() => receipt.resolve({ ok: false }));
    f.replies.set('bots.detachSession', () => receipt.promise);
    const list = await screen(t, 'HomeSessionsTab', { store: f.store });
    absent(list, 'Search repair');
    await click(f.ui, 'Search repair');
    if (botExists) visible(f.ui, 'Open Bot chat'); else absent(f.ui, 'Open Bot chat');
    visible(f.ui, 'Move to regular session');
    const action = f.ui.click('Move to regular session');
    await settle(); f.ui.refresh();
    assert.deepEqual(f.rpc('bots.detachSession').map(({ hostId, params }) => ({ hostId, params })),
      [{ hostId: 'H', params: { sessionId: 'S' } }]);
    absent(f.ui, 'Moved to regular sessions');
    if (outcome === 'refused') receipt.reject(new HostCallError('internal', 'Detach refused'));
    else receipt.resolve({ ok: outcome === 'success' });
    await action; await settle();
    if (outcome === 'success') summaryEvent(f, rawSession({ origin: 'user', bot: null }));
    f.ui.refresh(); list.refresh();
    if (outcome === 'success') {
      visible(f.ui, 'Moved to regular sessions');
      visible(list, 'Search repair');
      assert.equal(f.store.sessions.find(item => item.id === 'H/S')?.origin, 'user');
      await reopenMenu(f.ui);
      absent(f.ui, 'Move to regular session'); absent(f.ui, 'Open Bot chat');
      visible(f.ui, 'Pin');
    } else {
      absent(f.ui, 'Moved to regular sessions'); absent(list, 'Search repair');
      assert.equal(f.store.botSessions.find(item => item.id === f.id)?.origin, 'bot_work');
      if (outcome === 'refused') assert.ok(f.ui.texts().some(text => text.includes('Detach refused')));
    }
    assert.equal(f.store.botSessions.find(item => item.id === 'H2/S')?.origin, 'bot_work');
  });
}
test('M05 Bot main chat exposes its own management menu', async t => {
  const f = fixture(t);
  f.store.bots = [parseBotView({ id: 'bot-1', name: 'Helper', handle: 'helper', agentId: 'codex',
    mainSessionId: 'S', paused: false, avatar: { kind: 'preset', preset: 'fox', palette: 'amber' } }, 'H')];
  const ui = await screen(t, 'BotChatPage', { store: f.store, hostId: 'H', botId: 'bot-1' });
  await click(ui, 'More');
  visible(ui, 'Pause'); visible(ui, 'Reset chat');
});

for (const finish of ['onSubmit', 'onBlur']) for (const [input, expected, count] of [
  ['  修复搜索  ', '修复搜索', 1], ['   ', null, 1], ['Search repair', 'Search repair', 0],
]) test(`M06 rename ${finish} ${JSON.stringify(input)}`, async t => {
  const f = await menu(t);
  await click(f.ui, 'Rename…');
  change(f.ui, 'TextInput', input);
  const inputNode = f.ui.nodes().find(node => node.type === 'TextInput');
  assert.equal(typeof inputNode.attrs[finish], 'function');
  inputNode.attrs[finish]();
  await settle(); f.ui.refresh();
  const calls = f.rpc('sessions.rename');
  assert.equal(calls.length, count);
  if (count) assert.deepEqual(calls[0].params, { sessionId: 'S', title: expected });
});

for (const pinnedAt of [undefined, 10]) test(`M07 pin toggle pinnedAt=${pinnedAt}`, async t => {
  const f = await menu(t, { session: { pinnedAt } });
  summaryEvent(f, rawSession({ id: 'newer', title: 'Newer session', updatedAt: 1000 }));
  const list = await screen(t, 'HomeSessionsTab', { store: f.store });
  const pinned = pinnedAt === undefined;
  const receipt = deferred(); t.after(() => receipt.resolve(null));
  f.replies.set('sessions.pin', () => receipt.promise);
  const label = pinned ? 'Pin' : 'Unpin'; visible(f.ui, label);
  const action = f.ui.click(label); await settle();
  assert.deepEqual(f.rpc('sessions.pin').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S', pinned } }]);
  receipt.resolve(null); await action; await settle();
  summaryEvent(f, rawSession({ pinnedAt: pinned ? 100 : null }));
  list.refresh(); f.ui.refresh();
  const titles = list.texts().filter(text => ['Search repair', 'Newer session'].includes(text));
  assert.deepEqual(titles, pinned ? ['Search repair', 'Newer session'] : ['Newer session', 'Search repair']);
  assert.equal(descendants(row(list, 'Search repair')).some(node => node.type === 'KettuIcon' && node.args[0].icon === 'pin'), pinned);
  await reopenMenu(f.ui); visible(f.ui, pinned ? 'Unpin' : 'Pin'); absent(f.ui, label);
});

for (const source of ['H', 'H2']) for (const capability of [true, false, undefined]) for (const refused of [false, true]) {
  test(`M08 Fork source=${source} agent capability=${capability} refused=${refused}`, async t => {
    const f = fixture(t); f.addHost('H2');
    f.replies.set('agents.list', (_request, hostId) => [{ id: 'codex', name: 'Codex',
      capabilities: hostId === source && capability === undefined ? undefined :
        { forkSession: hostId === source ? capability : capability === false } }]);
    await f.store.refreshHostBotMeta('H'); await f.store.refreshHostBotMeta('H2');
    await f.store.openSession(`${source}/S`);
    const routes = [];
    const ui = await screen(t, 'SessionDetailPage', { store: f.store, sessionId: `${source}/S`,
      onOpenSession: id => routes.push(id) });
    f.replies.set('sessions.fork', () => {
      if (refused) throw new HostCallError('internal', 'Fork refused');
      return rawSession({ id: 'forked', title: 'Forked session' });
    });
    await click(ui, 'Search repair');
    if (capability === false) { absent(ui, 'Fork'); assert.equal(f.rpc('sessions.fork').length, 0); return; }
    await click(ui, 'Fork');
    assert.deepEqual(f.rpc('sessions.fork').map(({ hostId, params }) => ({ hostId, params })),
      [{ hostId: source, params: { sessionId: 'S' } }]);
    assert.deepEqual(routes, refused ? [] : [`${source}/forked`]);
    if (refused) {
      assert.equal(f.store.activeSessionId, `${source}/S`);
      assert.ok(ui.texts().some(text => text.includes('Fork refused')));
    }
  });
}

test('M09 New sub-session carries source host and parent', async t => {
  const f = await menu(t);
  await click(f.ui, 'New sub-session');
  const form = f.ui.nodes().find(node => node.type.includes('SubSession'));
  assert.ok(form, 'new sub-session form');
  assert.equal(form.args[0].hostId, 'H');
  assert.equal(form.args[0].parentId, 'S');
});

for (const attention of ['unread', 'none', 'permission', 'error']) test(`M10 attention=${attention}`, async t => {
  const f = await menu(t, { session: { attention } });
  const list = await screen(t, 'HomeSessionsTab', { store: f.store });
  const receipt = deferred(); t.after(() => receipt.resolve(null));
  f.replies.set('sessions.markUnread', () => receipt.promise);
  const unread = attention !== 'unread';
  const label = unread ? 'Mark as unread' : 'Mark as read'; visible(f.ui, label);
  const action = f.ui.click(label); await settle();
  assert.deepEqual(f.rpc('sessions.markUnread').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S', unread } }]);
  receipt.resolve(null); await action; await settle();
  summaryEvent(f, rawSession({ attention: unread ? 'unread' : 'none' }));
  list.refresh(); f.ui.refresh();
  assert.equal(list.find('Search repair').attrs.fontWeight, unread ? 'Bold' : 'Medium');
  assert.equal(f.store.activeSummary.unread, unread);
  await reopenMenu(f.ui); visible(f.ui, unread ? 'Mark as read' : 'Mark as unread'); absent(f.ui, label);
});

for (const muted of [undefined, false, true]) for (const outcome of ['success', 'refused']) {
  test(`M11 host notification choices muted=${muted} ${outcome}`, async t => {
    const f = await detail(t); f.addHost('H2');
    const notifications = notificationChoices(f);
    notifications.seed('H', muted === undefined ? undefined : muted ? ['other-session', 'S'] : ['other-session']);
    notifications.seed('H2', muted ? ['other-host-session'] : ['other-host-session', 'S']);
    await notifications.load('H'); await notifications.load('H2');
    const other = notifications.state('H2');
    await click(f.ui, 'Search repair');
    if (muted === undefined) {
      absent(f.ui, 'Mute'); absent(f.ui, 'Unmute'); assert.equal(f.rpc('notifications.set').length, 0); return;
    }
    const before = notifications.state('H');
    const receipt = notifications.holdNextSet('H'); t.after(() => receipt.resolve());
    const label = muted ? 'Unmute' : 'Mute'; visible(f.ui, label);
    const action = f.ui.click(label); await settle(); f.ui.refresh();
    const nextMuted = muted ? ['other-session'] : ['other-session', 'S'];
    assert.deepEqual(f.rpc('notifications.set').map(({ hostId, params }) => ({ hostId, params })),
      [{ hostId: 'H', params: { choices: { muted: nextMuted } } }]);
    assert.deepEqual(notifications.state('H'), before, 'state waits for the host receipt');
    await reopenMenu(f.ui); visible(f.ui, label);
    if (outcome === 'refused') receipt.reject(new HostCallError('internal', 'Mute refused'));
    else receipt.resolve();
    await action; await settle(); f.ui.refresh(); await reopenMenu(f.ui);
    visible(f.ui, outcome === 'refused' ? label : muted ? 'Mute' : 'Unmute');
    absent(f.ui, outcome === 'refused' ? muted ? 'Mute' : 'Unmute' : label);
    assert.deepEqual(notifications.state('H'), outcome === 'refused' ? before :
      { ...before, choices: { ...before.choices, muted: nextMuted } });
    assert.deepEqual(notifications.state('H2'), other);
  });
}

test('notification choices fixture holds receipts and preserves host-scoped choices', async t => {
  const f = fixture(t); f.addHost('H2');
  const notifications = notificationChoices(f);
  notifications.seed('H', ['other-session']); notifications.seed('H2', ['S']);
  await notifications.load('H'); await notifications.load('H2');
  const before = notifications.state('H');
  const receipt = notifications.holdNextSet('H');
  const reply = f.clients.get('H').call(f.wire.request('notifications.set', { choices: { muted: ['other-session', 'S'] } }));
  await settle(); assert.deepEqual(notifications.state('H'), before);
  receipt.resolve(); const update = await reply;
  assert.deepEqual(update.result, { ...before, choices: { ...before.choices, muted: ['other-session', 'S'] } });
  assert.deepEqual(notifications.state('H2').choices.muted, ['S']);
  const refused = notifications.holdNextSet('H');
  const failed = f.clients.get('H').call(f.wire.request('notifications.set', { choices: { muted: [] } }));
  refused.reject(new HostCallError('internal', 'Mute refused'));
  await assert.rejects(failed, /Mute refused/);
  assert.deepEqual(notifications.state('H').choices.muted, ['other-session', 'S']);
});

const pr = number => ({ number, url: `https://github.com/KettuAI/harmonyos/pull/${number}`, owner: 'KettuAI', repo: 'harmonyos', state: 'open' });
for (const [name, session, number] of [
  ['empty', { prs: [] }, undefined], ['one', { prs: [pr(1)] }, 1],
  ['many first', { prs: [pr(1), pr(2)] }, 1], ['many second', { prs: [pr(1), pr(2)] }, 2],
  ['legacy', { pr: pr(3) }, 3],
  ['invalid legacy', { pr: { number: 4, url: 'https://example.com/pull/4' } }, undefined],
]) test(`M12 PR ${name} opens its selected GitHub address`, async t => {
  const f = await menu(t, { session });
  f.replies.set('git.pullRequest', () => ({ ...pr(number), title: `Review ${number}`,
    base: 'main', head: 'fix', author: null, checks: { state: 'none', passed: 0, failed: 0, pending: 0, runs: [] },
    review: null, mergeable: 'clean', updatedAt: 100, createdAt: 90, additions: 1, deletions: 0, changedFiles: 1 }));
  if (number === undefined) {
    absent(f.ui, 'Pull requests');
    assert.ok(!f.ui.texts().some(text => text.startsWith('Open pull request #')));
    assert.deepEqual(f.ui.links, []); assert.equal(f.rpc('git.pullRequest').length, 0); return;
  }
  if (name.startsWith('many')) {
    visible(f.ui, '2');
    await click(f.ui, 'Pull requests'); visible(f.ui, '#1'); visible(f.ui, '#2');
    await click(f.ui, 'Back'); visible(f.ui, 'Copy session ID');
    await click(f.ui, 'Pull requests'); await click(f.ui, `#${number}`);
  } else await click(f.ui, `Open pull request #${number}`);
  assert.deepEqual(f.rpc('git.pullRequest').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { url: pr(number).url } }]);
  visible(f.ui, `Review ${number}`);
  await click(f.ui, 'Open on GitHub');
  assert.deepEqual(f.ui.links, [], 'Opening GitHub waits for link confirmation');
  await click(f.ui, 'Open');
  assert.deepEqual(f.ui.links, [pr(number).url]);
});

for (const status of ['running', 'awaiting_permission', 'ready', 'closed']) {
  test(`M13 Stop ${status}`, async t => {
    const f = await detail(t, { session: { status } });
    await click(f.ui, 'More');
    if (['running', 'awaiting_permission'].includes(status)) {
      await click(f.ui, 'Stop');
      assert.deepEqual(f.rpc('sessions.cancel').map(call => call.params), [{ sessionId: 'S' }]);
    } else { absent(f.ui, 'Stop'); assert.equal(f.calls.length, 0); }
  });
}

for (const [name, options, available] of [
  ['failed', { session: { status: 'failed' } }, true],
  ['session error', { session: { error: 'Failure' } }, true],
  ['last notice', { entries: [{ id: 'error', kind: 'notice', severity: 'error', title: 'Failure' }] }, true],
  ['successful', {}, false], ['running', { session: { status: 'running', error: 'Failure' } }, false],
  ['offline', { signal: 'offline', session: { status: 'failed' } }, false],
]) test(`M14 Retry ${name}`, async t => {
  const f = await detail(t, options);
  await click(f.ui, 'More');
  visible(f.ui, 'Reload');
  if (available) {
    await click(f.ui, 'Retry turn');
    assert.deepEqual(f.rpc('sessions.retry').map(call => call.params), [{ sessionId: 'S' }]);
    assert.equal(f.rpc('sessions.open').length, 0);
  } else absent(f.ui, 'Retry turn');
});

test('M15 copy raw session ID and report copying', async t => {
  const boundary = nativeBoundary();
  const f = await menu(t, {}, boundary);
  await click(f.ui, 'Copy session ID');
  assert.deepEqual(boundary.clipboard, ['S']);
  visible(f.ui, 'Copied the session ID');
  assert.equal(f.calls.length, 0, 'copying is local');
});

for (const [folder, directory, acpSessionId, quotedId] of [
  ['/repo', 'cd /repo', 'acp-1', 'acp-1'],
  ['/my repo', "cd '/my repo'", 'acp-1', 'acp-1'],
  ["/sam's repo", "cd '/sam'\\''s repo'", "acp's id", "'acp'\\''s id'"],
  ['C:\\my repo', 'pushd "C:\\my repo"', 'acp-1', 'acp-1'],
  ['C:/repo', 'pushd C:/repo', 'acp-1', 'acp-1'],
  ['\\\\server\\share', 'pushd \\\\server\\share', 'acp-1', 'acp-1'],
  ['\\\\server\\my share', 'pushd "\\\\server\\my share"', 'acp "id"', '"acp ""id"""'],
]) for (const agentId of ['claude-code', 'codex']) test(`M16 resume ${agentId} ${folder}`, async t => {
  const boundary = nativeBoundary();
  const f = await menu(t, { session: { agentId, folder, projectPath: '/project-root', acpSessionId } }, boundary);
  await click(f.ui, 'Copy resume command');
  assert.deepEqual(boundary.clipboard, [`${directory} && ${agentId === 'codex' ? 'codex resume' : 'claude --resume'} ${quotedId}`]);
  visible(f.ui, 'Copied the resume command');
  assert.equal(f.calls.length, 0);
});
for (const [agentId, acpSessionId] of [['codex~team', 'acp'], ['other', 'acp'], ['codex', undefined]]) {
  test(`M16 unavailable resume ${agentId} id=${acpSessionId}`, async t => {
    const f = await menu(t, { session: { agentId, acpSessionId } });
    absent(f.ui, 'Copy resume command');
  });
}

for (const undo of [false, true]) test(`M17 archive returns to the list, undo=${undo}`, async t => {
  const f = fixture(t, { entries: [agent('history', 'Earlier result')] });
  f.store.closeSession();
  const ui = await screen(t, 'Index', { store: f.store, viewportWidth: 390 });
  await click(ui, 'Search repair'); visible(ui, 'Earlier result');
  await click(ui, 'Search repair'); await click(ui, 'Archive');
  assert.deepEqual(f.rpc('sessions.archive').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S' } }]);
  summaryEvent(f, rawSession({ archivedAt: 100 })); ui.refresh();
  absent(ui, 'Search repair'); absent(ui, 'Earlier result');
  assert.equal(f.store.activeSessionId, null);
  visible(ui, 'Undo');
  if (undo) {
    await click(ui, 'Undo');
    assert.deepEqual(f.rpc('sessions.unarchive').map(({ hostId, params }) => ({ hostId, params })),
      [{ hostId: 'H', params: { sessionId: 'S' } }]);
    summaryEvent(f, rawSession({ archivedAt: null })); ui.refresh();
    visible(ui, 'Search repair'); await click(ui, 'Search repair');
    visible(ui, 'Earlier result'); absent(ui, 'Restore');
    assert.ok(ui.nodes().some(node => node.type === 'TextArea'), 'restored session accepts input');
    assert.equal(f.rpc('sessions.retry').length, 0);
    assert.equal(f.rpc('sessions.send').length, 0);
  }
});

for (const signal of ['connected', 'offline']) test(`M17 archived detail Restore ${signal}`, async t => {
  const f = await detail(t, { session: { archivedAt: 100 }, signal, entries: [agent('history', 'Earlier result')] });
  f.receive(response(f.wire, f.wire.listSessions(), [rawSession({ archivedAt: 100 })]));
  const list = await screen(t, 'HomeSessionsTab', { store: f.store });
  visible(f.ui, 'Earlier result'); absent(list, 'Search repair');
  assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0);
  await click(f.ui, 'Restore');
  if (signal === 'offline') {
    assert.equal(f.rpc('sessions.unarchive').length, 0);
    assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0);
    absent(list, 'Search repair'); return;
  }
  assert.deepEqual(f.rpc('sessions.unarchive').map(({ hostId, params }) => ({ hostId, params })),
    [{ hostId: 'H', params: { sessionId: 'S' } }]);
  summaryEvent(f, rawSession({ archivedAt: null }));
  f.patch(1, [{ op: 'session.update', changes: { archivedAt: null } }]);
  f.ui.refresh(); list.refresh();
  visible(list, 'Search repair'); visible(f.ui, 'Earlier result'); absent(f.ui, 'Restore');
  assert.ok(f.ui.nodes().some(node => node.type === 'TextArea'), 'Restore makes the archived conversation writable');
  assert.equal(f.store.activeSessionId, 'H/S');
});

for (const outcome of ['cancel', 'confirm', 'refused']) test(`M18 delete ${outcome}`, async t => {
  const f = await menu(t);
  f.replies.set('sessions.delete', () => { if (outcome === 'refused') throw new Error('Delete refused'); return null; });
  await click(f.ui, 'Delete…');
  assert.equal(f.rpc('sessions.delete').length, 0);
  await click(f.ui, outcome === 'cancel' ? 'Cancel' : 'Delete');
  assert.equal(f.rpc('sessions.delete').length, outcome === 'cancel' ? 0 : 1);
  assert.deepEqual(f.routes, outcome === 'confirm' ? ['back'] : []);
  if (outcome === 'refused') assert.ok(f.ui.texts().some(text => text.includes('refused')));
});

async function removal(t, inspection) {
  const f = await menu(t, { session: { worktree: { state: 'ready', path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123' } } });
  f.replies.set('worktrees.inspect', () => {
    if (inspection instanceof Error) throw inspection;
    if (inspection instanceof Promise) return inspection;
    return { exists: true, branchExists: true, head: 'abc123', uncommitted: 0, unpushed: 0, merged: true, others: [], ...inspection };
  });
  f.replies.set('git.changes', () => Array.from({ length: 10 }, (_, i) => ({ path: `file-${i}.txt`, status: 'modified', added: 1, removed: 0 })));
  await click(f.ui, 'Remove worktree…');
  return f;
}
for (const outcome of ['loading', 'failed', 'cancel']) test(`M19 worktree inspect ${outcome}`, async t => {
  const f = await removal(t, outcome === 'loading' ? new Promise(() => {}) : outcome === 'failed' ? new HostCallError('internal', 'Inspect refused') : {});
  assert.equal(f.rpc('worktrees.inspect').length, 1);
  assert.equal(f.rpc('worktrees.remove').length, 0);
  if (outcome === 'cancel') { await click(f.ui, 'Keep'); assert.equal(f.store.activeSessionId, f.id); }
  if (outcome === 'failed') visible(f.ui, 'Check again');
});
for (const [name, inspection, label] of [
  ['merged', { uncommitted: 0, merged: true, branch: 'kettu/fix' }, 'Remove worktree and branch'],
  ['unmerged', { uncommitted: 0, merged: false }, 'Remove worktree, keep branch'],
  ['uncommitted', { uncommitted: 10, merged: false }, 'Remove worktree'],
  ['unpushed', { uncommitted: 0, merged: false, unpushed: 3 }, 'Remove worktree'],
]) test(`M20 removal inspection ${name}`, async t => {
  const f = await removal(t, { ...inspection, others: [] });
  visible(f.ui, label);
  if (name === 'uncommitted') {
    assert.ok(f.ui.texts().some(text => text.includes('10 uncommitted')));
    for (let i = 0; i < 8; i++) visible(f.ui, `file-${i}.txt`);
    absent(f.ui, 'file-8.txt'); absent(f.ui, 'file-9.txt'); visible(f.ui, 'and 2 more');
  }
  if (name === 'unpushed') assert.ok(f.ui.texts().some(text => text.includes('3')));
});
for (const consent of [false, true, 'reinspect']) test(`M21 other-session stop consent ${consent}`, async t => {
  const f = await removal(t, { others: ['other'], uncommitted: 0, merged: false });
  const label = 'Remove worktree, keep branch';
  if (consent) await click(f.ui, 'Stop it and remove the worktree anyway');
  if (consent === 'reinspect') await click(f.ui, 'Check again');
  await click(f.ui, label);
  assert.equal(f.rpc('worktrees.remove').length, consent === true ? 1 : 0);
});
for (const outcome of ['conflict', 'failed', 'kept', 'gone']) test(`M22 removal result ${outcome}`, async t => {
  const f = await removal(t, { others: [], uncommitted: 0, merged: true });
  f.replies.set('worktrees.remove', () => {
    if (['conflict', 'failed'].includes(outcome)) throw new HostCallError(outcome === 'conflict' ? 'conflict' : 'internal', outcome);
    return rawSession({ worktree: { path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123', state: outcome === 'gone' ? 'gone' : 'removed' } });
  });
  await click(f.ui, 'Remove worktree and branch');
  assert.deepEqual(f.rpc('worktrees.remove')[0].params, { sessionId: 'S', branch: 'delete', expected: {
    exists: true, branchExists: true, head: 'abc123', uncommitted: 0, unpushed: 0, merged: true,
  } });
  visible(f.ui, outcome === 'conflict' ? 'Check again' : outcome === 'failed' ? 'failed' : outcome === 'kept' ?
    "Removed the worktree. Kept the branch kettu/fix, since Git couldn't confirm it was merged." : 'Removed the worktree and the branch kettu/fix');
  assert.ok(f.store.getThread(f.id), 'conversation history remains available');
});

for (const state of ['creating', 'setup', 'setup-failed']) test(`M23 initial message waiting during ${state}`, async t => {
  const f = await detail(t, { session: { worktree: { state } }, entries: [human('first', 'Implement')] });
  visible(f.ui, state === 'creating' ? 'Creating the worktree…' : state === 'setup' ? 'Preparing the worktree…' : "Couldn't prepare the worktree");
  visible(f.ui, 'Implement');
  if (state === 'creating') absent(f.ui, 'Show output'); else visible(f.ui, 'Show output');
});
for (const [failure, reason] of [
  [{ stage: 'copy', message: 'Copy refused', exitCode: null }, 'Copying the local files failed.'],
  [{ stage: 'setup', message: 'Interrupted', exitCode: null }, 'The setup command was stopped before it finished.'],
  [{ stage: 'setup', message: 'Setup failed', exitCode: 17 }, 'The setup command exited with code 17.'],
]) {
  for (const action of ['Show output', 'Retry', 'Skip and continue']) for (const outcome of ['success', 'refused']) {
    test(`M24 setup ${failure.stage} exit=${failure.exitCode} ${action} ${outcome}`, async t => {
      const worktree = { path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123', state: 'setup-failed', failure };
      const f = await detail(t, { session: { worktree }, entries: [human('first', 'Implement')] });
      const method = action === 'Retry' ? 'worktrees.retrySetup' : action === 'Skip and continue' ? 'worktrees.skipSetup' : 'worktrees.setupLog';
      f.replies.set(method, () => {
        if (outcome === 'refused') throw new HostCallError('internal', 'Operation refused by host');
        return action === 'Show output' ? { log: 'Setup output' } : null;
      });
      assert.ok(f.ui.texts().some(text => text.includes(reason)), `Failure explains ${reason}`);
      assert.ok(f.ui.texts().some(text => text.includes(failure.message)), 'host failure detail is shown');
      visible(f.ui, 'Implement');
      assert.ok(f.ui.texts().some(text => text.includes('Your first message waits until the worktree is ready.')));
      await click(f.ui, action);
      assert.deepEqual(f.rpc(method).map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
      if (outcome === 'refused') {
        assert.ok(f.ui.texts().some(text => text.includes('Operation refused by host')), 'failed action has visible feedback');
        if (action !== 'Show output') {
          visible(f.ui, "Couldn't prepare the worktree"); visible(f.ui, 'Retry'); visible(f.ui, 'Skip and continue');
          visible(f.ui, 'Implement');
        }
      } else if (action === 'Show output') visible(f.ui, 'Setup output');
      else {
        const next = { ...worktree, state: action === 'Retry' ? 'setup' : 'ready', failure: null };
        f.patch(1, [{ op: 'session.update', changes: { worktree: next } }]);
        summaryEvent(f, rawSession({ worktree: next })); f.ui.refresh();
        absent(f.ui, "Couldn't prepare the worktree"); visible(f.ui, 'Implement');
        if (action === 'Retry') visible(f.ui, 'Preparing the worktree…');
        else absent(f.ui, 'Skip and continue');
      }
      assert.equal(f.rpc('sessions.send').length, 0, 'the host owns the already queued first message');
      assert.equal(f.store.activeSessionId, 'H/S');
    });
  }
}
for (const state of ['missing', 'removed', 'gone']) test(`M25 worktree ${state} retains history and appropriate next action`, async t => {
  const f = await detail(t, { session: { worktree: { state } }, entries: [agent('history', 'Earlier result')] });
  visible(f.ui, 'Earlier result');
  if (state === 'gone') { visible(f.ui, 'Archive'); assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0); }
  else assert.ok(f.ui.texts().some(text => text.includes('next message') && text.includes('branch')));
});
