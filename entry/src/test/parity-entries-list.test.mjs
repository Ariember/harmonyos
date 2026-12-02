import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { fixture, screen, visible, absent, click, settle, deferred, kit, response, rawSession } from './parity/entries-fixture.mjs';

function list(f, sessions) { f.receive(response(f.wire, f.wire.listSessions(), sessions)); }
async function home(t, sessions) {
  const f = fixture(t); if (sessions) list(f, sessions);
  const ui = await screen(t, 'HomeSessionsTab', { store: f.store }); return { ...f, ui };
}
async function rowMenu(ui) {
  visible(ui, 'Search repair');
  await ui.longPress('Search repair');
}

test('L01 waiting/running/recent buckets and pinned-time ordering', async t => {
  const f = await home(t, [
    rawSession({ id: 'waiting', status: 'awaiting_permission' }), rawSession({ id: 'running', status: 'running' }),
    rawSession({ id: 'early-pin', pinnedAt: 1, updatedAt: 1 }), rawSession({ id: 'late-pin', pinnedAt: 2, updatedAt: 1000 }),
    rawSession({ id: 'older', updatedAt: 10 }), rawSession({ id: 'newer', updatedAt: 20 }),
  ]);
  const grouped = kit.groupInboxSessions(f.store.sessions, null, '');
  assert.deepEqual(grouped.needsYou.map(s => s.id), ['H/waiting']);
  assert.deepEqual(grouped.running.map(s => s.id), ['H/running']);
  assert.deepEqual(grouped.recent.map(s => s.id), ['H/early-pin', 'H/late-pin', 'H/newer', 'H/older']);
  visible(f.ui, 'Needs you'); visible(f.ui, 'Running'); visible(f.ui, 'Recent');
});
for (const scenario of ['project filter', 'change computer', 'empty']) test(`L02 ${scenario}`, async t => {
  const f = await home(t, scenario === 'empty' ? [] : [rawSession({ title: 'Mobile', projectPath: '/mobile' }),
    rawSession({ id: 'backend', title: 'Backend approval', projectPath: '/backend', status: 'awaiting_permission' })]);
  if (scenario === 'empty') { visible(f.ui, 'New session'); return; }
  await click(f.ui, 'Projects'); await click(f.ui, 'mobile');
  visible(f.ui, 'Backend approval'); visible(f.ui, 'Mobile');
  if (scenario === 'change computer') { f.addHost('H2'); await click(f.ui, 'Computers'); await click(f.ui, 'Desktop H2'); absent(f.ui, 'mobile'); }
});

for (const item of ['computer', 'project', 'parent', 'no project', 'child', 'started step', 'subagent', 'new session']) {
  test(`L03 project tree ${item}`, async t => {
    const f = await home(t, [rawSession(), rawSession({ id: 'child', title: 'Child', parentId: 'S' }),
      rawSession({ id: 'step', title: 'Started step', origin: 'task', status: 'running' }),
      rawSession({ id: 'subagent', title: 'Subagent', origin: 'subagent', parentId: 'S' }),
      rawSession({ id: 'scratch', title: 'Scratch', projectPath: '' })]);
    await click(f.ui, 'By project');
    const label = { computer: 'Desktop H', project: 'mobile', parent: 'Search repair', 'no project': 'No project',
      child: 'Child', 'started step': 'Started step', subagent: 'Subagent', 'new session': 'New session' }[item];
    visible(f.ui, label);
    if (['computer', 'project', 'parent'].includes(item)) {
      await click(f.ui, label); absent(f.ui, 'Child'); await click(f.ui, label); visible(f.ui, 'Child');
    }
  });
}
for (const filter of ['All', 'Running', 'Waiting']) for (const empty of [false, true]) test(`L04 host list ${filter} empty=${empty}`, async t => {
  const f = fixture(t);
  list(f, empty ? [] : [rawSession(), rawSession({ id: 'r', title: 'Running session', status: 'running' }),
    rawSession({ id: 'w', title: 'Waiting session', status: 'awaiting_permission' })]);
  const ui = await screen(t, 'HostsView', { store: f.store });
  await click(ui, 'Desktop H'); await click(ui, filter);
  if (empty) visible(ui, 'New session');
  else if (filter === 'Running') { visible(ui, 'Running session'); absent(ui, 'Waiting session'); }
  else if (filter === 'Waiting') { visible(ui, 'Waiting session'); absent(ui, 'Running session'); }
  else { visible(ui, 'Running session'); visible(ui, 'Waiting session'); }
});

