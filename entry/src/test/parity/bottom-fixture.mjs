import assert from 'node:assert/strict';
import { fixture, event, rawSession, agent, settle } from './entries-fixture.mjs';
import { paint } from './transcript-fixture.mjs';

// iOS a1961418 SessionScreen.swift:807-830. Bot approval is supplied by BotChatView,
// and its main-session origin cannot also be subagent.
export const bottomOrder = ['subagent', 'archived', 'gone', 'auth', 'offline', 'held', 'permission', 'composer'];
export const releasable = new Set(['archived', 'auth', 'offline', 'held', 'permission']);

function permission(id, name) {
  return { id: `entry-${id}`, kind: 'tool', title: name, description: 'Run the requested operation',
    status: 'pending', toolKind: 'execute', rawInput: '{"command":"pwd"}',
    permission: { requestId: `request-${id}`, options: [
      { id: 'allow', name: `Allow ${name}`, kind: 'allow_once' },
      { id: 'deny', name: `Deny ${name}`, kind: 'reject_once' },
    ] } };
}

export async function bottomFixture(t, states = [], { bot = false, waiting = true, source = 'ledger', session = {}, agents } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  assert.ok(!bot || !states.includes('subagent'), 'Bot main and subagent are different session origins');
  let view = rawSession({ createdAt: 1, config: [], commands: [], queue: [], queuePaused: false,
    origin: bot ? 'bot_main' : states.includes('subagent') ? 'subagent' : 'user',
    ...(states.includes('subagent') ? { parentId: 'parent' } : {}),
    ...(bot ? { bot: { botId: 'bot-1', role: 'main', homeHostId: 'H' } } : {}),
    status: states.includes('auth') ? 'auth_required' : states.includes('permission') ? 'awaiting_permission' : 'ready',
    heldOutside: states.includes('held'), ...session,
  });
  const mainAsk = permission('main', 'main operation');
  const entries = [agent('history', 'Transcript retained'), ...(states.includes('permission') ? [mainAsk] : [])];
  // archivedAt and worktree belong to SessionSummary, not SessionView.
  const summaryFields = {
    archivedAt: states.includes('archived') && !states.includes('subagent') ? 100 : null,
    worktree: states.includes('gone') ? { path: '/mobile-wt', branch: 'feature', base: 'main',
      baseOid: 'a'.repeat(40), state: 'gone' } : null,
    permissionCount: states.includes('permission') ? 1 : 0,
  };
  const f = fixture(t, { session: view, entries });
  let seq = 0;
  const work = new Map();
  const receive = (hostId, value) => {
    const update = event(f.clients.get(hostId).wire, value);
    assert.equal(update.error, undefined, `valid ${value.type} host event`);
    f.store.receiveUpdate(hostId, update);
  };
  const summary = () => receive('H', { type: 'session.summary', summary: { ...view, ...summaryFields } });
  const snapshot = (request, hostId) => {
    if (hostId === 'H') {
      assert.equal(request.params.sessionId, 'S');
      return { session: view, entries, seq };
    }
    const item = work.get(request.params.sessionId);
    assert.ok(item, 'the target host has the requested work session');
    return { session: item.session, entries: item.entries, seq: 0 };
  };
  f.replies.set('sessions.open', snapshot);
  f.replies.set('sessions.snapshot', snapshot);
  f.replies.set('agents.options', () => []);
  if (agents) {
    f.replies.set('agents.list', () => agents);
    await f.store.availableAgents('H');
  }
  if (states.includes('subagent')) {
    receive('H', { type: 'session.summary', summary: rawSession({ id: 'parent', title: 'Parent session', origin: 'user',
      archivedAt: states.includes('archived') ? 100 : null }) });
  }
  summary();

  function signal(value) {
    // The production host-state callback uses showHost to update selection and feeds.
    f.store.showHost({ id: 'H', hostKey: 'fixture', name: 'Desktop H', version: '0.1.13',
      platform: 'darwin', route: 'direct', addresses: [] }, value);
  }

  function workEvent(id, status = 'waiting_user') {
    const active = status === 'waiting_user';
    const session = rawSession({ id, title: `Work ${id}`, origin: 'bot_work',
      bot: { botId: 'bot-1', role: 'work', homeHostId: 'H', requestId: `work-${id}` },
      status: active ? 'awaiting_permission' : 'ready', permissionCount: active ? 1 : 0,
      createdAt: 1, config: [], commands: [], queue: [], queuePaused: false, updatedAt: Date.now() });
    work.set(id, { session, entries: active ? [permission(`work-${id}`, `work ${id}`)] : [] });
    if (source === 'summary' || !active) receive('H2', { type: 'session.summary', summary: session });
    if (source === 'ledger') receive('H', { type: 'bot.request', request: {
      id: `work-${id}`, botId: 'bot-1', title: `Work ${id}`, prompt: 'Run operation', source: { kind: 'main' },
      targetHostId: 'H2', targetHostName: 'Desktop H2', targetPlatform: 'darwin', projectPath: '/mobile',
      projectName: 'mobile', agentId: 'codex', scope: { level: 'commands', web: false }, worktree: false,
      sessionId: id, status, createdAt: 1, updatedAt: Date.now(),
    } });
  }

  if (bot) {
    f.addHost('H2');
    receive('H', { type: 'bot.changed', bot: { id: 'bot-1', name: 'Helper', handle: 'helper', agentId: 'codex',
      mainSessionId: 'S', paused: false, avatar: { kind: 'preset', preset: 'architect', palette: 'fox' } } });
    if (waiting) workEvent('S');
  }
  if (states.includes('offline')) signal('offline');
  const opened = [];
  const ui = paint(t, bot ? 'BotChatPage' : 'SessionDetailPage', { store: f.store, sessionId: f.id,
    hostId: 'H', botId: 'bot-1', onOpenSession: id => opened.push(id) });
  await ui.settle();

  async function release(state) {
    assert.ok(releasable.has(state), `${state} has a real release transition`);
    if (state === 'offline') {
      signal('connected');
      await f.store.retrySession(f.id);
    } else {
      assert.ok(f.store.isHostConnected('H'), 'a host response cannot arrive while its connection is offline');
      if (state === 'archived') {
        summaryFields.archivedAt = null;
        summary();
      } else if (state === 'permission') {
        const permissionResult = { optionId: 'allow', kind: 'allow_once', name: 'Allowed' };
        entries[1] = { ...mainAsk, status: 'completed', permissionResult };
        view = { ...view, status: 'ready' };
        summaryFields.permissionCount = 0;
        f.patch(++seq, [{ op: 'entry.update', id: mainAsk.id, changes: { status: 'completed', permissionResult } },
          { op: 'session.update', changes: { status: 'ready' } }]);
        summary();
      } else {
        const changes = state === 'auth' ? { status: states.includes('permission') ? 'awaiting_permission' : 'ready' }
          : { heldOutside: false };
        view = { ...view, ...changes };
        f.patch(++seq, [{ op: 'session.update', changes }]);
      }
    }
    await ui.settle();
  }
  return { ...f, ui, opened, workEvent, signal, release };
}

