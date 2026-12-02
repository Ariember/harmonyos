import assert from 'node:assert/strict';
import { HostSessions } from '../../main/ets/state/HostSessions.ts';
import { setup, tick } from './composer-fixture.mjs';
import { render } from './arkui.mjs';

export const project = '/repo/app';
export const folder = '/repo/app-wt';
export const sessionId = 's1';

// Only the host boundary is scripted. AppStore, request correlation, session
// parsing and the component builders execute their production implementations.
export function workspace(t, options = {}) {
  const f = setup(t, {
    ...options,
    session: { projectPath: project, folder, branch: 'feature/parity', ...options.session },
  });
  const replies = new Map(Object.entries(options.replies ?? {}));
  const events = [];
  const openedSessions = [];
  const client = new HostSessions(f.hostId, 'Desktop', async raw => {
    const request = JSON.parse(raw);
    f.calls.push(request);
    assert.ok(replies.has(request.method), `Unscripted host request ${request.method}`);
    const response = replies.get(request.method);
    const result = typeof response === 'function' ? await response(request.params, request) : response;
    if (result instanceof Error) {
      client.receive({ type: 'error', id: request.id,
        error: { code: result.code ?? 'internal', message: result.message } });
    } else {
      client.receive({ type: 'response', id: request.id, result });
    }
  }, update => {
    events.push(update);
    f.store.receiveUpdate(f.hostId, update);
  });
  f.store.clients.set(f.hostId, client);
  client.wire.identify('Desktop', 'phone', false);
  const [watch, open] = client.wire.openSession(sessionId);
  client.wire.receive({ type: 'response', id: watch.id, result: null });
  client.wire.receive({ type: 'response', id: open.id, result: {
    session: { id: sessionId, title: 'Parity', agentId: 'codex', status: 'ready', updatedAt: 1,
      projectPath: project, folder, branch: 'feature/parity', ...options.session },
    entries: options.entries ?? [], seq: 0,
  } });
  t.after(() => client.close());
  return Object.assign(f, {
    client, replies, events, openedSessions,
    request: (method, params) => f.store.requestHost(f.hostId, method, params),
    requests: method => f.calls.filter(call => call.method === method),
    show: () => {
      const props = { store: f.store, sessionId: f.id,
        onOpenSession: id => openedSessions.push(id) };
      return options.native
        ? options.native.render('SessionDetailPage', 'pages/SessionDetailPage.ets', props)
        : render('SessionDetailPage', props);
    },
  });
}

export function failure(code, message = code) {
  return Object.assign(new Error(message), { code });
}

export async function settle(ui) {
  await tick();
  ui.refresh();
}

export async function panel(f, label) {
  const ui = f.show();
  assert.ok(ui.find('Side panel'), 'SessionDetailPage must expose the workspace panel');
  await ui.click('Side panel');
  assert.ok(ui.find(label), `Workspace menu must offer ${label}`);
  await ui.click(label);
  await settle(ui);
  return ui;
}

export function shown(ui, ...labels) {
  const text = ui.nodes().filter(node => node.type === 'Text' || node.type === 'Span')
    .map(node => typeof node.args[0] === 'string' ? node.args[0] : '').join('');
  for (const label of labels) assert.ok(ui.find(label) || text.includes(label), `Expected visible ${JSON.stringify(label)}`);
}

export function enabled(ui, label, value = true) {
  const node = ui.find(label);
  assert.ok(node, `Expected actionable ${JSON.stringify(label)}`);
  const ancestors = [];
  for (let current = node; current?.attrs; current = current.parent) ancestors.push(current);
  assert.equal(ancestors.every(current => current.attrs.enabled !== false), value, label);
}

export async function change(ui, label, value) {
  const node = ui.find(label);
  assert.ok(node, `Expected input ${JSON.stringify(label)}`);
  assert.equal(typeof node.attrs.onChange, 'function', `${label} must accept input`);
  await node.attrs.onChange(value);
  await settle(ui);
}

export function requested(f, method, params) {
  const requests = f.requests(method);
  assert.ok(requests.length, `Expected ${method} from the user action`);
  for (const [name, value] of Object.entries(params)) {
    assert.deepEqual(requests.at(-1).params[name], value, `${method}.${name}`);
  }
  return requests.at(-1);
}

export function gitStatus(extra = {}) {
  return {
    projectPath: folder, repo: { root: folder, gitDir: `${folder}/.git` },
    head: { branch: 'feature/parity', oid: 'c2', detached: false },
    upstream: { name: 'origin/feature/parity', ahead: 0, behind: 0 },
    base: { name: 'origin/main', ahead: 0, behind: 0 },
    changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
    commits: [], operation: null,
    remote: { name: 'origin', url: 'git@github.com:acme/app.git', github: { owner: 'acme', repo: 'app' } },
    defaultBranch: 'main', push: { kind: 'remote', remote: 'origin', branch: 'feature/parity',
      setUpstream: false, github: { owner: 'acme', repo: 'app' } },
    lastFetchedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, stale: false, ...extra,
  };
}

export const dirty = { staged: 0, unstaged: 2, untracked: 1, conflicted: 0, insertions: 9, deletions: 2 };
export const changes = [
  { path: 'src/one.ts', status: 'modified', staged: false, insertions: 4, deletions: 1 },
  { path: 'src/two.ts', status: 'modified', staged: false, insertions: 5, deletions: 1 },
  { path: 'new.txt', status: 'untracked', staged: false, insertions: 0, deletions: 0 },
];

export function pullRequest(extra = {}) {
  return { url: 'https://github.com/acme/app/pull/7', owner: 'acme', repo: 'app', number: 7,
    title: 'Repair search', state: 'open', head: 'feature/parity', base: 'main',
    checks: { state: 'passing', passed: 2, failed: 0, pending: 0, runs: [] },
    review: 'approved', mergeable: 'clean', updatedAt: 1, createdAt: 1,
    additions: 9, deletions: 2, changedFiles: 3, ...extra };
}

export function gitWorkspace(t, options = {}) {
  return workspace(t, { ...options, replies: {
    'git.status': gitStatus(options.status), 'git.changes': changes,
    'git.tools': { git: { found: true }, gh: { state: 'ready' } },
    'git.currentPullRequest': null, 'artifacts.list': [], ...options.replies,
  } });
}