for (const action of ['Pin', 'Mark as unread', 'Archive', 'Delete…', 'Rename…', 'Mute', 'Fork',
  'Open pull request #12', 'Copy resume command', 'New sub-session', 'Stop']) {
  test(`L05 row management ${action}`, async t => {
    const f = await home(t, [rawSession({ status: 'running', acpSessionId: 'acp-1', muted: false,
      prs: [{ number: 12, url: 'https://github.com/KettuAI/harmonyos/pull/12', owner: 'KettuAI', repo: 'harmonyos' }] })]);
    await rowMenu(f.ui); visible(f.ui, action);
    assert.equal(f.calls.length, 0, 'opening the menu does not mutate a session');
  });
}
for (const version of ['0.1.12', '0.1.13']) for (const mode of ['only', 'all']) for (const result of ['success', 'failure', 'undo']) {
  test(`L06 archive ${mode} host=${version} ${result}`, async t => {
    const f = await home(t, [rawSession(), rawSession({ id: 'child', title: 'Child', parentId: 'S', status: 'running' })]);
    f.store.hosts[0].version = version;
    f.replies.set('sessions.archive', () => { if (result === 'failure') throw new Error('Archive refused'); return null; });
    await rowMenu(f.ui); await click(f.ui, 'Archive');
    await click(f.ui, mode === 'only' ? 'Only this session' : 'Archive all');
    assert.deepEqual(f.rpc('sessions.archive')[0].params, mode === 'only' ? { sessionId: 'S', subSessions: false } : { sessionId: 'S' });
    if (result === 'failure') visible(f.ui, 'Search repair');
    else {
      absent(f.ui, 'Search repair');
      if (result === 'undo') { await click(f.ui, 'Undo'); assert.equal(f.rpc('sessions.unarchive').length, 1); assert.equal(f.rpc('sessions.retry').length, 0); }
    }
  });
}

for (const source of ['filter', 'computer settings', 'project']) for (const action of ['view', 'clear project', 'restore', 'delete']) {
  test(`L07 archived from ${source}, ${action}`, async t => {
    const f = fixture(t);
    list(f, [rawSession({ archivedAt: 10 }), rawSession({ id: 'recent', title: 'Recently archived', archivedAt: 20 }),
      rawSession({ id: 'bot', title: 'Bot main', origin: 'bot', archivedAt: 30 }),
      rawSession({ id: 'subagent', title: 'Subagent', origin: 'subagent', archivedAt: 40 })]);
    const ui = await screen(t, source === 'filter' ? 'HomeSessionsTab' : 'HostsView', { store: f.store });
    if (source !== 'filter') await click(ui, 'Desktop H');
    if (source === 'project') await click(ui, 'mobile');
    await click(ui, 'Archived');
    assert.ok(ui.texts().indexOf('Recently archived') < ui.texts().indexOf('Search repair'));
    absent(ui, 'Bot main'); absent(ui, 'Subagent');
    if (action === 'clear project') await click(ui, 'All projects');
    if (action === 'restore') { await click(ui, 'Restore'); assert.equal(f.rpc('sessions.unarchive').length, 1); }
    if (action === 'delete') { await click(ui, 'Delete…'); assert.equal(f.rpc('sessions.delete').length, 0); await click(ui, 'Delete'); assert.equal(f.rpc('sessions.delete').length, 1); }
  });
}