function descendants(node) { return [node, ...node.children.flatMap(descendants)]; }

export function bottomNodes(ui) {
  const scroll = ui.nodes().find(node => node.type === 'Scroll' && node.attrs.id === 'transcript:H%2FS');
  assert.ok(scroll, 'the main chat transcript is mounted');
  // SessionDetailPage places its bottom area after the transcript's weighted
  // Stack. Exclude its header and the entire scrolling conversation.
  const area = scroll.parent;
  assert.equal(area.attrs.layoutWeight, 1, 'locate the transcript layout boundary');
  const siblings = area.parent.children;
  const nodes = siblings.slice(siblings.indexOf(area) + 1).flatMap(descendants);
  let detail = scroll;
  while (detail && detail.type !== 'SessionDetailPage') detail = detail.parent;
  const detailColumn = detail?.parent;
  const overlay = detailColumn?.parent;
  if (detailColumn?.type === 'Column' && overlay?.type === 'Stack' && overlay.args[0]?.alignContent === 'Bottom') {
    nodes.push(...overlay.children.slice(overlay.children.indexOf(detailColumn) + 1).flatMap(descendants));
  }
  return nodes;
}

const markers = {
  subagent: 'Read-only', archived: 'This session is archived and no longer takes messages.',
  gone: "This session's worktree and its branch were removed, so it can't continue.",
  auth: 'Sign in to', offline: 'Desktop H is not connected',
  held: 'This session is open in a terminal', permission: 'Allow main operation',
  'bot approval': 'Message Bot',
};

export function expectBottom(ui, state) {
  const nodes = bottomNodes(ui);
  const text = bottomText(ui);
  if (state === 'composer') {
    assert.equal(nodes.filter(node => node.type === 'TextArea').length, 1, 'the bottom contains one message editor');
  } else {
    assert.ok(text.includes(markers[state]), `Expected ${state} in bottom area. Bottom text: ${text}`);
    assert.equal(nodes.filter(node => node.type === 'TextArea').length, 0, `${state} replaces ordinary message input`);
  }
  for (const [other, marker] of Object.entries(markers)) {
    if (other !== state) assert.ok(!text.includes(marker), `${other} must give way to ${state}`);
  }
  const action = { archived: 'Restore', gone: 'Archive', permission: 'Allow main operation', 'bot approval': 'Message Bot' }[state];
  if (action) {
    let node = nodes.find(node => node.args[0] === action || node.attrs.accessibilityText === action);
    while (node && nodes.includes(node) && typeof node.attrs.onClick !== 'function') node = node.parent;
    assert.ok(node && nodes.includes(node), `${action} is an action in the bottom area`);
  }
  if (state === 'auth') assert.ok(text.includes('Sign in on') && text.includes('Desktop H'));
  if (state === 'held') assert.ok(text.includes('/exit'));
}

export function bottomText(ui) {
  return bottomNodes(ui).filter(node => ['Text', 'Span', 'Button'].includes(node.type))
    .map(node => typeof node.args[0] === 'string' ? node.args[0] : '').join(' ').replace(/\s+/g, ' ');
}

export async function bottomClick(ui, label) {
  const target = bottomNodes(ui).find(node => node.args[0] === label || node.attrs.accessibilityText === label);
  assert.ok(target, `Expected bottom action ${label}`);
  await ui.click(target);
  await settle();
  ui.refresh();
}
