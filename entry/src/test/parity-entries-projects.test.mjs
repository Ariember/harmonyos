import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, screen, visible, absent, click, settle, deferred, response, event, rawSession } from './parity/entries-fixture.mjs';
import { parseHostWelcome } from '../../../kettu_kit/src/main/ets/protocol/HostConnection.ts';
import { PROTOCOL_VERSION } from '../../../kettu_kit/src/main/ets/protocol/ProtocolTypes.ts';

// iOS a1961418 ProjectPage.swift, HostView.swift and HostClient+Projects.swift.
const worktreeSettings = { branchTemplate: 'kettu/{slug}', copy: ['.env'], setup: 'pnpm install', waitForSetup: true };

function gitStatus(projectPath, repo) {
  return { projectPath, repo: repo ? { root: projectPath, gitDir: `${projectPath}/.git` } : null,
    head: { branch: repo ? 'main' : null, oid: repo ? 'abc123' : null, detached: false },
    upstream: null, base: null, changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 },
    operation: null, commits: [], remote: null, defaultBranch: 'main', push: null, lastFetchedAt: null, updatedAt: 1, stale: false };
}

function seed(t, condition = 'available') {
  const f = fixture(t);
  f.addHost('H2');
  f.store.selectedHostId = 'H2';
  const projects = [{ path: '/mobile', name: 'mobile', missing: false, lastOpenedAt: 10 }];
  f.replies.set('projects.list', () => projects);
  f.store.hostProjectsByHost.H = response(f.wire, f.wire.listProjects(), projects).projects;
  const endpoint = { id: 'H', hostKey: 'fixture-key', name: 'Desktop H', platform: 'darwin', version: '0.1.13', addresses: [], route: 'direct' };
  f.welcome = terminal => parseHostWelcome({ type: 'welcome', protocol: PROTOCOL_VERSION,
    host: { name: endpoint.name, platform: endpoint.platform, version: endpoint.version },
    ...(terminal === undefined ? {} : { terminal }) }, endpoint);
  f.store.showHost(f.welcome(true), 'connected');
  f.replies.set('git.status', request => gitStatus(request.params.projectPath, condition !== 'non-git'));
  f.replies.set('projects.worktreeSettings', () => worktreeSettings);
  return f;
}

async function computer(t, f) {
  const ui = await screen(t, 'HostsView', { store: f.store });
  await click(ui, 'Desktop H');
  return ui;
}

function isEnabled(node) {
  for (let parent = node; parent?.attrs; parent = parent.parent) {
    if (parent.attrs.enabled === false) return false;
  }
  return true;
}

function projectsAll(ui) {
  const all = ui.nodes().filter(node => node.type === 'Button' && node.args[0] === 'All' || node.type === 'Text' && node.args[0] === 'All');
  for (let section = ui.find('Projects'); section?.children; section = section.parent) {
    const inside = all.filter(node => {
      for (let parent = node; parent; parent = parent.parent) if (parent === section) return true;
      return false;
    });
    if (inside.length === 1) return inside[0];
  }
  assert.fail('Projects section has its own All action');
}

test('L08 computer shows five most recently opened available projects and All opens all projects', async t => {
  const f = seed(t);
  const projects = Array.from({ length: 7 }, (_, i) => ({ path: `/p${i}`, name: `Project ${i}`, lastOpenedAt: i }));
  projects.push({ path: '/missing', name: 'Missing project', missing: true, lastOpenedAt: 1000 });
  f.replies.set('projects.list', () => projects);
  f.store.hostProjectsByHost.H = response(f.wire, f.wire.listProjects(), projects).projects;
  const ui = await computer(t, f);
  assert.deepEqual(ui.texts().filter(text => /^Project \d+$/.test(text)), ['Project 6', 'Project 5', 'Project 4', 'Project 3', 'Project 2']);
  absent(ui, 'Missing project');
  await ui.click(projectsAll(ui)); await settle(); ui.refresh();
  assert.deepEqual(ui.texts().filter(text => /^Project \d+$/.test(text)).sort(), projects.slice(0, 7).map(p => p.name).sort());
  absent(ui, 'Missing project');
});

