import { arkModule } from './arkui.mjs';
import { randomUUID } from 'node:crypto';
import { LiveSessions } from '../../main/ets/state/LiveSessions.ts';
import { restoredTile } from '../../main/ets/state/AttachmentDraft.ts';

export const tick = () => new Promise(resolve => setImmediate(resolve));
export const record = { id: 'attachment-1', name: 'notes.txt', type: 'text' };
export const readyTile = () => restoredTile(record, false);


export function storageFixture(saved = new Map()) {
  const state = { saved, unavailable: false, failFlush: false };
  const api = arkModule('state/DraftStore.ets', {
    preferences: {
      getPreferencesSync() {
        if (state.unavailable) throw Error('Storage initialization failed');
        return {
          getSync: (id, fallback) => saved.get(id) ?? fallback,
          putSync: (id, value) => saved.set(id, value),
          deleteSync: id => saved.delete(id),
          async flush() { if (state.failFlush) throw Error('Disk unavailable'); },
        };
      },
    },
  });
  api.initializeDrafts({});
  return Object.assign(state, api);
}

export function setup(t, options = {}) {
  const storage = options.storage ?? storageFixture();
  const { AppStore: Store } = arkModule('state/AppStore.ets', {
    util: { generateRandomUUID: randomUUID }, readDraft: storage.readDraft, writeDraft: storage.writeDraft,
  });
  const store = new Store();
  const hostId = options.hostId ?? 'h1';
  const rawId = 's1';
  const id = hostId + '/' + rawId;
  const wire = new LiveSessions(hostId, 'Desktop');
  wire.identify('Desktop', 'phone', false);
  const [watch, open] = wire.openSession(rawId);
  wire.receive({ type: 'response', id: watch.id, result: null });
  const update = wire.receive({ type: 'response', id: open.id, result: {
    session: { id: rawId, title: 'Parity', agentId: 'codex', status: options.status ?? 'ready',
      updatedAt: 1, ...options.session }, entries: options.entries ?? [], seq: 0,
  } });
  store.hosts = [{ id: hostId, name: 'Desktop', connection: 'direct', signal: options.signal ?? 'connected' }];
  store.sessions = [{ ...update.summary, id }];
  store.activeSessionId = id;
  store.readySession = id;
  store.installThread(id, update.thread);
  store.syncSelection();
  const f = { store, wire, id, hostId, storage, calls: [], fail: null, respond: null };
  const client = {
    wire,
    close() { wire.reset(); },
    async call(request, bytes) {
      f.calls.push(request);
      const failure = f.fail?.(request);
      if (failure) throw failure;
      const result = f.respond ? await f.respond(request, bytes)
        : request.method === 'sessions.queue' ? { itemId: 'q1' } : null;
      return wire.receive({ type: 'response', id: request.id, result });
    },
  };
  store.clients.set(hostId, client);
  store.connections.set(hostId, { carriesBytes: true });
  t.after(() => {
    clearTimeout(store.heldTimer);
    for (const timer of store.draftTimers.values()) clearTimeout(timer);
  });
  f.methods = () => f.calls.map(call => call.method);
  f.setTiles = (tiles, draftId = id) => {
    const box = store.attachmentBox(draftId, hostId);
    box.putBack(tiles);
    return box;
  };
  f.patch = changes => {
    const result = wire.receive({ type: 'event', event: { type: 'session.patches', batch: {
      sessionId: rawId, seq: ++f.seq, patches: [{ op: 'session.update', changes }],
    } } });
    if (result.thread) store.installThread(id, result.thread);
    store.syncSelection();
    return result;
  };
  f.seq = 0;
  return f;
}

export function permission(options = {}) {
  return { id: 'permission', kind: 'tool', toolCallId: 'tool', toolName: 'shell', status: 'running',
    permission: { requestId: 'p1', options: options.kinds?.map(kind => ({
      id: kind, name: kind, kind, tone: 'danger', note: options.note ?? false,
    })) ?? [{ id: 'reject_once', name: 'Reject', kind: 'reject_once', tone: 'danger', note: options.note ?? false }] } };
}

export { setup as pickerFixture } from '../attachment-picker-fixture.mjs';
