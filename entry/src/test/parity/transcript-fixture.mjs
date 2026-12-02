import assert from 'node:assert/strict';
import { arkModule, render } from './arkui.mjs';
import { randomUUID } from 'node:crypto';
import * as kit from '../../../../kettu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../../main/ets/state/LiveSessions.ts';
import { HostCallError } from '../../main/ets/state/HostSessions.ts';

const palette = arkModule('theme/Palette.ets').LIGHT_PALETTE;
const strings = arkModule('theme/Strings.ets').stringsFor('en');
const { AppStore: Store } = arkModule('state/AppStore.ets', {
  util: { generateRandomUUID: randomUUID },
  readDraft: () => ({ text: '', held: [] }),
  writeDraft: async () => { throw Error('Transcript tests must not write drafts'); },
});

export const ref = value => ({ type: 'ref', ref: value });
export const markdown = value => ({ type: 'markdown', markdown: value });
export const user = (changes = {}) => ({ id: 'user', kind: 'user', at: 1700000000000,
  content: [{ type: 'text', text: 'Please review' }], ...changes });
export const agent = (changes = {}) => ({ id: 'reply', kind: 'agent', markdown: 'Review complete',
  attachments: [], streaming: false, ...changes });
export const tool = (changes = {}) => ({ id: 'tool', kind: 'tool', title: 'Read', toolKind: 'read',
  status: 'completed', locations: [], content: [markdown('read output')], ...changes });
export const permission = { requestId: 'permission-1', options: [
  { id: 'allow', name: 'Allow once', kind: 'allow_once' },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
] };

export function transcript(entries, session = {}) {
  const wire = new LiveSessions('host', 'Desktop');
  wire.identify('Desktop', 'phone', false);
  const requests = wire.openSession('session');
  wire.receive({ type: 'response', id: requests[0].id, result: null });
  const result = wire.receive({ type: 'response', id: requests[1].id, result: {
    session: { id: 'session', title: 'Transcript', agentId: 'codex', projectPath: '/project',
      status: 'ready', updatedAt: 1, ...session }, entries, seq: 0,
  } });
  assert.equal(result.error, undefined, 'fixture must enter through a valid sessions.open response');
  assert.ok(result.thread, 'snapshot must publish its thread');
  const builder = new kit.ConversationRows();
  const listeners = new Set();
  let seq = 0;
  return {
    wire, thread: result.thread, summary: result.summary,
    rows: builder.build(result.thread.entries),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    receive(message) {
      const update = wire.receive(message);
      if (update === null) return null;
      if (update.thread) {
        this.thread = update.thread;
        this.rows = builder.build(update.thread.entries);
      }
      if (update.summary) this.summary = update.summary;
      for (const listener of listeners) listener(update);
      return update;
    },
    patch(patches) {
      const update = this.receive({ type: 'event', event: { type: 'session.patches',
        batch: { sessionId: 'session', seq: ++seq, patches } } });
      assert.equal(update.error, undefined);
      assert.ok(update.thread, 'patch must publish its thread');
      return this;
    },
  };
}

export function storeFor(t, f, respond) {
  const store = new Store();
  store.hosts = [{ id: 'host', name: 'Desktop', connection: 'direct', signal: 'connected' }];
  store.sessions = [{ ...f.summary, id: 'host/session' }];
  store.activeSessionId = 'host/session';
  store.readySession = 'host/session';
  store.installThread('host/session', f.thread);
  store.syncSelection();
  const calls = [];
  const assertionErrors = [];
  t.after(f.subscribe(update => store.receiveUpdate('host', update)));
  store.clients.set('host', {
    wire: f.wire,
    async call(request) {
      calls.push(request);
      let result;
      try {
        assert.ok(respond, `Unexpected host request ${request.method}`);
        result = await respond(request);
      } catch (error) {
        if (error instanceof assert.AssertionError) assertionErrors.push(error);
        f.wire.failRequest(request.id, error.message);
        throw error;
      }
      const update = f.receive({ type: 'response', id: request.id, result });
      assert.ok(update, `Response ${request.id} must match a pending request`);
      if (update.error) throw new HostCallError(update.error.code, update.error.message, update.error.reason);
      return update;
    },
  });
  t.after(async () => {
    await settle();
    clearTimeout(store.heldTimer);
    for (const timer of store.draftTimers.values()) clearTimeout(timer);
    if (assertionErrors.length) throw assertionErrors[0];
  });
  return { store, calls };
}