test('L08 project shows five recent top-level sessions, total, worktrees and archived count', async t => {
  const f = seed(t);
  const sessions = Array.from({ length: 8 }, (_, i) => rawSession({ id: `s${i}`, title: `Session ${i}`, updatedAt: i,
    ...(i >= 6 ? { worktree: { path: '/trees/feature', branch: 'feature/list' } } : {}) }));
  sessions.push(rawSession({ id: 'child', title: 'Child excluded', parentId: 's7', updatedAt: 100 }),
    rawSession({ id: 'scratch', title: 'Scratch excluded', scratch: true, updatedAt: 101 }),
    rawSession({ id: 'archived', title: 'Archived excluded', archivedAt: 20, updatedAt: 102 }),
    rawSession({ id: 'other', title: 'Other project excluded', projectPath: '/other', updatedAt: 103 }));
  f.receive(response(f.wire, f.wire.listSessions(), sessions));
  const ui = await computer(t, f);
  await click(ui, 'mobile');
  assert.deepEqual(ui.texts().filter(text => /^Session \d+$/.test(text)), ['Session 7', 'Session 6', 'Session 5', 'Session 4', 'Session 3']);
  for (const title of ['Child excluded', 'Scratch excluded', 'Archived excluded', 'Other project excluded']) absent(ui, title);
  visible(ui, 'Sessions'); visible(ui, '8');
  visible(ui, 'Worktrees'); visible(ui, 'feature/list'); visible(ui, '/trees/feature'); visible(ui, '2');
  visible(ui, 'Archived sessions'); visible(ui, '1');
});

for (const action of ['New session', 'Import sessions', 'Open in terminal', 'Worktree settings', 'Remove project']) {
  for (const condition of ['available', 'cold offline', 'offline after Git status', 'missing', 'non-git']) {
    test(`L09 ${action} ${condition} follows project, permission and host Git status`, async t => {
      const f = seed(t, condition);
      let ui = await computer(t, f);
      await click(ui, 'mobile');
      assert.ok(f.rpc('git.status').some(call => call.hostId === 'H' && call.params.projectPath === '/mobile'), 'project reads its own Git status');
      if (condition === 'missing') {
        f.receive(event(f.wire, { type: 'projects.changed', projects: [{ path: '/mobile', name: 'mobile', missing: true, lastOpenedAt: 10 }] }));
        ui.refresh();
      }
      if (condition.includes('offline')) {
        f.store.showHost(f.welcome(true), 'offline');
        if (condition === 'cold offline') {
          const page = ui.nodes().find(node => node.type === 'ProjectPage');
          assert.ok(page, 'project page reached through the computer');
          page.instance.aboutToDisappear?.();
          const before = f.rpc('git.status').length;
          ui = await screen(t, page.type, page.args[0]);
          ui.instance.aboutToAppear?.(); await settle();
          assert.equal(f.rpc('git.status').length, before, 'cold offline page cannot read Git status');
        }
        ui.refresh();
      }
      const label = { 'Import sessions': 'Import sessions…', 'Worktree settings': 'Worktree settings…', 'Remove project': 'Remove project…' }[action] ?? action;
      if (action === 'Worktree settings' && ['non-git', 'cold offline'].includes(condition)) {
        absent(ui, label);
        return;
      }
      visible(ui, label);
      const disabled = condition.includes('offline') || condition === 'missing' && action !== 'Remove project';
      assert.equal(isEnabled(ui.find(label)), !disabled);
      if (disabled) {
        const before = f.calls.length;
        await click(ui, label);
        assert.equal(f.calls.length, before, 'disabled control starts no request');
      } else if (action === 'Worktree settings') {
        await click(ui, label); ui.refresh();
        assert.ok(f.rpc('projects.worktreeSettings').some(call => call.hostId === 'H' && call.params.path === '/mobile'));
        assert.ok(ui.nodes().some(node => ['TextInput', 'TextArea'].includes(node.type) && node.args[0]?.text === worktreeSettings.branchTemplate), 'settings show the host branch template');
      }
    });
  }
}

