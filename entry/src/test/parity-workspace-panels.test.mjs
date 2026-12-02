import assert from 'node:assert/strict';
import test from 'node:test';
import { readyTile } from './parity/composer-fixture.mjs';
import {
  workspace, panel, shown, enabled, change, requested, settle, failure,
  project, folder, sessionId, gitStatus,
} from './parity/workspace-fixture.mjs';

const panels = ['Files', 'Changes', 'Artifacts', 'Terminals and devices', 'Board', 'Sub-sessions', 'Requests'];
const files = { paths: ['src/one.ts', 'src/two.ts', '.env.example', 'README.md', 'empty.txt'], truncated: false };
const fileReplies = { 'files.list': files, 'git.status': gitStatus(), 'git.changes': [], 'artifacts.list': [] };

for (const label of [...panels, 'Find in session', 'Session info', 'Side chat']) {
  test(`P01 ordinary session panel exposes ${label}`, async t => {
    const f = workspace(t, { session: { sideChat: { route: 'codex', entries: [] } }, replies: fileReplies });
    const ui = f.show();
    await ui.click('Side panel');
    shown(ui, label);
    enabled(ui, label);
  });
}

test('P01 panel has a half-second long-press interaction', t => {
  const f = workspace(t);
  const ui = f.show();
  shown(ui, 'Side panel');
  const gesture = ui.nodes().find(node => node.type === 'LongPressGesture');
  assert.ok(gesture, 'The rendered panel must register a long-press gesture');
  assert.equal(gesture.args[0].duration, 500);
  assert.equal(typeof gesture.attrs.onAction, 'function');
});

for (const [label, method, expectedPath] of [
  ['Files', 'files.list', folder], ['Changes', 'git.status', folder], ['Artifacts', 'artifacts.list', project],
]) {
  test(`P02 ${label} scopes the actual request to ${expectedPath}`, async t => {
    const f = workspace(t, { replies: fileReplies });
    await panel(f, label);
    if (label === 'Artifacts') {
      requested(f, method, {});
      assert.equal(f.store.activeSummary.projectPath, project);
    } else requested(f, method, { projectPath: expectedPath });
  });
}

test('P02 session open preserves the resolved worktree alongside the original project', t => {
  const f = workspace(t);
  assert.equal(f.store.activeSummary.projectPath, project);
  assert.equal(f.store.activeThread.folder, folder);
});

test('P02 unresolved working directory renders a loading indicator and sends no file request', async t => {
  const f = workspace(t, { session: { folder: null }, replies: fileReplies });
  const ui = await panel(f, 'Files');
  assert.ok(ui.nodes().some(node => node.type === 'LoadingProgress'));
  assert.equal(f.requests('files.list').length, 0);
});

for (const origin of ['user', 'subagent']) {
  test(`P02 ${origin} session restricts unavailable panels`, async t => {
    const f = workspace(t, { session: { origin }, replies: {
      ...fileReplies, 'devices.environment': failure('unavailable'), 'devices.list': [],
    } });
    const ui = f.show();
    await ui.click('Side panel');
    shown(ui, 'Files');
    assert.equal(ui.find('Terminals and devices'), undefined);
    assert.equal(Boolean(ui.find('Sub-sessions')), origin !== 'subagent');
  });
}

for (const [field, initial, updated] of [['unstaged', 1, 2], ['insertions', 2, 8], ['deletions', 1, 4]]) {
  test(`P03 panel changes ${field} after a host status update`, async t => {
    const status = gitStatus({ changes: { ...gitStatus().changes, [field]: initial } });
    const f = workspace(t, { replies: { ...fileReplies, 'git.status': () => status } });
    const ui = f.show();
    await ui.click('Side panel');
    shown(ui, 'Changes');
    const previous = ui.find('Changes').attrs.accessibilityValue;
    status.changes[field] = updated;
    f.client.receive({ type: 'event', event: { type: 'git.changed', status } });
    await settle(ui);
    assert.notEqual(ui.find('Changes').attrs.accessibilityValue, previous);
  });
}