for (const location of ['computer', 'project']) test(`L08 ${location} limits recents to five and opens full list`, async t => {
  const f = fixture(t);
  f.store.hostProjectsByHost.H = Array.from({ length: 7 }, (_, i) => ({ path: `/p${i}`, name: `Project ${i}` }));
  list(f, Array.from({ length: 8 }, (_, i) => rawSession({ id: `s${i}`, title: `Session ${i}`, updatedAt: i, projectPath: '/p6' })));
  const ui = await screen(t, 'HostsView', { store: f.store }); await click(ui, 'Desktop H');
  if (location === 'project') await click(ui, 'Project 6');
  const prefix = location === 'computer' ? 'Project ' : 'Session ';
  assert.equal(ui.texts().filter(text => text.startsWith(prefix)).length, 5);
  await click(ui, 'See all');
  assert.equal(ui.texts().filter(text => text.startsWith(prefix)).length, location === 'computer' ? 7 : 8);
});

for (const action of ['New session', 'Import sessions', 'Terminal', 'Worktree settings', 'Remove']) {
  for (const condition of ['available', 'offline', 'missing', 'no terminal permission', 'non-git']) test(`L09 ${action} ${condition}`, async t => {
    const f = fixture(t, { signal: condition === 'offline' ? 'offline' : 'connected' });
    f.store.hostProjectsByHost.H = [{ path: '/mobile', name: 'mobile', missing: condition === 'missing', git: condition !== 'non-git' }];
    f.store.hosts[0].terminalAllowed = condition !== 'no terminal permission';
    const ui = await screen(t, 'HostsView', { store: f.store }); await click(ui, 'Desktop H'); await click(ui, 'mobile');
    const control = ui.find(action); assert.ok(control, `${action} project control`);
    const disabled = condition === 'offline' || condition === 'missing' || action === 'Terminal' && condition === 'no terminal permission' || action === 'Worktree settings' && condition === 'non-git';
    assert.equal(control.attrs.enabled !== false, action === 'Remove' || !disabled);
    if (action === 'Remove') { await click(ui, 'Remove'); assert.equal(f.calls.filter(call => call.method === 'projects.remove').length, 0); visible(ui, 'Cancel'); }
  });
}

for (const [source, component] of [['navigation', 'Index'], ['search', 'GlobalSearchPage'], ['home empty', 'HomeSessionsTab'],
  ['computer', 'HostsView'], ['project', 'HostsView'], ['artifact suggestion', 'ArtifactsTabView'], ['market publishing', 'SearchMarketplace']]) {
  for (const width of [390, 1024]) test(`L11 new session from ${source} width=${width}`, async t => {
    const f = fixture(t); const opened = [];
    const ui = await screen(t, component, { store: f.store, hostId: 'H', viewportWidth: width,
      onCreate: () => opened.push('create') }, { shallow: component === 'Index' });
    if (source === 'computer' || source === 'project') await click(ui, 'Desktop H');
    if (source === 'project') await click(ui, 'mobile');
    await click(ui, 'New session');
    assert.equal(f.rpc('sessions.create').length, 0);
    if (component === 'Index') assert.equal(ui.instance.overlayRoute, 'create');
    else assert.ok(opened.length === 1 || ui.nodes().some(node => node.type === 'NewSessionPage'));
  });
}

