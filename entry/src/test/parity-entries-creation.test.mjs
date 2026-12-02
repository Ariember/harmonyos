import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { fixture, screen, visible, absent, click, settle, rawSession, human, agent } from './parity/entries-fixture.mjs';
import { taskRecord } from './parity/entries-records.mjs';

const readyAgent = { id: 'codex', name: 'Codex', state: 'ready', registered: true, capabilities: { listSessions: true } };
const worktreeSettings = { branchTemplate: 'kettu/{slug}', copy: ['.env', 'config/local.json'], setup: 'pnpm install', waitForSetup: true };
const commit = 'abc123456789012345678901234567890123456789';

// Wire records mirror HostClient+Projects, GitStatus and WorkflowEntry in iOS.
function gitStatus(condition = 'git', projectPath = '/mobile') {
  return { projectPath, repo: condition === 'non-git' ? null : { root: projectPath, gitDir: `${projectPath}/.git` },
    head: { branch: condition === 'detached commit' ? null : 'main', oid: condition === 'no commit' ? null : commit,
      detached: condition === 'detached commit' }, upstream: null, base: null,
    changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
    operation: null, commits: [], remote: null, defaultBranch: 'main', push: null, lastFetchedAt: null, updatedAt: 1, stale: false };
}

function seedCreation(t, { condition = 'git', issue } = {}) {
  const f = fixture(t);
  f.addHost('H2');
  f.store.closeSession();
  f.store.selectedHostId = 'H';
  f.replies.set('agents.list', () => issue === 'no compatible agent'
    ? [{ ...readyAgent, id: 'gemini', name: 'Gemini' }]
    : [readyAgent, { ...readyAgent, id: 'claude-code', name: 'Claude Code' }]);
  f.replies.set('projects.list', () => issue === 'no project' ? []
    : [{ path: '/mobile', name: 'mobile' }, { path: '/backend', name: 'backend' }]);
  f.replies.set('git.status', request => gitStatus(condition, request.params.projectPath));
  f.replies.set('git.branches', () => ({ branches: [
    { name: 'main', oid: commit, committedAt: 1, current: true, worktree: null },
    { name: 'feature', oid: 'def456', committedAt: 1, current: false, worktree: null },
  ], remoteBranches: [{ name: 'origin/main', oid: commit, committedAt: 1 }], remotes: [] }));
  f.replies.set('projects.worktreeSettings', () => worktreeSettings);
  f.replies.set('sessions.prepare', () => ({ ...rawSession({ id: 'prepared' }), prepared: { config: [
    { id: 'mode', category: 'mode', name: 'Mode', type: 'select', value: 'plan', choices: [{ value: 'plan', name: 'Plan' }] },
    { id: 'model', category: 'model', name: 'Model', type: 'select', value: 'gpt-5', choices: [{ value: 'gpt-5', name: 'GPT-5' }] },
  ] } }));
  f.replies.set('sessions.create', request => rawSession({ id: 'created', projectPath: request.params.projectPath }));
  const workflow = structuredClone(taskRecord().workflow);
  workflow.name = 'Review workflow';
  workflow.steps[0].outcomes = [{ name: 'Reviewed', to: ['finish'] }];
  workflow.steps.push({ ...structuredClone(workflow.steps[0]), id: 'finish', name: 'Finish step',
    outcomes: [{ name: 'Done', to: [], end: 'done' }] });
  f.workflow = { id: 'review', source: issue === 'approval required' || issue === 'changed' ? 'github' : 'official',
    workflow, name: workflow.name, problems: issue === 'parse error' ? [{ at: 'steps[0].by', message: 'Unknown executor' }] : [],
    approval: issue === 'approval required' ? 'pending' : issue === 'changed' ? 'changed' : 'official',
    hash: 'review-v1', origin: null, file: null, addedAt: null, pins: {} };
  f.replies.set('workflows.list', () => [f.workflow]);
  f.replies.set('workflows.read', () => ({ entry: f.workflow, text: null }));
  f.replies.set('workflows.settings', () => ({ suggest: true, agents: [
    { agentId: 'codex', allowed: true, byDefault: true }, { agentId: 'claude-code', allowed: true, byDefault: true },
  ] }));
  f.replies.set('tasks.start', request => ({ ...taskRecord(), text: request.params.text, projectPath: request.params.projectPath }));
  if (issue === 'offline') f.store.hosts = f.store.hosts.map(host => ({ ...host, connection: 'offline', signal: 'offline' }));
  return f;
}