for (const query of ['src/', '?token', '？token']) {
  test(`P04 file search ${query} filters paths or reads and opens matching line 42`, async t => {
    const f = workspace(t, { replies: { ...fileReplies,
      'files.search': { query: 'token', matches: [{ path: 'src/one.ts', line: 42, text: 'const token = 1;' }], truncated: false },
      'files.read': { kind: 'text', path: 'src/one.ts', text: '\n'.repeat(41) + 'const token = 1;', size: 57, version: 'v1', editable: true },
    } });
    const ui = await panel(f, 'Files');
    await change(ui, 'Filter, or ? to search in files', query);
    if (query === 'src/') {
      shown(ui, 'one.ts', 'two.ts');
      assert.equal(ui.find('README.md'), undefined);
      assert.equal(f.requests('files.search').length, 0);
    } else {
      requested(f, 'files.search', { projectPath: folder, query: 'token' });
      await ui.click('Line 42');
      await settle(ui);
      requested(f, 'files.read', { projectPath: folder, path: 'src/one.ts' });
      shown(ui, '42', 'const token = 1;');
    }
  });
}

for (const action of ['Show hidden files', 'Collapse all', 'All files', 'Changes']) {
  test(`P04 ${action} changes the visible file tree`, async t => {
    const f = workspace(t, { replies: { ...fileReplies,
      'git.changes': [{ path: 'src/one.ts', status: 'modified', staged: false }],
    } });
    const ui = await panel(f, 'Files');
    if (['Show hidden files', 'Collapse all'].includes(action)) await ui.click('More');
    await ui.click(action);
    await settle(ui);
    if (action === 'Show hidden files') shown(ui, '.env.example');
    if (action === 'Collapse all') {
      shown(ui, 'src');
      assert.equal(ui.find('one.ts'), undefined);
    }
    if (action === 'All files') shown(ui, 'README.md');
    if (action === 'Changes') {
      shown(ui, 'one.ts');
      assert.equal(ui.find('README.md'), undefined);
    }
  });
}

test('P04 truncated file listing keeps returned files and explains truncation', async t => {
  const f = workspace(t, { replies: { ...fileReplies, 'files.list': { ...files, truncated: true } } });
  const ui = await panel(f, 'Files');
  shown(ui, 'README.md', 'This project has more files than the list shows.');
});

for (const label of ['Copy path', 'Copy relative path', 'Mention in the conversation', 'Open in terminal', 'Share…']) {
  test(`P05 selected file offers ${label}`, async t => {
    const f = workspace(t, { replies: fileReplies });
    const ui = await panel(f, 'Files');
    await ui.longPress('README.md');
    shown(ui, label);
  });
}

for (const [name, content, expected] of [
  ['code.ts', { kind: 'text', text: 'const answer = 42;', editable: true }, 'const answer = 42;'],
  ['empty.txt', { kind: 'text', text: '', editable: true }, 'This file is empty.'],
  ['README.md', { kind: 'text', text: '# Read me', editable: true }, 'Reading view'],
]) {
  test(`P06 ${name} remains readable when the independent diff read fails`, async t => {
    const f = workspace(t, { replies: { ...fileReplies,
      'files.list': { paths: [name], truncated: false },
      'files.read': { path: name, size: 18, version: 'v1', ...content },
      'git.changes': [{ path: name, status: 'modified', staged: false }],
      'git.fileDiff': failure('unavailable', 'Diff unavailable'),
    } });
    const ui = await panel(f, 'Files');
    await ui.click(name);
    await settle(ui);
    shown(ui, expected);
    if (name.endsWith('.md')) {
      await ui.click('Source view');
      shown(ui, '# Read me');
      await ui.click('Reading view');
      shown(ui, 'Read me');
    }
  });
}

for (const [kind, expected] of [
  ['binary', 'Binary file'], ['too-large', 'Too large to preview'],
  ['future-kind', "Can't show this file"], ['error', "Couldn't open this file"],
]) {
  test(`P07 file read ${kind} has its own visible state`, async t => {
    const f = workspace(t, { replies: { ...fileReplies,
      'files.read': kind === 'error' ? failure('unavailable', 'Disk unavailable') :
        { kind, path: 'README.md', size: 2_000_000, limit: 1_000_000 },
    } });
    const ui = await panel(f, 'Files');
    await ui.click('README.md');
    await settle(ui);
    shown(ui, expected);
    if (kind === 'error') {
      shown(ui, 'Disk unavailable', 'Try again');
      await ui.click('Try again');
      await settle(ui);
      assert.equal(f.requests('files.read').length, 2);
    }
  });
}