export function paint(t, component, props = {}) {
  const ui = render(component, { palette, strings, language: 'en', textSizeIndex: 2, ...props });
  const mounted = new Set();
  const watched = new Map();
  const hooks = new Map([
    ['View_WorkLine', ['entries', 'trackActivity']],
    ['View_ThreadEntryView', ['searchTarget', 'revealSearchHit']],
  ]);
  const draw = ui.refresh;
  let disposed = false;
  function lifecycle() {
    const current = new Set([ui.instance, ...ui.nodes().map(node => node.instance)]);
    for (const instance of [...mounted].reverse()) {
      if (current.has(instance)) continue;
      instance.aboutToDisappear?.();
      mounted.delete(instance);
      watched.delete(instance);
    }
    let changed = false;
    for (const instance of current) {
      const hook = hooks.get(instance.constructor.name);
      if (!mounted.has(instance)) {
        mounted.add(instance);
        instance.aboutToAppear?.();
        changed ||= typeof instance.aboutToAppear === 'function';
      } else if (hook && watched.get(instance) !== instance[hook[0]]) {
        instance[hook[1]]();
        changed = true;
      }
      if (hook) watched.set(instance, instance[hook[0]]);
    }
    return changed;
  }
  ui.refresh = () => {
    assert.equal(disposed, false, 'Cannot refresh an unmounted component');
    draw();
    for (let pass = 0; lifecycle(); pass++) {
      assert.ok(pass < 20, 'Mount hooks must settle without creating components indefinitely');
      draw();
    }
  };
  for (const method of ['click', 'longPress']) {
    const activate = ui[method];
    ui[method] = async label => {
      assert.equal(disposed, false, 'Cannot interact with an unmounted component');
      await activate(label);
      await settle();
      if (!disposed) ui.refresh();
    };
  }
  ui.unmount = () => {
    if (disposed) return;
    disposed = true;
    for (const instance of [...mounted].reverse()) instance.aboutToDisappear?.();
    mounted.clear();
    watched.clear();
  };
  ui.settle = async () => { await settle(); ui.refresh(); };
  t.after(ui.unmount);
  ui.refresh();
  return ui;
}

export function screen(t, f, options = {}) {
  const { store, calls } = storeFor(t, f, options.respond);
  Object.assign(store, options.store);
  store.syncSelection();
  const views = [];
  const byKey = new Map();
  // SessionDetailPage owns expansion independently of rows keyed by id/revision.
  const page = new (arkModule('pages/SessionDetailPage.ets').SessionDetailPage.View)();
  page.expandedKeys = options.expanded ? f.rows.flatMap(row => [row.id, ...row.entries.map(entry => entry.id)]) : [];
  function refresh() {
    const next = new Map();
    for (const row of store.conversation) {
      const key = `${row.id}:${row.revision}`;
      const props = { store, sessionId: 'host/session', hostId: 'host',
        online: store.readySession === 'host/session' && store.activeHost?.connection !== 'offline',
        onResolvePermission: (id, option, note) => store.resolvePermission('host/session', id, option, note),
        onSubmitQuestion: (id, answers) => store.submitQuestion('host/session', id, answers),
        ...options.props };
      const rowProps = row.work
        ? { ...props, entries: row.entries, keyId: row.id, times: store.toolTimes,
          expandedKeys: page.expandedKeys, onToggle: id => {
            page.toggle(id);
            options.onToggle?.(id);
            refresh();
          } }
        : { ...props, row };
      let ui = byKey.get(key);
      if (ui) { Object.assign(ui.instance, rowProps); ui.refresh(); }
      else ui = paint(t, row.work ? 'WorkLine' : 'ThreadEntryView', rowProps);
      next.set(key, ui);
    }
    for (const [key, ui] of byKey) if (!next.has(key)) ui.unmount();
    byKey.clear();
    for (const [key, ui] of next) byKey.set(key, ui);
    views.splice(0, views.length, ...next.values());
  }
  t.after(f.subscribe(refresh));
  refresh();
  return { store, calls, views, refresh,
    async settle() { await settle(); refresh(); },
    unmount() { for (const ui of views) ui.unmount(); },
    texts: () => views.flatMap(ui => ui.texts()),
    nodes: () => views.flatMap(ui => ui.nodes()),
    find: label => views.map(ui => ui.find(label)).find(Boolean),
    async click(label) {
      const ui = views.find(ui => ui.find(label));
      assert.ok(ui, `Missing transcript action ${label}`);
      await ui.click(label);
      refresh();
    },
  };
}

export function visible(ui, text) {
  assert.ok([...ui.texts(), ...renderedContent(ui)].some(value => String(value).includes(text)),
    `Expected visible ${JSON.stringify(text)}, got ${JSON.stringify(ui.texts())}`);
}

function renderedContent(ui) {
  function textOf(node) {
    return node.args.filter(value => typeof value === 'string').join('') + node.children.map(textOf).join('');
  }
  return ui.nodes().flatMap(node => {
    if (node.type === 'Image') return ['image'];
    if (node.type === 'Text') return [textOf(node)];
    return [];
  });
}

export function contentOrder(ui, expected) {
  const actual = renderedContent(ui);
  let after = 0;
  for (const value of expected) {
    const position = actual.findIndex((text, index) => index >= after && text === value);
    assert.ok(position >= 0, `Expected ordered content ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    after = position + 1;
  }
}

export async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