async function newSession(t, f, { prompt = 'First prompt', width = 390 } = {}) {
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: width, overlayRoute: 'create' }, { shallow: true });
  const entry = root.nodes().find(node => node.type === 'NewSessionPage');
  assert.ok(entry, 'Index opens the creation page');
  const ui = await screen(t, 'NewSessionPage', entry.args[0]);
  ui.instance.aboutToAppear();
  await settle(); await settle();
  ui.refresh();
  const input = ui.nodes().find(node => node.type === 'TextArea');
  assert.ok(input, 'creation prompt');
  assert.equal(typeof input.attrs.onChange, 'function');
  if (prompt) input.attrs.onChange(prompt);
  ui.refresh();
  return { ...f, root, ui };
}

async function chooseWorktree(ui, base) {
  await click(ui, 'Local');
  await click(ui, 'New worktree');
  if (base) { await click(ui, 'Based on'); await click(ui, base); }
}

const pickUpTitle = 'Pick up where you left off';
const pickUpRows = ['Session on H2', 'Session on H', 'Offline session'];
const cachedQuestion = 'Check the offline migration';
const cachedAnswer = 'The offline migration kept all 27 records.';
const onlineAnswers = ['H has an unrelated deployment result.', 'H2 has a different approval result.'];

function pickUpCache(t) {
  const files = new Map();
  const cache = new DeviceCache('/cache', {
    read: path => files.get(path),
    write: (path, text) => files.set(path, text),
    remove: path => files.delete(path),
    list: path => [...files.keys()].filter(file => file.startsWith(path + '/')),
    size: path => [...files].filter(([file]) => file.startsWith(path + '/'))
      .reduce((total, [, text]) => total + Buffer.byteLength(text), 0),
  });
  t.after(() => cache.close());
  return cache;
}

// Feed host summaries through the same list response as a connected computer.
async function pickUp(t, { gate, width, cached = false } = {}) {
  const f = seedCreation(t);
  f.addHost('offline');
  f.addHost('removed');
  if (cached) f.store.deviceCache = pickUpCache(t);
  const row = (id, title, updatedAt, extra = {}) => rawSession({ id, title, updatedAt, origin: 'user', ...extra });
  const excluded = [
    row('archived', 'Archived session', 93, { archivedAt: 94 }),
    row('child', 'Nested session', 92, { parentId: 'S' }),
    ...['subagent', 'routine', 'task', 'bot_main', 'bot_work'].map(origin =>
      row(origin, 'Origin ' + origin, 91, { origin })),
  ];
  const lists = new Map([
    ['H', [...excluded, row('old', 'Older session', 1), row('S', pickUpRows[1], 20, { status: 'running' })]],
    ['H2', [row('S', pickUpRows[0], 30, { status: 'awaiting_permission', permissionCount: 1 })]],
    ['removed', [row('S', 'Former computer', 99)]],
    ['offline', [row('S', pickUpRows[2], 11, { status: 'failed' })]],
  ]);
  if (gate === 'no candidates') for (const id of lists.keys()) lists.set(id, excluded);
  f.replies.set('sessions.list', (_request, host) => lists.get(host));
  for (const client of f.clients.values()) await client.call(client.wire.listSessions());
  if (cached) {
    f.replies.set('sessions.snapshot', (request, host) => ({
      session: lists.get(host).find(session => session.id === request.params.sessionId), seq: 0,
      entries: host === 'offline' ? [human('offline-question', cachedQuestion), agent('offline-answer', cachedAnswer)]
        : [agent('online-answer', onlineAnswers[host === 'H' ? 0 : 1])],
    }));
    for (const host of ['H', 'H2', 'offline']) {
      const client = f.clients.get(host);
      await client.call(client.wire.snapshotSession('S'));
    }
    f.store.deviceCache.flush();
    assert.equal(f.store.deviceCache.thread('offline', 'S')?.thread.entries[1]?.text, cachedAnswer,
      'production snapshot delivery persisted the offline answer');
    // Evict the in-memory copy so opening must decode the saved DeviceCache data.
    delete f.store.threads['offline/S'];
    f.store.sessions = f.store.sessions.filter(session => session.hostId !== 'offline');
    f.store.restoreCachedLists('offline');
  }
  // Both lists remain cached after disconnection. Only the second host revoked pairing.
  f.store.hosts = f.store.hosts.map(host => ['offline', 'removed'].includes(host.id)
    ? { ...host, connection: 'offline', signal: 'offline', connectionReason: host.id === 'removed' ? 'removed' : undefined }
    : host);
  for (const id of ['offline', 'removed']) f.store.clients.delete(id);
  f.replies.set('sessions.open', (request, host) => ({
    session: lists.get(host).find(s => s.id === request.params.sessionId), entries: [], seq: 0,
  }));
  if (gate === 'no agent') f.replies.set('agents.list', () => []);
  if (gate === 'no online host') {
    f.store.hosts = f.store.hosts.map(host => ({ ...host, connection: 'offline', signal: 'offline' }));
  }
  return newSession(t, f, { prompt: '', width });
}