for (const cached of [false, true]) {
  test(`P07 offline files ${cached ? 'retain the loaded directory' : 'wait for the computer'}`, async t => {
    const f = workspace(t, { signal: cached ? 'connected' : 'offline', replies: fileReplies });
    const ui = await panel(f, 'Files');
    if (cached) {
      shown(ui, 'README.md');
      f.store.hosts[0] = { ...f.store.hosts[0], connection: 'offline', signal: 'offline' };
      f.store.syncSelection();
      await settle(ui);
      shown(ui, 'README.md');
    } else shown(ui, 'Waiting for Desktop');
    await change(ui, 'Filter loaded files', '?token');
    shown(ui, 'Searching contents needs the computer.');
    assert.equal(f.requests('files.search').length, 0);
  });
}

for (const [origin, status, group] of [
  ['user', 'awaiting_permission', 'Needs you'], ['user', 'running', 'Running'],
  ['user', 'ready', 'Done'], ['agent', 'running', 'Running'], ['subagent', 'ready', 'Done'],
]) {
  test(`P08 ${origin} child ${status} retains parent association and appears under ${group}`, async t => {
    const child = { id: 'child', parentId: sessionId, agentId: 'codex', projectPath: project, title: 'Child work',
      origin: origin === 'agent' ? 'user' : origin, status, updatedAt: 2 };
    const firstMessage = { id: 'start', kind: 'user', at: 1, content: [{ type: 'text', text: 'Inspect the module' }],
      ...(origin === 'agent' ? { from: { sessionId, agentId: 'codex' } } : {}) };
    const f = workspace(t, { replies: { 'sessions.list': [child],
      'sessions.snapshot': { session: child, seq: 0, entries: [firstMessage] },
    } });
    const update = await f.client.call(f.client.wire.listSessions());
    assert.equal(update.sessions.find(item => item.id === 'child')?.parentId, sessionId);
    const ui = await panel(f, 'Sub-sessions');
    shown(ui, group, 'Child work');
    if (origin !== 'subagent') shown(ui, origin === 'agent' ? 'Started by Codex' : 'Started by you');
  });
}

for (const kind of ['text', 'attachment', 'missing-parent', 'missing-agent', 'offline', 'rejected']) {
  test(`P09 new sub-session ${kind} preserves input and parent identity`, async t => {
    const f = workspace(t, { signal: kind === 'offline' ? 'offline' : 'connected', replies: {
      'sessions.create': kind === 'rejected' ? failure('forbidden', 'Cannot create child') :
        { id: 'child', agentId: 'codex', projectPath: project, parentId: sessionId, branch: 'feature/parity', status: 'ready', updatedAt: 2 },
    } });
    if (kind === 'missing-parent') f.store.sessions = [];
    f.store.hostAgentsByHost[f.hostId] = kind === 'missing-agent' ? [] : [{ id: 'codex', name: 'Codex' }];
    f.store.syncSelection();
    const ui = await panel(f, 'Sub-sessions');
    await ui.click('New sub-session');
    if (kind === 'attachment') f.setTiles([readyTile()]);
    else await change(ui, 'What should it do?', 'Investigate regression');
    const blocked = ['missing-parent', 'missing-agent', 'offline'].includes(kind);
    enabled(ui, 'Start sub-session', !blocked);
    await ui.click('Start sub-session');
    await settle(ui);
    if (blocked) assert.equal(f.requests('sessions.create').length, 0);
    else {
      const create = requested(f, 'sessions.create', { parentId: sessionId, projectPath: project, agentId: 'codex' });
      if (kind === 'attachment') {
        assert.ok(create.params.prompt.some(item => item.type === 'ref' && item.ref.kind === 'attachment' &&
          item.ref.attachment.id === readyTile().record.id));
        assert.equal(create.params.prompt.some(item => item.type === 'text' && item.text.trim()), false);
      } else assert.ok(create.params.prompt.some(item => item.type === 'text' && item.text === 'Investigate regression'));
      if (kind === 'rejected') shown(ui, 'Cannot create child', 'Investigate regression');
      else {
        assert.equal(f.store.activeSessionId, `${f.hostId}/child`);
        assert.equal(f.store.activeSummary.projectPath, project);
        assert.equal(f.store.activeSummary.branch, 'feature/parity');
      }
    }
  });
}

