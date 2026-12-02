import assert from 'node:assert/strict';
import { arkModule } from './arkui.mjs';
import { randomUUID } from 'node:crypto';
import * as kit from '../../../../kettu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../../main/ets/state/LiveSessions.ts';


const { AppStore } = arkModule('state/AppStore.ets', {
  util: { generateRandomUUID: randomUUID },
  readDraft: () => ({ text: '', held: [] }), writeDraft: async () => {},
});
export const { LIGHT_PALETTE: palette } = arkModule('theme/Palette.ets');
const { stringsFor } = arkModule('theme/Strings.ets');
export const strings = stringsFor('en');
export const entryId = 'entry-card';
export const requestId = 'request-distinct-from-entry';
export const sessionId = 'session';
export const device = { id: 'other-phone', name: 'Other phone' };
export const options = [
  { id: 'once', name: 'Allow once', kind: 'allow_once', note: true },
  { id: 'always', name: 'Always allow', kind: 'allow_always', note: true },
  { id: 'deny', name: 'Deny once', kind: 'reject_once', note: true },
  { id: 'never', name: 'Always deny', kind: 'reject_always', note: true },
];
export const choices = ['A', 'B', 'C', 'D'].map((label, index) => ({ label, value: `value-${index}` }));
export function permission(extra = {}, raw = {}) {
  return { id: entryId, kind: 'tool', title: 'Run tests', description: 'Check the project', status: 'pending',
    toolKind: 'execute', rawInput: '{"command":"npm test"}',
    permission: { requestId, options, ...extra }, ...raw };
}
export function question(extra = {}) {
  return { header: 'Region', question: 'Choose a region', multiSelect: false, allowsText: true,
    options: [{ label: 'A', description: 'First region' }, { label: 'B', description: 'Second region' }], ...extra };
}
export function form(fields) {
  return permission({ elicitation: { kind: 'form', server: 'Fixture MCP', message: 'Configure deployment', fields } });
}

export function setup(t, entries, session = {}) {
  const wire = new LiveSessions('host', 'Desktop');
  wire.identify('Desktop', 'phone', false);
  const requests = wire.openSession(sessionId);
  wire.receive({ type: 'response', id: requests[0].id, result: null });
  const summary = { id: sessionId, title: 'Request parity', agentId: 'codex', status: 'awaiting_permission',
    projectPath: '/fixture', updatedAt: 1, ...session };
  const update = wire.receive({ type: 'response', id: requests[1].id, result: { session: summary, entries, seq: 0 } });
  assert.ok(update.thread, 'The valid host snapshot must produce a thread');
  const store = new AppStore();
  const id = `host/${sessionId}`;
  store.hosts = [{ id: 'host', name: 'Desktop', connection: 'direct', signal: 'connected' }];
  store.sessions = [{ ...update.summary, id }];
  store.activeSessionId = id;
  store.readySession = id;
  store.installThread(id, update.thread);
  store.syncSelection();
  const fixture = { wire, store, id, calls: [], seq: 0, reply: async () => null };
  store.clients.set('host', {
    wire,
    async call(request) {
      fixture.calls.push(request);
      const result = await fixture.reply(request);
      const next = wire.receive({ type: 'response', id: request.id, result });
      store.receiveUpdate('host', next);
      return next;
    },
    close() { wire.reset(); },
  });
  fixture.patch = patches => {
    const next = wire.receive({ type: 'event', event: { type: 'session.patches', batch: {
      sessionId, seq: ++fixture.seq, patches,
    } } });
    store.receiveUpdate('host', next);
    return next;
  };
  fixture.entry = (id = entryId) => wire.thread(sessionId).entries.find(entry => entry.id === id);
  t.after(() => {
    clearTimeout(store.heldTimer);
    for (const timer of store.draftTimers.values()) clearTimeout(timer);
    wire.reset();
  });
  return fixture;
}

export async function renderComponent(name, props) {
  const { render } = await import('./arkui.mjs');
  return render(name, { palette, strings, textSizeIndex: 2, lang: 'en', ...props });
}

export async function card(fixture, extra = {}, id = entryId) {
  const row = new kit.ConversationRows().build(fixture.wire.thread(sessionId).entries)
    .find(row => row.entries.some(entry => entry.id === id));
  assert.ok(row, `Host entry ${id} must survive snapshot parsing and reach the conversation`);
  if (row.work) return renderComponent('WorkLine', { keyId: row.id, entries: row.entries, times: fixture.store.toolTimes,
    expandedKeys: [row.id], language: 'en', ...extra });
  return renderComponent('ThreadEntryView', {
    row, store: fixture.store, sessionId: fixture.id, hostId: 'host', online: true,
    onResolvePermission: (request, option, note) => fixture.store.resolvePermission(fixture.id, request, option, note),
    onSubmitQuestion: (request, answers) => fixture.store.submitQuestion(fixture.id, request, answers),
    ...extra,
  });
}

export function visible(ui, text) {
  assert.ok(ui.texts().some(value => value.includes(text)), `Expected visible ${JSON.stringify(text)}, got ${JSON.stringify(ui.texts())}`);
}

export function control(ui, type, index = 0) {
  const node = ui.nodes().filter(node => node.type === type)[index];
  assert.ok(node, `Expected ${type} control ${index}`);
  return node;
}

export function change(ui, type, value, index = 0) {
  const node = control(ui, type, index);
  assert.equal(typeof node.attrs.onChange, 'function', `${type} must have a production change handler`);
  node.attrs.onChange(value);
  ui.refresh();
}

export async function click(ui, label) {
  assert.ok(ui.find(label), `Expected action ${JSON.stringify(label)}`);
  await ui.click(label);
  await new Promise(resolve => setImmediate(resolve));
  ui.refresh();
}

export function rpc(fixture, method, params) {
  const calls = fixture.calls.filter(call => call.method === method);
  assert.equal(calls.length, 1, `Exactly one ${method} request`);
  assert.deepEqual(calls[0].params, params);
}

export function bot(action = 'create', extra = {}) {
  return { kind: 'bot_change', id: entryId, action, expiresAt: 4102444800000,
    bot: { id: 'bot-1', name: 'Fixture Bot', handle: 'fixture', description: 'Checks requests', agentId: 'codex',
      avatar: { kind: 'symbol', symbol: 'bot', color: '#888888' }, limits: { maxConcurrent: 2, maxDaily: 10 }, keepSessions: true },
    ...extra };
}

export function genui(body, extra = {}) {
  return { kind: 'genui', id: entryId, format: 1, mode: 'spec', title: 'Cluster estimator',
    interaction: 'blocking', status: 'waiting', state: { nodes: 3, region: 'sg-1', ha: true, tags: ['prod'], notes: 'hello', date: '2026-11-28' },
    initialState: { nodes: 2, region: 'sg-1', ha: false, tags: [], notes: '', date: '2026-01-01' },
    spec: { format: 1, body, footer: { actions: [{ type: 'button', actionId: 'apply', label: 'Apply', behavior: 'submit' }] } },
    ...extra };
}