test('E16 empty composer lists the three most recent eligible sessions across computers', async t => {
  const { ui } = await pickUp(t);
  visible(ui, pickUpTitle);
  assert.deepEqual(ui.texts().filter(text => pickUpRows.includes(text)), pickUpRows);
  for (const title of ['Former computer', 'Older session', 'Nested session', 'Archived session',
    'Origin subagent', 'Origin routine', 'Origin task', 'Origin bot_main', 'Origin bot_work']) absent(ui, title);
  for (const status of ['Waiting for your approval', 'Working', 'Stopped with an error']) visible(ui, status);
});

for (const gate of ['no candidates', 'no agent', 'no online host']) {
  test(`E16 ${gate} hides the section and its session buttons`, async t => {
    const { ui } = await pickUp(t, { gate });
    absent(ui, pickUpTitle);
    for (const title of pickUpRows) absent(ui, title);
  });
}

for (const text of ['a message', ' ']) test(`E16 prompt ${JSON.stringify(text)} hides suggestions until cleared`, async t => {
  const { ui } = await pickUp(t);
  visible(ui, pickUpRows[0]);
  const input = ui.nodes().find(node => node.type === 'TextArea');
  input.attrs.onChange(text); ui.refresh();
  absent(ui, pickUpTitle); absent(ui, pickUpRows[0]);
  input.attrs.onChange(''); ui.refresh();
  visible(ui, pickUpTitle); visible(ui, pickUpRows[0]);
});

test('E16 choosing a workflow replaces suggestions, switching back to chat restores them', async t => {
  const { ui } = await pickUp(t);
  await workflowMenu(ui); await click(ui, 'Review workflow');
  visible(ui, 'Who does each step'); absent(ui, pickUpTitle); absent(ui, pickUpRows[0]);
  await workflowMenu(ui); await click(ui, 'Chat');
  visible(ui, pickUpTitle); visible(ui, pickUpRows[0]);
});

for (const width of [390, 1024]) for (const [host, title] of [['H', pickUpRows[1]], ['H2', pickUpRows[0]]]) {
  test(`E16 width=${width} picks ${host}/S with the same raw ID on both computers`, async t => {
    const { root, ui, store, rpc } = await pickUp(t, { width });
    await click(ui, title); root.refresh();
    assert.deepEqual(rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [[host, 'S']]);
    assert.equal(rpc('sessions.create').length, 0);
    // PickUpList calls open(ref). On iPad the selection changes beneath the still-present sheet.
    if (width === 1024) {
      assert.ok(root.nodes().some(node => node.type === 'NewSessionPage'), 'New session stays presented over the selected detail');
      await click(ui, 'Back'); root.refresh();
    }
    const detail = root.nodes().find(node => node.type === 'SessionDetailPage');
    assert.equal(detail?.args[0]?.sessionId, host + '/S', 'detail receives the selected composite ID');
    assert.equal(store.activeSummary?.title, title);
    if (width === 390) {
      const page = await screen(t, 'SessionDetailPage', detail.args[0]);
      await click(page, 'Back'); root.refresh();
      const returned = root.nodes().find(node => node.type === 'NewSessionPage');
      assert.ok(returned, 'Back from an existing session returns to New session');
      const composer = await screen(t, 'NewSessionPage', returned.args[0]);
      composer.instance.aboutToAppear(); await settle(); await settle(); composer.refresh();
      visible(composer, pickUpTitle); visible(composer, title);
    }
  });
}