test('P05 deleted Git row never reads the deleted path', async t => {
  const f = workspace(t, { replies: { ...fileReplies,
    'git.changes': [{ path: 'gone.ts', status: 'deleted', insertions: 0, deletions: 4 }],
  } });
  const ui = await panel(f, 'Files');
  await ui.click('Changes');
  shown(ui, 'gone.ts');
  enabled(ui, 'gone.ts', false);
  await ui.click('gone.ts');
  assert.equal(f.requests('files.read').length, 0);
});

test('P05 file mention writes the selected relative path to the current draft', async t => {
  const f = workspace(t, { replies: fileReplies });
  const ui = await panel(f, 'Files');
  await ui.longPress('README.md');
  await ui.click('Mention in the conversation');
  assert.ok(f.store.activeDraft.text.includes('README.md'));
  assert.equal(f.requests('sessions.prompt').length, 0);
});

test('P05 file terminal starts beside the selected file in the session worktree', async t => {
  const f = workspace(t, { replies: { ...fileReplies, 'terminals.create': {
    id: 'file-terminal', projectPath: folder, shell: 'zsh', title: 'zsh', busy: false, createdAt: 1, sessionId,
  } } });
  const ui = await panel(f, 'Files');
  await ui.click('src');
  await ui.longPress('one.ts');
  await ui.click('Open in terminal');
  await settle(ui);
  requested(f, 'terminals.create', { projectPath: folder, folder: 'src', sessionId });
});

test('P05 offline file menu hides the terminal action', async t => {
  const f = workspace(t, { replies: fileReplies });
  const ui = await panel(f, 'Files');
  f.store.hosts[0] = { ...f.store.hosts[0], connection: 'offline', signal: 'offline' };
  f.store.syncSelection();
  await settle(ui);
  await ui.longPress('README.md');
  shown(ui, 'Copy path');
  assert.equal(ui.find('Open in terminal'), undefined);
});

for (const online of [true, false]) {
  test(`P08 ordinary pending child permission ${online ? 'answers the child' : 'is disabled offline'}`, async t => {
    const child = { id: 'child', parentId: sessionId, origin: 'user', title: 'Child work', agentId: 'codex',
      projectPath: project, status: 'awaiting_permission', permissionCount: 1, updatedAt: 2 };
    const f = workspace(t, { signal: online ? 'connected' : 'offline', replies: {
      'sessions.list': [child],
      'sessions.snapshot': { session: child, seq: 0, entries: [{ id: 'entry-permission', kind: 'tool',
        toolCallId: 'tool-1', toolName: 'shell', status: 'running', permission: { requestId: 'request-permission',
          options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }] } }] },
      'permissions.respond': null,
    } });
    await f.client.call(f.client.wire.listSessions());
    const ui = await panel(f, 'Sub-sessions');
    shown(ui, 'Child work', 'Needs you');
    enabled(ui, 'Allow once', online);
    await ui.click('Allow once');
    await settle(ui);
    if (online) requested(f, 'permissions.respond', { sessionId: 'child', requestId: 'request-permission', optionId: 'allow_once' });
    else assert.equal(f.requests('permissions.respond').length, 0);
  });
}

test('P10 unsupported side-chat route selects an alternative agent before asking', async t => {
  const f = workspace(t, { session: { sideChat: { route: 'none', entries: [] } }, replies: {
    'sessions.sideAgents': { agents: [{ agentId: 'claude', name: 'Claude' }] }, 'sessions.sideAsk': null,
  } });
  const ui = await panel(f, 'Side chat');
  shown(ui, 'Answer with', 'Ask with Claude');
  await ui.click('Ask with Claude');
  await change(ui, 'Ask a question…', 'Explain the failure');
  await ui.click('Ask');
  await settle(ui);
  requested(f, 'sessions.sideAsk', { sessionId, agentId: 'claude', question: 'Explain the failure' });
});

