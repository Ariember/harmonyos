import assert from 'node:assert/strict';
import { LiveSessions } from '../../main/ets/state/LiveSessions.ts';
import { ConversationRows } from '../../../../kettu_kit/src/main/ets/model/Conversation.ts';
import { standardBotLimits, standardPermissionScope } from '../../../../kettu_kit/src/main/ets/model/BotModels.ts';
import { HostCallError, HostSessions } from '../../main/ets/state/HostSessions.ts';
import { arkModule } from './arkui.mjs';

export const host = { id: 'h1', name: 'Desk', platform: 'linux', connection: 'connected', signal: 'connected' };
export const session = {
  id: 's1', agentId: 'codex', projectPath: '/app', title: 'Release app',
  status: 'ready', attention: 'none', updatedAt: 100,
};
export const bot = (extra = {}) => ({
  hostId: 'h1', id: 'b1', name: 'Atlas', handle: 'atlas', description: 'Release helper',
  avatar: { kind: 'preset', preset: 'fox', palette: 'amber' }, agentId: 'codex',
  scope: standardPermissionScope(), limits: standardBotLimits(), targets: [], channels: {},
  paused: false, status: 'idle', activeCount: 0, needsYouCount: 0, todayCount: 0,
  createdAt: 1, updatedAt: 2, ...extra,
});
export const request = (extra = {}) => ({
  hostId: 'h1', id: 'r1', botId: 'b1', title: 'Ship app', source: { kind: 'app' },
  status: 'running', targetHostId: null, targetHostName: 'Desk', projectName: 'App',
  projectPath: '/app', sessionId: 'work1', createdAt: 1, updatedAt: 2, ...extra,
});
export const artifact = (extra = {}) => ({
  id: 'art1', hostId: 'h1', hostName: 'Desk', sessionId: 's1', project: '/app',
  title: 'Release notes', kind: 'document', version: 4, updatedAt: 100, writing: false, ...extra,
});
export const targets = [
  { hostId: null, name: 'Desk', platform: 'linux', online: true, isSelf: true,
    projects: [{ name: 'App', path: '/app' }], agents: [{ id: 'codex', name: 'Codex', ready: true, mcp: true }] },
  { hostId: 'h2', name: 'Remote', platform: 'linux', online: false, isSelf: false,
    projects: [{ name: 'Docs', path: '/docs' }], agents: [{ id: 'claude', name: 'Claude Code', ready: true, mcp: true }] },
];

export function snapshot(entries = [], extra = {}) {
  const wire = new LiveSessions('h1', 'Desk');
  const req = wire.snapshotSession('s1');
  const update = wire.receive({ type: 'response', id: req.id,
    result: { session: { ...session, ...extra.session }, entries, seq: 1, ...extra } });
  return { wire, update, thread: update.thread, rows: new ConversationRows().build(update.thread.entries) };
}

// Explicit AppStore ports let tests observe production component calls and host failures.
export function storeFixture(extra = {}) {
  const calls = [];
  const currentBot = extra.bots?.[0] ?? bot();
  const empty = snapshot();
  const store = {
    textSizeIndex: 2, reduceMotion: true, selectedHostId: null, hosts: [host],
    bots: [currentBot], botRequests: [], botSessions: [], botAvatars: {}, botPendingAsks: {}, botChannels: [],
    hostAgentsByHost: { h1: [{ id: 'codex', name: 'Codex' }], h2: [{ id: 'claude', name: 'Claude Code' }] },
    agentOptionsByHost: { h1: [{ agentId: 'codex', config: [
      { id: 'model', category: 'model', choices: [{ value: 'model-a', name: 'Model A' }] },
      { id: 'effort', category: 'thought_level', choices: [{ value: 'high', name: 'High' }] },
    ] }] },
    artifacts: [], deletedArtifacts: [], artifactLoading: [], artifactFailures: [], publishedArtifacts: new Map(),
    activeSessionId: 'h1/s1', activeThread: empty.thread, activeRows: empty.rows,
    conversation: [], sessionIssue: '', threadError: null, readySession: 'h1/s1',
    isLive: () => true, canSend: () => true, canUpload: () => false,
    activeSummary: { ...session, id: 'h1/s1', hostId: 'h1', hostName: 'Desk', agentName: 'Codex', model: '', phase: 'ready' },
    activeHost: host, activeDraft: { text: '', attachments: [] }, activeTiles: [], activeConfig: [],
    activeCommands: [], activePlan: [], activeQueue: [], activeLoading: false, activeFailed: false,
    activeSending: false, activeOnline: true, activeCanSend: true, usageLimitHosts: [], newTiles: [],
    hostById(id) { return this.hosts.find(h => h.id === id); },
    botById(hostId, id) { return this.bots.find(b => b.hostId === hostId && b.id === id); },
    findSession(id) { return [...this.botSessions, this.activeSummary].find(s => s.id === id); },
    isHostConnected(id) { return this.hostById(id)?.connection === 'connected'; },
    agentNameForHost(_id, agentId) { return agentId === 'claude' ? 'Claude Code' : 'Codex'; },
    requestsForBot(hostId, botId) { return this.botRequests.filter(r => r.hostId === hostId && r.botId === botId); },
    discoveredTargetsForHost() { return targets; },
    waitingBotWorkItems() { return []; },
    async refreshBotTargets() {}, async refreshAgentOptions() {}, refreshPendingBotAsks() {},
    async openSession(id) { calls.push(['openSession', id]); },
    setDraft(id, text) { calls.push(['setDraft', id, text]); this.activeDraft.text = text; },
    async requestHost(...args) { calls.push(['requestHost', ...args]); throw new Error('Unexpected host request'); },
    ...extra,
  };
  return { store, calls };
}