function cachedDetail(f, page) {
  assert.equal(f.store.activeSessionId, 'offline/S');
  assert.equal(f.store.activeHost?.id, 'offline');
  visible(page, cachedQuestion); visible(page, cachedAnswer);
  for (const text of onlineAnswers) absent(page, text);
}

function noSessionRequests(f, since) {
  assert.deepEqual(f.calls.slice(since).filter(call => [
    'sessions.open', 'sessions.snapshot', 'sessions.create', 'sessions.prompt', 'sessions.queue', 'sessions.watch',
  ].includes(call.method)), [], 'opening cached history and returning sends no session request to any host');
}

test('E16 cache fixture restores persisted history through production openSession', async t => {
  const f = await pickUp(t, { cached: true });
  assert.equal(f.store.threads['offline/S'], undefined);
  assert.equal(f.store.clients.has('offline'), false);
  const cacheRead = t.mock.method(f.store.deviceCache, 'thread');
  const since = f.calls.length;
  await f.store.openSession('offline/S');
  const page = await screen(t, 'SessionDetailPage', { store: f.store, sessionId: 'offline/S' });
  assert.ok(cacheRead.mock.calls.some(call => call.arguments[0] === 'offline' && call.arguments[1] === 'S'),
    'production openSession reads the offline host and raw session ID from the cache');
  assert.equal(f.store.activeThread.sessionId, 'offline/S');
  assert.deepEqual(f.store.activeThread.entries.map(entry => entry.id), ['offline-question', 'offline-answer']);
  cachedDetail(f, page); noSessionRequests(f, since);
});

for (const width of [390, 1024]) {
  test(`E16 width=${width} clicks offline cached S beside online S and follows the iOS return path`, async t => {
    const f = await pickUp(t, { width, cached: true });
    assert.equal(f.store.selectedHostId, 'H', 'the creation target stays on an available online computer');
    assert.equal(f.store.hosts.find(host => host.id === 'H')?.signal, 'connected');
    assert.equal(f.store.threads['offline/S'], undefined, 'the selected thread starts exclusively in the cache');
    const since = f.calls.length;
    await click(f.ui, pickUpRows[2]); f.root.refresh();
    assert.equal(f.store.activeSessionId, 'offline/S', 'the row routes by its host and raw session ID');
    if (width === 1024) {
      assert.ok(f.root.nodes().some(node => node.type === 'NewSessionPage'),
        'iOS regular width keeps New session presented over the selected detail');
      await click(f.ui, 'Back'); f.root.refresh();
    }
    const detail = f.root.nodes().find(node => node.type === 'SessionDetailPage');
    assert.equal(detail?.args[0]?.sessionId, 'offline/S', 'the rendered destination belongs to the offline computer');
    const page = await screen(t, 'SessionDetailPage', detail.args[0]);
    cachedDetail(f, page); noSessionRequests(f, since);
    if (width === 390) {
      await click(page, 'Back'); f.root.refresh();
      const returned = f.root.nodes().find(node => node.type === 'NewSessionPage');
      assert.ok(returned, 'Back from cached detail returns to the creation page');
      const composer = await screen(t, 'NewSessionPage', returned.args[0]);
      composer.instance.aboutToAppear(); await settle(); await settle(); composer.refresh();
      visible(composer, pickUpTitle); visible(composer, pickUpRows[2]);
      assert.equal(composer.nodes().find(node => node.type === 'TextArea')?.args[0]?.text, '');
      assert.ok(!f.root.nodes().some(node => node.type === 'SessionDetailPage'));
    } else absent(page, 'Back');
    noSessionRequests(f, since);
  });
}