for (const elapsed of [4999, 5001]) {
  test(`P10 clear side chat ${elapsed}ms later ${elapsed < 5000 ? 'can undo' : 'expires Undo'}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
    const f = workspace(t, { session: { sideChat: { route: 'codex', entries: [{
      id: 'side-1', agentId: 'codex', route: 'codex', question: 'Why?', answer: 'Because.', status: 'answered', askedAt: 1, steps: [],
    }] } }, replies: { 'sessions.sideClear': null } });
    const ui = await panel(f, 'Side chat');
    await ui.click('Clear');
    requested(f, 'sessions.sideClear', { sessionId });
    t.mock.timers.tick(elapsed);
    ui.refresh();
    if (elapsed < 5000) {
      await ui.click('Undo');
      requested(f, 'sessions.sideClear', { sessionId, undo: true });
    } else assert.equal(ui.find('Undo'), undefined);
  });
}

for (const kind of ['system', 'instructions']) {
  for (const toolKind of ['builtin', 'mcp']) {
    test(`P14 ${kind} exposes its ${toolKind} tool definitions`, async t => {
      const f = workspace(t, { replies: { 'sessions.modelRequests': { source: 'codex', turns: [], before: null },
        'sessions.modelRequestsOverview': { source: 'codex', requests: 1, system: { kind,
          blocks: [{ preview: 'Only change the selected files.', chars: 31 }],
          groups: [{ kind: toolKind, name: toolKind === 'builtin' ? 'Built-in' : 'github', tools: ['read_file', 'list_files'] }],
          toolCount: 2, changes: [],
        } },
      } });
      const ui = await panel(f, 'Requests');
      await ui.click(kind === 'instructions' ? 'Instructions' : 'System prompt and tools');
      shown(ui, 'Only change the selected files.', 'read_file', 'list_files');
    });
  }
}

test('P14 failed model request retains both partial output and failure reason', async t => {
  const f = workspace(t, { replies: {
    'sessions.modelRequests': { source: 'codex', turns: [{ id: 'turn-1', prompt: 'Find bug', requests: [
      modelRequest('r1', { status: 'failed', error: 'Model disconnected', received: [
        { kind: 'text', label: 'Partial response', preview: 'The likely cause is' },
      ] }),
    ] }], before: null }, 'sessions.modelRequestsOverview': null,
  } });
  const ui = await panel(f, 'Requests');
  await ui.click('gpt-5');
  shown(ui, 'Model disconnected', 'The likely cause is');
});

for (const status of ['answering', 'answered', 'failed']) {
  test(`P10 side chat ${status} exposes the corresponding controls`, async t => {
    const f = workspace(t, { session: { sideChat: { route: 'codex', entries: [{
      id: 'side-1', question: 'Why?', answer: 'Because the request expired.', agentId: 'codex', route: 'codex',
      status, steps: [], askedAt: 1, error: status === 'failed' ? 'Agent unavailable' : undefined,
    }] } }, replies: { 'sessions.sideStop': null } });
    const ui = await panel(f, 'Side chat');
    if (status === 'answering') {
      shown(ui, 'Answering…');
      enabled(ui, 'Ask', false);
      await ui.click('Stop');
      requested(f, 'sessions.sideStop', { sessionId });
    } else if (status === 'answered') {
      shown(ui, 'Copy', 'Quote in composer');
      await ui.click('Quote in composer');
      assert.ok(f.store.activeDraft.text.includes('Because the request expired.'));
      enabled(ui, 'Ask');
    } else shown(ui, 'Agent unavailable');
  });
}

for (const status of ['empty', 'running', 'completed']) {
  test(`P11 board ${status} groups actual background commands`, async t => {
    const background = status === 'empty' ? [] : [{ id: 'task-1', kind: 'shell', title: 'Build app',
      command: 'npm run build', status: status === 'running' ? 'running' : 'completed', startedAt: 1, endedAt: 4 }];
    const f = workspace(t, { session: { background }, replies: { 'artifacts.list': [] } });
    const ui = await panel(f, 'Board');
    shown(ui, status === 'empty' ? 'Nothing on the board' : status === 'running' ? 'Now' : 'Earlier');
    if (status !== 'empty') shown(ui, 'npm run build');
  });
}

for (const mode of ['empty', 'truncated', 'read-error', 'stop-error']) {
  test(`P12 background command ${mode} preserves command identity and independent output state`, async t => {
    const f = workspace(t, { session: { background: [{ id: 'task-1', kind: 'shell', title: 'Build',
      command: 'npm run build', status: 'running', startedAt: 1 }] }, replies: {
      'artifacts.list': [],
      'sessions.taskOutput': mode === 'read-error' ? failure('unavailable', 'Log unavailable') :
        { output: mode === 'empty' ? '' : 'last output', truncated: mode === 'truncated' },
      'sessions.stopTask': mode === 'stop-error' ? failure('forbidden', 'Cannot stop task') : null,
    } });
    const ui = await panel(f, 'Board');
    await ui.click('npm run build');
    await settle(ui);
    requested(f, 'sessions.taskOutput', { sessionId, taskId: 'task-1' });
    shown(ui, 'npm run build');
    if (mode === 'empty') shown(ui, 'No output yet.');
    if (mode === 'truncated') shown(ui, 'last output', 'Showing the last 8 KiB.');
    if (mode === 'read-error') shown(ui, "Couldn't read the output: Log unavailable");
    if (mode === 'stop-error') {
      await ui.click('Stop npm run build');
      await settle(ui);
      requested(f, 'sessions.stopTask', { sessionId, taskId: 'task-1' });
      shown(ui, 'Cannot stop task');
    }
  });
}

const modelRequest = (id, extra = {}) => ({ id, turnId: 'turn-1', model: 'gpt-5', params: [],
  tokens: { input: 100, cacheRead: 900, output: 20 }, actions: [], sent: [], received: [],
  status: 'done', records: 1, raw: id, ...extra });
const requestPage = requests => ({ source: 'codex', turns: [{ id: 'turn-1', index: 1, prompt: 'Find bug', requests }], before: null });

for (const [status, group] of [['awaiting_permission', 'Now'], ['running', 'Now'], ['ready', 'Earlier']]) {
  test(`P11 ${status} subagent appears in ${group} with a working navigation target`, async t => {
    const child = { id: 'child-agent', parentId: sessionId, origin: 'subagent', agentId: 'codex',
      projectPath: project, title: 'Inspect module', status, permissionCount: status === 'awaiting_permission' ? 1 : 0,
      createdAt: 1, updatedAt: 2 };
    const f = workspace(t, { replies: {
      'sessions.list': [child], 'sessions.snapshot': { session: child, entries: [], seq: 0 }, 'artifacts.list': [],
    } });
    await f.client.call(f.client.wire.listSessions());
    const ui = await panel(f, 'Board');
    shown(ui, group, 'Inspect module');
    await ui.click(status === 'awaiting_permission' ? 'Review' : 'Inspect module');
    assert.deepEqual(f.openedSessions, [`${f.hostId}/child-agent`]);
  });
}

test('P11 board includes only eligible artifacts written by this session', async t => {
  const artifact = (id, extra = {}) => ({ id, title: id, type: 'document', project, sessionId,
    version: 1, updatedAt: 3, ...extra });
  const f = workspace(t, { replies: { 'artifacts.list': [
    artifact('Visible delivery'), artifact('Other session', { sessionId: 'other' }),
    artifact('Scratch work', { scratch: true }), artifact('Deleted delivery', { deletedAt: 4 }),
  ] } });
  const ui = await panel(f, 'Board');
  shown(ui, 'Visible delivery');
  for (const name of ['Other session', 'Scratch work', 'Deleted delivery']) assert.equal(ui.find(name), undefined);
  assert.equal(ui.find('Nothing on the board'), undefined);
});

test('P12 a running command refreshes after two seconds and stops refreshing after leaving', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 });
  const f = workspace(t, { session: { background: [{ id: 'task-1', kind: 'shell', title: 'Build',
    command: 'npm run build', status: 'running', startedAt: 1 }] }, replies: {
    'artifacts.list': [], 'sessions.taskOutput': { output: 'last output', truncated: false },
  } });
  const ui = await panel(f, 'Board');
  await ui.click('npm run build');
  await settle(ui);
  const before = f.requests('sessions.taskOutput').length;
  t.mock.timers.tick(2000);
  await settle(ui);
  assert.equal(f.requests('sessions.taskOutput').length, before + 1);
  await ui.click('Back');
  t.mock.timers.tick(2000);
  await settle(ui);
  assert.equal(f.requests('sessions.taskOutput').length, before + 1);
});

for (const output of ['', 'copiable output']) {
  test(`P12 ${output ? 'nonempty' : 'empty'} command output gates copy`, async t => {
    const f = workspace(t, { session: { background: [{ id: 'task-1', kind: 'shell', title: 'Build',
      command: 'npm run build', status: 'running', startedAt: 1 }] }, replies: {
      'artifacts.list': [], 'sessions.taskOutput': { output, truncated: false },
    } });
    const ui = await panel(f, 'Board');
    await ui.click('npm run build');
    await settle(ui);
    enabled(ui, 'Copy output', output.length > 0);
  });
}

test('P04 truncated content search retains its matching line and explains the host limit', async t => {
  const f = workspace(t, { replies: { ...fileReplies,
    'files.search': { matches: [{ path: 'src/one.ts', line: 42, text: 'const token = 1;' }], truncated: true },
  } });
  const ui = await panel(f, 'Files');
  await change(ui, 'Filter, or ? to search in files', '?token');
  shown(ui, 'Line 42', 'The first 1 matches in 1 files · Desktop stopped there');
});

for (const mode of ['null', 'unknown_method', 'error', 'empty', 'records', 'overview-error']) {
  test(`P13 Requests ${mode} uses an independent list and overview result`, async t => {
    const page = mode === 'null' ? null : mode === 'unknown_method' ? failure('unknown_method') :
      mode === 'error' ? failure('internal', 'Record unreadable') :
      mode === 'empty' ? { source: 'codex', turns: [], before: null } : requestPage([modelRequest('r1')]);
    const f = workspace(t, { replies: { 'sessions.modelRequests': page,
      'sessions.modelRequestsOverview': mode === 'overview-error' ? failure('internal', 'Overview unavailable') : null,
    } });
    const ui = await panel(f, 'Requests');
    requested(f, 'sessions.modelRequests', { sessionId });
    if (['null', 'unknown_method'].includes(mode)) shown(ui, 'Not available for this agent yet');
    else if (mode === 'error') {
      shown(ui, "Couldn't read the requests", 'Record unreadable', 'Retry');
      f.replies.set('sessions.modelRequests', requestPage([modelRequest('r1')]));
      await ui.click('Retry');
      await settle(ui);
      assert.equal(f.requests('sessions.modelRequests').length, 2);
      shown(ui, 'gpt-5');
      assert.equal(ui.find('Record unreadable'), undefined);
    }
    else if (mode === 'empty') shown(ui, 'No requests yet');
    else shown(ui, 'gpt-5', 'Find bug');
  });
}

for (const failed of [false, true]) {
  test(`P14 older request page ${failed ? 'failure preserves loaded requests' : 'joins a continued turn in order'}`, async t => {
    const latest = { ...requestPage([modelRequest('r2', { model: 'newer-model' })]), before: 'cursor-1' };
    const f = workspace(t, { replies: {
      'sessions.modelRequests': params => params.before ? failed ? failure('internal', 'Older page unavailable') :
        requestPage([modelRequest('r1', { model: 'older-model' })]) : latest,
      'sessions.modelRequestsOverview': null,
    } });
    const ui = await panel(f, 'Requests');
    await ui.click('Earlier turns load as you scroll up');
    await settle(ui);
    requested(f, 'sessions.modelRequests', { sessionId, before: 'cursor-1' });
    shown(ui, 'Find bug');
    assert.equal(ui.texts().filter(text => text === 'Find bug').length, 1);
    assert.deepEqual(ui.texts().filter(text => ['older-model', 'newer-model'].includes(text)),
      failed ? ['newer-model'] : ['older-model', 'newer-model']);
  });
}

test('P02 artifacts filter by the original project across worktree sessions', async t => {
  const f = workspace(t, { replies: { 'artifacts.list': [
    { id: 'original', title: 'Project delivery', type: 'document', project, sessionId, version: 1, updatedAt: 1 },
    { id: 'other', title: 'Worktree path delivery', type: 'document', project: folder, sessionId, version: 1, updatedAt: 1 },
  ] } });
  const ui = await panel(f, 'Artifacts');
  shown(ui, 'Project delivery');
  assert.equal(ui.find('Worktree path delivery'), undefined);
});

test('P08 a child request requiring its own page opens the host-qualified child session', async t => {
  const child = { id: 'child', parentId: sessionId, origin: 'user', title: 'Child work', agentId: 'codex',
    status: 'awaiting_permission', projectPath: project, updatedAt: 2 };
  const f = workspace(t, { replies: { 'sessions.list': [child],
    'sessions.snapshot': failure('unavailable', 'Child request unavailable') } });
  await f.client.call(f.client.wire.listSessions());
  const ui = await panel(f, 'Sub-sessions');
  await ui.click('Open session');
  assert.deepEqual(f.openedSessions, [`${f.hostId}/child`]);
  assert.equal(f.requests('permissions.respond').length, 0);
});

test('P10 answered side chat accepts a follow-up without sending to the main conversation', async t => {
  const f = workspace(t, { session: { sideChat: { route: 'codex', entries: [{ id: 'side-1', question: 'Why?',
    answer: 'Because.', status: 'answered', agentId: 'codex', route: 'codex', askedAt: 1, steps: [] }] } },
    replies: { 'sessions.sideAsk': null } });
  const ui = await panel(f, 'Side chat');
  await change(ui, 'Ask a follow-up…', 'How can I fix it?');
  await ui.click('Ask');
  await settle(ui);
  requested(f, 'sessions.sideAsk', { sessionId, question: 'How can I fix it?' });
  assert.equal(f.requests('sessions.prompt').length, 0);
  shown(ui, 'Because.');
});

for (const online of [false, true]) {
  test(`P12 background stop ${online ? 'targets the active task' : 'is disabled offline'}`, async t => {
    const f = workspace(t, { session: { background: [{ id: 'task-1', kind: 'shell', title: 'Build',
      command: 'npm run build', status: 'running', startedAt: 1 }] }, replies: {
      'artifacts.list': [], 'sessions.taskOutput': { output: 'building', truncated: false }, 'sessions.stopTask': null,
    } });
    const ui = await panel(f, 'Board');
    await ui.click('npm run build');
    await settle(ui);
    if (!online) {
      f.store.hosts[0] = { ...f.store.hosts[0], signal: 'offline', connection: 'offline' };
      f.store.syncSelection();
      await settle(ui);
    }
    enabled(ui, 'Stop npm run build', online);
    await ui.click('Stop npm run build');
    await settle(ui);
    if (online) requested(f, 'sessions.stopTask', { sessionId, taskId: 'task-1' });
    else assert.equal(f.requests('sessions.stopTask').length, 0);
  });
}

test('P13 request totals, cache percentage, duration and available cost come from the host values', async t => {
  const f = workspace(t, { replies: {
    'sessions.modelRequests': requestPage([modelRequest('r1', { tokens: { input: 100, cacheRead: 900, output: 20 },
      sentAt: 1000, endedAt: 3000 })]),
    'sessions.modelRequestsOverview': { source: 'codex', requests: 1,
      tokens: { input: 100, cacheRead: 900, output: 20 }, costUsd: 0.12 },
  } });
  const ui = await panel(f, 'Requests');
  shown(ui, 'Input', 'Cached', 'Output', 'Cost', '$0.12', '90%', '2.0s');
  await ui.click('gpt-5');
  shown(ui, 'Cache read', 'New input', '900', '100', '20');
});

for (const kind of ['prompt', 'tool-result', 'attachment', 'thinking', 'text', 'tool-call', 'future-part']) {
  test(`P14 request detail renders ${kind} without losing its content`, async t => {
    const f = workspace(t, { replies: {
      'sessions.modelRequests': requestPage([modelRequest('r1', {
        sent: [{ kind, label: 'Input evidence', preview: 'retained input', bytes: 14 }],
        received: [{ kind: 'text', label: 'Output evidence', preview: 'retained output' }],
      })]), 'sessions.modelRequestsOverview': null,
    } });
    const ui = await panel(f, 'Requests');
    await ui.click('gpt-5');
    shown(ui, 'Input evidence', 'retained input', 'Output evidence', 'retained output');
  });
}

for (const action of ['Show in full', 'Copy JSON']) {
  for (const fail of [false, true]) {
    test(`P15 ${action} ${fail ? 'failure keeps the error visible' : 'reads full raw records'}`, async t => {
      const f = workspace(t, { replies: {
        'sessions.modelRequests': requestPage([modelRequest('r1')]), 'sessions.modelRequestsOverview': null,
        'sessions.modelRequestRaw': params => params.full && fail ? failure('unavailable', 'Raw unavailable') :
          { records: [{ prompt: params.full ? 'entire prompt' : 'folded…' }], folded: !params.full },
      } });
      const ui = await panel(f, 'Requests');
      await ui.click('gpt-5');
      await ui.click('Raw');
      await settle(ui);
      await ui.click(action);
      await settle(ui);
      requested(f, 'sessions.modelRequestRaw', { sessionId, raw: 'r1', full: true });
      if (fail) {
        shown(ui, 'Raw unavailable');
        assert.equal(ui.find('Copied'), undefined);
      } else shown(ui, action === 'Copy JSON' ? 'Copied' : 'entire prompt');
    });
  }
}
