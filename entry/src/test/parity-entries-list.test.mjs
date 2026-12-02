import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, screen, visible, absent, click, deferred, kit, response, rawSession } from './parity/entries-fixture.mjs';

function list(f, sessions) { f.receive(response(f.wire, f.wire.listSessions(), sessions)); }
async function home(t, sessions) {
  const f = fixture(t); if (sessions) list(f, sessions);
  const ui = await screen(t, 'HomeSessionsTab', { store: f.store }); return { ...f, ui };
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