for (const terminal of [undefined, false, true]) test(`L09 terminal permission from welcome=${terminal} reaches the source project page`, async t => {
  const f = seed(t);
  f.store.showHost(f.welcome(terminal), 'connected');
  const ui = await computer(t, f);
  await click(ui, 'mobile');
  visible(ui, 'New session');
  if (terminal === true) {
    visible(ui, 'Open in terminal');
    assert.equal(isEnabled(ui.find('Open in terminal')), true);
  } else absent(ui, 'Open in terminal');
});

for (const outcome of ['cancel', 'success', 'failure']) test(`L09 remove project ${outcome} confirms running work and retains remote files`, async t => {
  const f = seed(t);
  const sessions = [rawSession({ status: 'running' }), rawSession({ id: 'idle', title: 'Idle work' }),
    rawSession({ id: 'archived', title: 'Archived work', archivedAt: 10 }),
    rawSession({ id: 'other', title: 'Other project', projectPath: '/other', status: 'running' })];
  f.receive(response(f.wire, f.wire.listSessions(), sessions));
  const remoteFiles = new Map([['/mobile/main.ts', 'export const kept = true;'], ['/other/main.ts', 'other']]);
  const beforeFiles = [...remoteFiles];
  f.replies.set('sessions.runningWork', () => ({ sessions: [{ sessionId: 'S', agentId: 'codex', title: 'Search repair',
    turn: true, waiting: 0, commands: ['pnpm build'], tasks: [], subagents: [], scheduled: 0, unnamed: false }] }));
  // Any remote deletion call would change these files, including a mistakenly inferred project cleanup.
  for (const method of ['files.delete', 'paths.delete', 'paths.remove']) f.replies.set(method, request => {
    remoteFiles.delete(request.params.path); return null;
  });
  const receipt = deferred();
  f.replies.set('projects.remove', () => receipt.promise);
  const ui = await computer(t, f);
  await click(ui, 'mobile'); await click(ui, 'Remove project…'); ui.refresh();
  assert.deepEqual(f.rpc('sessions.runningWork').map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H', params: { sessionIds: ['S'] } }]);
  assert.equal(f.rpc('projects.remove').length, 0, 'opening confirmation has no remove request');
  assert.ok(ui.texts().some(text => text.includes('3 sessions leave Kettu')));
  assert.ok(ui.texts().some(text => text.includes('Search repair') && text.includes('running') && text.includes('stop')));
  assert.ok(ui.texts().some(text => text.includes('folder and its files stay on Desktop H')));
  if (outcome === 'cancel') {
    await click(ui, 'Cancel');
    assert.equal(f.rpc('projects.remove').length, 0);
    visible(ui, 'mobile');
  } else {
    const removing = ui.click('Remove'); await settle();
    assert.deepEqual(f.rpc('projects.remove').map(call => ({ host: call.hostId, params: call.params })),
      [{ host: 'H', params: { path: '/mobile' } }]);
    if (outcome === 'failure') receipt.reject(new Error('Project removal refused'));
    else {
      f.receive(event(f.wire, { type: 'projects.changed', projects: [] }));
      for (const session of sessions.filter(session => session.projectPath === '/mobile')) {
        f.receive(event(f.wire, { type: 'session.removed', sessionId: session.id }));
      }
      receipt.resolve(null);
    }
    await removing; await settle(); ui.refresh();
    if (outcome === 'failure') {
      assert.ok(ui.texts().some(text => text.includes('Project removal refused')));
      assert.ok(f.store.sessions.some(session => session.id === 'H/S'));
      assert.ok(f.store.hostProjectsByHost.H.some(project => project.path === '/mobile'));
    } else {
      absent(ui, 'Remove project…');
      assert.ok(!f.store.sessions.some(session => session.id === 'H/S'));
      assert.ok(!f.store.hostProjectsByHost.H.some(project => project.path === '/mobile'));
    }
  }
  assert.deepEqual([...remoteFiles], beforeFiles);
  assert.equal(f.calls.filter(call => /^(files|paths)\.(delete|remove)$/.test(call.method)).length, 0);
  assert.ok(f.store.sessions.some(session => session.id === 'H/other'));
  assert.ok(f.store.sessions.some(session => session.id === 'H2/S'), 'same-id session on another computer stays');
  assert.equal(f.calls.filter(call => call.hostId === 'H2').length, 0);
});