for (const [path, windows] of [['/tmp/', false], ['C:\\', true], ['\\\\server\\share\\', true], ['', false], ['/missing/', false], ['/denied/', false]]) {
  test(`L12 remote folder ${JSON.stringify(path)}`, async t => {
    const f = fixture(t); const added = [];
    f.replies.set('paths.complete', () => {
      if (path === '/denied/') throw new Error('Access denied');
      return { folder: path, entries: [], exact: path === '/missing/' ? null : { kind: 'folder' } };
    });
    f.replies.set('paths.drives', () => ['C:\\']);
    f.replies.set('projects.add', () => ({ path: `${path}canonical`, name: 'Canonical' }));
    const ui = await screen(t, 'HostFolderBrowser', { store: f.store, hostId: 'H', hostName: 'Desktop H', windows,
      onAdded: (host, project) => added.push({ host, project }) });
    await ui.instance.load(path); ui.refresh();
    await ui.instance.openFolder(); ui.refresh();
    if (path && !['/missing/', '/denied/'].includes(path)) {
      assert.deepEqual(added, [{ host: 'H', project: { path: `${path}canonical`, name: 'Canonical' } }]);
    } else { assert.equal(f.rpc('projects.add').length, 0); if (path) assert.ok(ui.instance.failure); }
  });
}
test('L12 switching computer invalidates an old folder reply', async t => {
  const f = fixture(t); f.addHost('H2'); const pending = deferred();
  f.replies.set('paths.complete', (_req, host) => host === 'H' ? pending.promise : { folder: '/new/', exact: { kind: 'folder' }, entries: [] });
  const ui = await screen(t, 'HostFolderBrowser', { store: f.store, hostId: 'H', windows: false });
  const old = ui.instance.load('/old/'); ui.instance.aboutToDisappear();
  ui.instance.hostId = 'H2'; await ui.instance.load('/new/');
  pending.resolve({ folder: '/old/', exact: { kind: 'folder' }, entries: [{ name: 'stale', kind: 'folder' }] });
  await old; assert.equal(ui.instance.path, '/new/'); assert.deepEqual(ui.instance.children, []);
});

async function creation(t, options = {}) {
  const f = fixture(t, options); const opened = [];
  f.replies.set('sessions.prepare', () => ({ ...rawSession({ id: 'prepared' }), prepared: { config: [] } }));
  f.replies.set('sessions.create', () => rawSession({ id: 'new-session' }));
  const ui = await screen(t, 'NewSessionPage', { store: f.store, hosts: f.store.hosts,
    hostId: 'H', agentId: 'codex', agents: [{ id: 'codex', name: 'Codex' }], projects: [{ path: '/mobile', name: 'mobile' }],
    prompt: 'First prompt', visible: true, onCreated: id => opened.push(id) });
  return { ...f, ui, opened };
}
for (const outcome of ['success', 'failed']) test(`L13 prepared create ${outcome}`, async t => {
  const f = await creation(t);
  if (outcome === 'failed') f.replies.set('sessions.create', () => { throw new Error('Create refused'); });
  await f.ui.instance.prepare();
  assert.deepEqual(f.rpc('sessions.prepare')[0].params, { agentId: 'codex', projectPath: '/mobile' });
  await f.ui.instance.start(); f.ui.refresh();
  assert.deepEqual(f.rpc('sessions.create')[0].params, { agentId: 'codex', projectPath: '/mobile', options: {},
    preparedId: 'prepared', prompt: [{ type: 'text', text: 'First prompt' }] });
  if (outcome === 'failed') { assert.equal(f.ui.instance.prompt, 'First prompt'); assert.deepEqual(f.opened, []); visible(f.ui, f.ui.instance.strings.nsStartFailed); }
  else { assert.deepEqual(f.opened, ['H/new-session']); assert.equal(f.rpc('sessions.create').length, 1); }
});

for (const state of ['offline', 'no agent', 'blank', 'uploading', 'attachment ready']) test(`L14 create gate ${state}`, async t => {
  const f = await creation(t);
  if (state === 'offline') f.ui.instance.hosts = [{ ...f.store.hosts[0], connection: 'offline', signal: 'offline' }];
  if (state === 'no agent') f.ui.instance.agentId = '';
  if (state === 'blank' || state === 'attachment ready') f.ui.instance.prompt = '   ';
  if (state === 'uploading' || state === 'attachment ready') {
    const box = f.store.attachmentBox('new-session', 'H');
    box.putBack([{ key: 'proof', name: 'proof.txt', ...(state === 'attachment ready' ? {
      record: { id: 'attachment', name: 'proof.txt', mimeType: 'text/plain', path: '/proof.txt' },
    } : {}) }]);
    assert.equal(attachmentsReady(f.store.newTiles), state === 'attachment ready');
  }
  await f.ui.instance.start();
  assert.equal(f.rpc('sessions.create').length, state === 'attachment ready' ? 1 : 0);
  if (state === 'attachment ready') assert.deepEqual(f.rpc('sessions.create')[0].params.prompt, [{ type: 'attachment', id: 'attachment' }]);
});