function inputValue(ui, value) {
  const input = ui.nodes().find(node => ['TextInput', 'TextArea'].includes(node.type) && node.args[0]?.text === value);
  assert.ok(input, `editable value ${JSON.stringify(value)} is read back from the host`);
  return input;
}

function callParams(f, method) { return f.rpc(method).map(call => ({ host: call.hostId, params: call.params })); }

for (const scenario of ['supported', 'unsupported', 'not registered', 'unavailable', 'disabled', 'pagination', 'multiple', 'terminal occupied']) {
  test(`L10 import history ${scenario} reads host pages and imports selected records`, async t => {
    const f = fixture(t); f.addHost('H2'); f.store.selectedHostId = 'H2';
    const imported = new Set();
    f.replies.set('projects.list', () => [{ path: '/mobile', name: 'mobile' }]);
    f.store.hostProjectsByHost.H = await f.store.listProjects('H');
    f.replies.set('agents.list', () => [{ ...readyAgent, state: scenario === 'unavailable' ? 'not-installed' : 'ready',
      disabled: scenario === 'disabled', registered: scenario !== 'not registered',
      capabilities: { listSessions: scenario !== 'unsupported' } }]);
    const record = (id, title) => ({ acpSessionId: id, title, updatedAt: '2026-01-01T00:00:00Z',
      imported: imported.has(id), held: scenario === 'terminal occupied' });
    f.replies.set('agents.listSessions', request => request.params.cursor === 'older'
      ? { sessions: [record('two', 'Older terminal')], nextCursor: null }
      : { sessions: scenario === 'multiple' ? [record('one', 'First terminal'), record('two', 'Older terminal')]
        : [record('one', 'First terminal')], nextCursor: scenario === 'pagination' ? 'older' : null });
    f.replies.set('sessions.import', request => {
      imported.add(request.params.acpSessionId);
      return rawSession({ id: `imported-${request.params.acpSessionId}`, projectPath: '/mobile' });
    });
    const ui = await screen(t, 'HostsView', { store: f.store });
    await click(ui, 'Desktop H'); await click(ui, 'mobile'); await click(ui, 'Import sessions');
    ui.refresh();
    if (['unsupported', 'not registered', 'unavailable', 'disabled'].includes(scenario)) {
      visible(ui, 'No agent here can list its sessions.'); absent(ui, 'Codex');
      assert.equal(f.rpc('agents.listSessions').length, 0);
      assert.equal(f.rpc('sessions.import').length, 0);
      return;
    }
    visible(ui, 'Codex'); visible(ui, 'First terminal');
    assert.deepEqual(callParams(f, 'agents.listSessions'), [{ host: 'H', params: { agentId: 'codex', projectPath: '/mobile' } }]);
    if (scenario === 'pagination') {
      await click(ui, 'Show older sessions'); ui.refresh();
      assert.deepEqual(callParams(f, 'agents.listSessions')[1], { host: 'H', params: { agentId: 'codex', projectPath: '/mobile', cursor: 'older' } });
      visible(ui, 'First terminal'); visible(ui, 'Older terminal'); absent(ui, 'Show older sessions');
    }
    const selected = scenario === 'multiple' || scenario === 'pagination' ? ['one', 'two'] : ['one'];
    if (scenario === 'terminal occupied') {
      visible(ui, 'Open in a terminal · exit it there first'); await click(ui, 'Fork a copy');
    } else {
      await click(ui, 'First terminal');
      if (selected.length === 2) await click(ui, 'Older terminal');
      await click(ui, `Import ${selected.length} sessions`);
    }
    assert.deepEqual(callParams(f, 'sessions.import'), selected.map(acpSessionId => ({ host: 'H',
      params: { agentId: 'codex', projectPath: '/mobile', acpSessionId, ...(scenario === 'terminal occupied' ? { fork: true } : {}) } })));
    assert.equal(f.rpc('sessions.create').length, 0);
    if (scenario === 'terminal occupied') assert.ok(f.rpc('agents.listSessions').length >= 2, 'fork refreshes the import list');
  });
}

