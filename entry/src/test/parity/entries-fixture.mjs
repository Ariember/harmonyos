import assert from 'node:assert/strict';
import { arkModule } from './arkui.mjs';
import { randomUUID } from 'node:crypto';
import * as kit from '../../../../kettu_kit/src/main/ets/index.ts';
import { HostCallError } from '../../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../main/ets/state/LiveSessions.ts';


export const { stringsFor } = arkModule('theme/Strings.ets');
export const { LIGHT_PALETTE: palette } = arkModule('theme/Palette.ets');
export const strings = stringsFor('en');
export const rawSession = (extra = {}) => ({ id: 'S', title: 'Search repair', agentId: 'codex',
  status: 'ready', updatedAt: 100, projectPath: '/mobile', ...extra });
export const human = (id, text, extra = {}) => ({ id, kind: 'user', at: 100,
  content: [{ type: 'text', text }], ...extra });
export const agent = (id, text) => ({ id, kind: 'agent', markdown: text });
export const response = (wire, request, result) => wire.receive({ type: 'response', id: request.id, result });
export const event = (wire, value) => wire.receive({ type: 'event', event: value });
export const patch = (wire, seq, patches, extra = {}) => event(wire, {
  type: 'session.patches', batch: { sessionId: 'S', seq, patches, ...extra },
});
export function openWire(wire, entries = [], extra = {}) {
  const [watch, open] = wire.openSession('S');
  response(wire, watch, null);
  return response(wire, open, { session: rawSession(), entries, seq: 0, ...extra });
}
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

export function fixture(t, { session = {}, entries = [], thread = {}, signal = 'connected' } = {}) {
  const saved = new Map();
  const { AppStore } = arkModule('state/AppStore.ets', {
    HostCallError, util: { generateRandomUUID: randomUUID },
    readDraft: id => saved.get(id) ?? { text: '', held: [] },
    writeDraft: async (id, value) => saved.set(id, structuredClone(value)),
  });
  const store = new AppStore();
  store.onboardingFinished = true;
  store.languagePreference = 'en';
  const calls = [];
  const f = { store, saved, calls, id: 'H/S', replies: new Map(), clients: new Map() };
  f.addHost = (hostId, extra = {}) => {
    const wire = new LiveSessions(hostId, `Desktop ${hostId}`);
    wire.identify(`Desktop ${hostId}`, 'phone', false);
    const initial = openWire(wire, entries, { session: rawSession(session), ...thread });
    store.hosts.push({ id: hostId, name: `Desktop ${hostId}`, version: '0.1.13', platform: 'darwin',
      connection: 'direct', signal, latencyMs: null, addresses: [], activeSessions: 1,
      needsYouCount: 0, pairedAt: 1, ...extra });
    store.sessions.push({ ...initial.summary, id: `${hostId}/S` });
    store.installThread(`${hostId}/S`, initial.thread);
    const client = {
      wire,
      close() { wire.reset(); },
      async call(request) {
        calls.push({ hostId, ...request });
        const reply = f.replies.get(request.method);
        const result = reply ? await reply(request, hostId) :
          request.method === 'sessions.open' || request.method === 'sessions.snapshot'
            ? { session: rawSession({ ...session, id: request.params.sessionId }), entries, seq: 0, ...thread }
            : request.method === 'sessions.queue' ? { itemId: 'q1' } : null;
        const update = response(wire, request, result);
        if (update.error) throw new HostCallError(update.error.code, update.error.message, update.error.reason);
        store.receiveUpdate(hostId, update);
        return update;
      },
    };
    store.clients.set(hostId, client);
    f.clients.set(hostId, client);
    return wire;
  };
  f.wire = f.addHost('H');
  store.activeSessionId = f.id;
  store.readySession = f.id;
  store.syncSelection();
  store.syncActiveThread(f.id);
  f.receive = update => { if (update !== null) store.receiveUpdate('H', update); };
  f.patch = (seq, patches, extra) => f.receive(patch(f.wire, seq, patches, extra));
  f.rpc = method => calls.filter(call => call.method === method);
  t.after(() => {
    clearTimeout(store.heldTimer);
    for (const timer of store.draftTimers.values()) clearTimeout(timer);
    for (const client of f.clients.values()) client.close();
  });
  return f;
}

export async function screen(t, name, props = {}, options = {}) {
  const { render } = await import('./arkui.mjs');
  const ui = render(name, name === 'Index' ? { splashActive: false, shellReady: true, ...props } : { palette, strings, ...props }, options);
  t.after(() => ui.instance.aboutToDisappear?.());
  return ui;
}
export function visible(ui, label) {
  assert.ok(ui.find(label), `Expected visible control ${JSON.stringify(label)}. Visible text: ${ui.texts().join(' | ')}`);
}
export async function click(ui, label) {
  visible(ui, label);
  await ui.click(label);
  await settle();
}
export function absent(ui, label) { assert.ok(!ui.find(label), `${label} must be hidden`); }
export function change(ui, type, value, eventName = 'onChange') {
  const node = ui.nodes().find(item => item.type === type);
  assert.ok(node, `Expected ${type} input`);
  const callback = node.attrs[eventName];
  assert.equal(typeof callback, 'function', `Expected ${type}.${eventName}`);
  callback(value);
}
export { kit, LiveSessions };