// Only the transport is doubled. Events and replies use the same HostSessions/AppStore path
// as AppStore.newLink; return undefined from requestHost to answer later with reply/fail.
export function eventStoreFixture(t, extra = {}) {
  const { requestHost, ...initial } = extra;
  const { AppStore } = arkModule('state/AppStore.ets', { HostCallError, HostSessions });
  const store = Object.assign(new AppStore(), {
    onboardingFinished: true, languagePreference: 'en', hosts: [{ ...host }], ...initial,
  });
  const calls = [];
  const requests = [];
  const unexpected = [];
  const clients = new Map();
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  function reply(hostId, requestId, result) {
    clients.get(hostId).receive({ type: 'response', id: requestId, result });
  }
  function fail(hostId, requestId, code, message) {
    clients.get(hostId).receive({ type: 'error', id: requestId, error: { code, message } });
  }
  for (const row of store.hosts) {
    const client = new HostSessions(row.id, row.name, async raw => {
      const request = JSON.parse(raw);
      calls.push([row.id, request.method, request.params]);
      requests.push({ hostId: row.id, ...request });
      try {
        assert.ok(requestHost, `Unexpected host request ${request.method}`);
        const result = await requestHost(row.id, request.method, request.params);
        if (result !== undefined) reply(row.id, request.id, result);
      } catch (error) {
        if (error.message.startsWith('Unexpected')) unexpected.push(error.message);
        if (error.code) fail(row.id, request.id, error.code, error.message);
        else throw error;
      }
    }, update => store.receiveUpdate(row.id, update));
    clients.set(row.id, client);
    store.clients.set(row.id, client);
  }
  t.after(() => {
    for (const client of clients.values()) client.close();
    clearTimeout(store.heldTimer);
    for (const timer of store.draftTimers.values()) clearTimeout(timer);
    assert.deepEqual(unexpected, [], 'Every fixture RPC must match the production protocol');
  });
  return { store, calls, requests, clients, reply, fail, settle,
    async emit(hostId, event) {
      assert.ok(clients.has(hostId), `Unknown event source ${hostId}`);
      clients.get(hostId).receive({ type: 'event', event });
      await settle();
    },
  };
}

export async function renderRelated(name, props = {}, options = {}) {
  const { render } = await import('./arkui.mjs');
  const ui = render(name, { lang: 'en', ...(name === 'ContextSheet' ? {} : { hostId: 'h1' }), sessionId: 'h1/s1', ...props }, options);
  const context = ui.instance.getUIContext();
  ui.instance.getUIContext = () => ({
    ...context,
    getPromptAction: () => ({ showToast: value => { ui.toasts.push(value.message); } }),
    showAlertDialog: value => { ui.dialogs.push(value); },
  });
  ui.toasts = [];
  ui.dialogs = [];
  return ui;
}

export function visible(ui, text) {
  ui.refresh();
  assert.ok(ui.texts().some(value => value.includes(text)), `Expected visible ${JSON.stringify(text)} in ${JSON.stringify(ui.texts())}`);
}

export async function click(ui, label) {
  assert.ok(ui.find(label), `Expected reachable control ${JSON.stringify(label)} in ${JSON.stringify(ui.texts())}`);
  await ui.click(label);
  await new Promise(resolve => setImmediate(resolve));
  ui.refresh();
}

export function respond(wire, req, result) {
  return wire.receive({ type: 'response', id: req.id, result });
}