for (const condition of ['Local', 'Worktree', 'non-git', 'no commit', 'local base', 'remote base', 'detached commit']) {
  test(`L15 creation ${condition} sends the chosen directory and base`, async t => {
    const f = await newSession(t, seedCreation(t, { condition }));
    // A gate must consume the actual Git status, so an absent implementation
    // cannot accidentally pass the non-Git / unborn-HEAD cases.
    assert.ok(f.rpc('git.status').some(call => call.hostId === 'H' && call.params.projectPath === '/mobile'), 'creation reads Git eligibility');
    const base = condition === 'remote base' ? 'origin/main' : condition === 'local base' ? 'feature'
      : condition === 'detached commit' ? commit : 'main';
    if (condition === 'non-git' || condition === 'no commit') absent(f.ui, 'New worktree');
    else {
      await chooseWorktree(f.ui, condition === 'detached commit' ? commit.slice(0, 7) : base);
      if (condition === 'Local') await click(f.ui, 'Local');
      await click(f.ui, 'Close');
    }
    await click(f.ui, 'Start session');
    assert.equal(f.rpc('sessions.create').length, 1);
    const sent = f.rpc('sessions.create')[0];
    assert.equal(sent.hostId, 'H'); assert.equal(sent.params.projectPath, '/mobile');
    assert.deepEqual(sent.params.prompt, [{ type: 'text', text: 'First prompt' }]);
    assert.deepEqual(sent.params.worktree, ['Local', 'non-git', 'no commit'].includes(condition) ? undefined : { base });
    f.root.refresh(); assert.equal(f.store.activeSessionId, 'H/created');
  });
}

for (const scope of ['host', 'project']) test(`L15 remembers worktree base independently per ${scope}`, async t => {
  const f = await newSession(t, seedCreation(t));
  await chooseWorktree(f.ui, 'origin/main'); await click(f.ui, 'Close');
  const from = scope === 'host' ? 'Desktop H' : 'mobile';
  const to = scope === 'host' ? 'Desktop H2' : 'backend';
  await click(f.ui, from); await click(f.ui, to); f.ui.refresh();
  visible(f.ui, 'Local');
  await chooseWorktree(f.ui, 'feature'); await click(f.ui, 'Close');
  await click(f.ui, to); await click(f.ui, from); f.ui.refresh();
  visible(f.ui, 'Worktree'); await click(f.ui, 'Worktree'); visible(f.ui, 'origin/main');
  await click(f.ui, 'Close'); await click(f.ui, 'Start session');
  assert.equal(f.rpc('sessions.create').length, 1);
  assert.equal(f.rpc('sessions.create')[0].hostId, 'H');
  assert.equal(f.rpc('sessions.create')[0].params.projectPath, '/mobile');
  assert.deepEqual(f.rpc('sessions.create')[0].params.worktree, { base: 'origin/main' });
});

for (const scenario of ['custom branch', 'automatic branch', 'invalid template', 'read failed']) {
  test(`L16 ${scenario} uses host template and origin/main`, async t => {
    const seed = seedCreation(t);
    seed.replies.set('projects.worktreeSettings', () => {
      if (scenario === 'read failed') throw new HostCallError('io_error', 'Template read refused');
      return { ...worktreeSettings, branchTemplate: scenario === 'invalid template' ? 'bad..prefix/{slug}' : 'kettu/{slug}' };
    });
    const f = await newSession(t, seed);
    await chooseWorktree(f.ui, 'origin/main');
    assert.ok(f.rpc('projects.worktreeSettings').some(call => call.hostId === 'H' && call.params.path === '/mobile'));
    await click(f.ui, 'Branch');
    const field = f.ui.find('named for you'); assert.ok(field, 'branch slug field');
    assert.equal(typeof field.attrs.onChange, 'function');
    field.attrs.onChange(scenario === 'automatic branch' ? '' : 'fix-csv'); f.ui.refresh();
    if (scenario === 'invalid template' || scenario === 'read failed') {
      const reason = scenario === 'read failed' ? "Couldn't read the project's branch template: Template read refused" : "Git can't take this as a branch name";
      assert.ok(f.ui.texts().some(text => text.includes(reason)), reason);
      await click(f.ui, 'Back'); await click(f.ui, 'Close');
      const send = f.ui.find('Start session'); assert.ok(send, 'send control remains visible');
      const ancestors = [];
      for (let node = send; node?.attrs; node = node.parent) ancestors.push(node);
      assert.ok(ancestors.some(node => node.attrs.enabled === false), 'invalid configuration disables send');
      await click(f.ui, 'Start session');
      assert.equal(f.rpc('sessions.create').length, 0, 'invalid named configuration cannot send');
    } else {
      await click(f.ui, 'Done'); await click(f.ui, 'Close'); await click(f.ui, 'Start session');
      assert.equal(f.rpc('sessions.create').length, 1);
      assert.deepEqual(f.rpc('sessions.create')[0].params.worktree,
        { base: 'origin/main', ...(scenario === 'custom branch' ? { branch: 'kettu/fix-csv' } : {}) });
    }
  });
}

for (const field of ['template', 'copy files', 'setup', 'wait first message', 'cleanup']) {
  test(`L16 project worktree settings reads back ${field}`, async t => {
    const f = seedCreation(t);
    f.store.hostProjectsByHost.H = await f.store.listProjects('H');
    const ui = await screen(t, 'HostsView', { store: f.store });
    await click(ui, 'Desktop H'); await click(ui, 'mobile'); await click(ui, 'Worktree settings'); ui.refresh();
    assert.deepEqual(callParams(f, 'projects.worktreeSettings'), [{ host: 'H', params: { path: '/mobile' } }]);
    if (field === 'template') { visible(ui, 'Branch name'); inputValue(ui, worktreeSettings.branchTemplate); }
    if (field === 'copy files') { visible(ui, 'Files to copy'); inputValue(ui, worktreeSettings.copy.join('\n')); }
    if (field === 'setup') { visible(ui, 'Setup command'); inputValue(ui, worktreeSettings.setup); }
    if (field === 'wait first message') {
      visible(ui, 'First message waits for setup');
      const toggle = ui.nodes().find(node => node.type === 'Toggle'); assert.ok(toggle, 'wait-for-setup toggle');
      assert.equal(toggle.args[0].isOn, true);
    }
    if (field === 'cleanup') {
      visible(ui, 'Cleanup');
      assert.ok(ui.texts().some(text => text.includes('When the last session in a worktree is archived')));
    }
    assert.equal(f.rpc('projects.setWorktreeSettings').length, 0, 'reading settings has no write side effect');
  });
}

async function workflowMenu(ui) { await click(ui, 'Add'); await click(ui, 'Workflow'); }

for (const git of [false, true]) for (const pace of ['Quick', 'Thorough']) {
  test(`L17 workflow creation git=${git} pace=${pace} carries executor picks and opens task`, async t => {
    const f = await newSession(t, seedCreation(t, { condition: git ? 'git' : 'non-git' }));
    await workflowMenu(f.ui); await click(f.ui, pace); await click(f.ui, 'Review workflow');
    visible(f.ui, 'Who does each step');
    await click(f.ui, 'Finish step');
    const executor = f.ui.nodes().filter(node => node.type === 'Text' && node.args[0] === 'Claude Code').at(-1);
    assert.ok(executor, 'Claude Code executor choice');
    await f.ui.click(executor); await settle(); f.ui.refresh(); await click(f.ui, 'Close');
    await click(f.ui, 'Start task');
    assert.deepEqual(callParams(f, 'tasks.start'), [{ host: 'H', params: { projectPath: '/mobile', workflowId: 'review',
      text: 'First prompt', pace: pace.toLowerCase(), agentId: 'codex', options: { model: 'gpt-5' },
      pins: { finish: { agentId: 'claude-code', model: null, effort: null } }, ...(git ? { worktree: { base: 'main' } } : {}) } }]);
    assert.equal(f.rpc('sessions.create').length, 0);
    assert.equal('mode' in f.rpc('tasks.start')[0].params.options, false);
    f.root.refresh(); assert.equal(f.root.instance.overlayRoute, 'task');
    const task = f.root.nodes().find(node => node.args[0]?.taskId === 'task-1');
    assert.ok(task, 'created task detail is the navigation target'); assert.equal(task.args[0].hostId, 'H');
  });
}

for (const scope of ['host', 'project']) test(`L17 workflow choice is remembered per ${scope}`, async t => {
  const f = await newSession(t, seedCreation(t, { condition: 'non-git' }));
  await workflowMenu(f.ui); await click(f.ui, 'Review workflow'); visible(f.ui, 'Who does each step');
  const from = scope === 'host' ? 'Desktop H' : 'mobile';
  const to = scope === 'host' ? 'Desktop H2' : 'backend';
  await click(f.ui, from); await click(f.ui, to); f.ui.refresh(); absent(f.ui, 'Who does each step');
  await workflowMenu(f.ui); await click(f.ui, 'Chat');
  await click(f.ui, to); await click(f.ui, from); f.ui.refresh(); visible(f.ui, 'Who does each step');
  await click(f.ui, 'Start task');
  assert.equal(f.rpc('tasks.start').length, 1);
  assert.equal(f.rpc('tasks.start')[0].hostId, 'H');
  assert.equal(f.rpc('tasks.start')[0].params.projectPath, '/mobile');
  assert.equal(f.rpc('tasks.start')[0].params.workflowId, 'review');
});

for (const issue of ['offline', 'no project', 'approval required', 'changed', 'parse error', 'no compatible agent', 'market return']) {
  test(`L18 workflow ${issue} follows the selected host's availability and records`, async t => {
    const f = await newSession(t, seedCreation(t, { issue }));
    if (issue === 'offline' || issue === 'no project') {
      await click(f.ui, 'Add'); absent(f.ui, 'Workflow');
      assert.equal(f.rpc('tasks.start').length, 0);
      if (issue === 'offline') assert.equal(f.rpc('workflows.list').length, 0);
      else assert.ok(f.rpc('projects.list').some(call => call.hostId === 'H'));
      return;
    }
    await workflowMenu(f.ui);
    if (issue === 'market return') {
      await click(f.ui, 'Find more workflows in the Marketplace…'); f.root.refresh();
      assert.equal(f.root.instance.overlayRoute, 'market');
      f.root.instance.onBackPress(); f.root.refresh();
      assert.equal(f.root.instance.overlayRoute, 'create');
      const page = f.root.nodes().find(node => node.type === 'NewSessionPage'); assert.ok(page);
      const returned = await screen(t, 'NewSessionPage', page.args[0]);
      returned.instance.aboutToAppear(); await settle(); returned.refresh();
      assert.ok(returned.find('First prompt'), 'return keeps the draft');
      await workflowMenu(returned); visible(returned, 'Review workflow');
    } else {
      const label = { 'approval required': 'Workflow needs approval', changed: 'Changed', 'parse error': 'Has problems' }[issue];
      if (label) visible(f.ui, label);
      await click(f.ui, 'Review workflow');
      if (issue === 'no compatible agent') {
        visible(f.ui, 'Only Claude Code and Codex agents work on workflow steps: choose one of them.');
        await click(f.ui, 'Start task');
      } else {
        f.root.refresh(); assert.equal(f.root.instance.overlayRoute, 'workflow');
        const page = f.root.nodes().find(node => node.args[0]?.workflowId === 'review');
        assert.ok(page, 'selected workflow detail');
        const detail = await screen(t, page.type, page.args[0]);
        detail.instance.aboutToAppear?.(); await settle(); detail.refresh();
        if (issue === 'parse error') visible(detail, 'Unknown executor');
        const reads = f.rpc('workflows.read'); assert.ok(reads.length > 0, 'opens workflow problem details');
        assert.equal(reads.at(-1).hostId, 'H'); assert.equal(reads.at(-1).params.workflowId, 'review');
      }
    }
    assert.equal(f.rpc('tasks.start').length, 0, 'blocked or browsing workflow cannot start a task');
  });
}
