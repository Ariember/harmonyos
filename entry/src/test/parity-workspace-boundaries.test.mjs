import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeBoundary, longPressPanel } from './parity/workspace-native.mjs';
import { workspace, panel, shown, settle, requested, failure, project, folder, sessionId, gitStatus } from './parity/workspace-fixture.mjs';

const replies = { 'files.list': { paths: ['README.md', 'other.txt'], truncated: false },
  'git.status': gitStatus(), 'git.changes': [], 'artifacts.list': [], 'terminals.list': [],
  'devices.environment': { platform: 'darwin', ios: true, iosStream: true, android: true, problems: [] },
  'devices.list': [], 'sessions.modelRequests': { source: 'codex', turns: [], before: null },
  'sessions.modelRequestsOverview': null };

for (const [legacy, label, method] of [
  ['terminal', 'Terminals and devices', 'terminals.list'],
  ['devices', 'Terminals and devices', 'devices.list'], ['background', 'Board', 'artifacts.list'],
  ['files', 'Files', 'files.list'], ['changes', 'Changes', 'git.status'],
  ['artifacts', 'Artifacts', 'artifacts.list'], ['subSessions', 'Sub-sessions', 'sessions.list'],
  ['requests', 'Requests', 'sessions.modelRequests'],
]) {
  for (const hostId of ['h1', 'h2']) {
    test(`P01 persisted ${legacy} on ${hostId} opens ${label} after a half-second press`, async t => {
      const native = nativeBoundary({ saved: new Map([['panel.last.h1', 'invalid'], ['panel.last.h2', 'invalid'],
        [`panel.last.${hostId}`, legacy]]) });
      const f = workspace(t, { native, hostId, replies: { ...replies, 'sessions.list': [] } });
      const ui = f.show();
      await longPressPanel(ui);
      await settle(ui);
      shown(ui, label);
      assert.ok(f.requests(method).length > 0, 'Long press must open and load the remembered page');
      assert.equal(native.saved.get(`panel.last.${hostId}`), legacy === 'background' ? 'board' :
        ['terminal', 'devices'].includes(legacy) ? 'surfaces' : legacy);
      assert.equal(native.saved.get(`panel.last.${hostId === 'h1' ? 'h2' : 'h1'}`), 'invalid');
    });
  }
}

for (const stored of [undefined, 'invalid', 'subSessions']) {
  test(`P01 absent or unavailable remembered panel ${stored} leaves the conversation selected`, async t => {
    const native = nativeBoundary({ saved: new Map(stored ? [['panel.last.h1', stored]] : []) });
    const f = workspace(t, { native, session: { origin: 'subagent' }, replies });
    const ui = f.show();
    const before = f.calls.length;
    await longPressPanel(ui);
    await settle(ui);
    assert.equal(f.store.activeSessionId, f.id);
    assert.equal(f.calls.length, before);
    assert.equal(ui.find('New sub-session'), undefined);
  });
}

test('P01 opening a panel persists the choice for a fresh screen on the same host', async t => {
  const saved = new Map([['panel.last.h2', 'board']]);
  const first = workspace(t, { native: nativeBoundary({ saved }), replies });
  await panel(first, 'Files');
  assert.equal(saved.get('panel.last.h1'), 'files');
  const second = workspace(t, { native: nativeBoundary({ saved }), replies });
  const ui = second.show();
  await longPressPanel(ui);
  await settle(ui);
  requested(second, 'files.list', { projectPath: folder });
  assert.equal(saved.get('panel.last.h2'), 'board');
});

function unreadDot(ui) {
  let button = ui.find('Side panel');
  assert.ok(button, 'The panel button must remain available');
  while (!button.attrs.onClick && button.parent?.attrs) button = button.parent;
  const children = node => [node, ...node.children.flatMap(children)];
  return children(button).some(node => node.type === 'Circle' && node.attrs.width === 7 && node.attrs.height === 7);
}

for (const firstOpened of ['Changes', 'Artifacts']) {
  test(`P03 reading ${firstOpened} resets only its unread baseline, including later events`, async t => {
    const artifact = id => ({ id, title: id, type: 'document', project, sessionId, version: 1, updatedAt: 1 });
    let artifacts = [artifact('one')];
    const f = workspace(t, { replies: { ...replies, 'artifacts.list': () => artifacts } });
    const ui = f.show();
    await ui.click('Side panel');
    await settle(ui);
    assert.equal(unreadDot(ui), false, 'The first read establishes the baseline');
    artifacts = [...artifacts, artifact('two')];
    f.client.receive({ type: 'event', event: { type: 'artifacts.changed' } });
    f.client.receive({ type: 'event', event: { type: 'git.changed', status: gitStatus({
      changes: { ...gitStatus().changes, unstaged: 2, insertions: 8, deletions: 3 } }) } });
    await settle(ui);
    assert.equal(ui.find('Changes').attrs.accessibilityValue, '+8 −3');
    assert.equal(ui.find('Artifacts').attrs.accessibilityValue, '2');
    assert.equal(unreadDot(ui), true);
    await ui.click(firstOpened);
    await ui.click('Back');
    await settle(ui);
    assert.equal(unreadDot(ui), true, 'Opening one page leaves the other update unread');
    await ui.click('Side panel');
    await ui.click(firstOpened === 'Changes' ? 'Artifacts' : 'Changes');
    await ui.click('Back');
    await settle(ui);
    assert.equal(unreadDot(ui), false);
    artifacts = [...artifacts, artifact('three')];
    f.client.receive({ type: 'event', event: { type: 'artifacts.changed' } });
    await settle(ui);
    assert.equal(unreadDot(ui), true, 'New events after both reads must mark the button again');
  });
}

for (const [action, expected] of [['Copy path', `${folder}/README.md`], ['Copy relative path', 'README.md']]) {
  test(`P05 ${action} writes the selected file into the system clipboard`, async t => {
    const native = nativeBoundary();
    const f = workspace(t, { native, replies });
    const ui = await panel(f, 'Files');
    await ui.longPress('README.md');
    await ui.click(action);
    await settle(ui);
    assert.deepEqual(native.clipboard, [expected]);
    assert.equal(f.requests('files.read').length, 0);
  });
}

for (const fail of [false, true]) {
  test(`P05 share selected file ${fail ? 'read failure opens no share sheet' : 'exports exact UTF-8 content'}`, async t => {
    const native = nativeBoundary();
    const text = '# Read me\n你好\n';
    const f = workspace(t, { native, replies: { ...replies,
      'files.read': fail ? failure('unavailable', 'Share read failed') :
        { kind: 'text', path: 'README.md', text, size: Buffer.byteLength(text), editable: true, version: 'v1' } } });
    const ui = await panel(f, 'Files');
    await ui.longPress('README.md');
    await ui.click('Share…');
    await settle(ui);
    requested(f, 'files.read', { projectPath: folder, path: 'README.md' });
    if (fail) {
      assert.deepEqual(native.shares, []);
      shown(ui, 'Share read failed');
    } else {
      assert.equal(native.shares.length, 1);
      const [record] = native.shares[0].records;
      assert.equal(native.shares[0].records.length, 1);
      assert.ok(record.uri.endsWith('/README.md'));
      const bytes = native.files.get(record.uri.replace('file://', ''));
      assert.deepEqual(bytes, Buffer.from(text));
    }
  });
}

for (const allowed of [false, true]) {
  test(`P05 terminal permission ${allowed} controls the selected file action`, async t => {
    const f = workspace(t, { replies });
    f.store.hosts[0] = { ...f.store.hosts[0], terminal: allowed };
    f.store.syncSelection();
    const ui = await panel(f, 'Files');
    await ui.longPress('README.md');
    assert.equal(Boolean(ui.find('Open in terminal')), allowed);
    assert.equal(f.requests('terminals.create').length, 0);
  });
}

for (const id of ['P10', 'P12', 'P15']) {
  for (const fail of id === 'P15' ? [false, true] : [false]) {
    test(`${id} clipboard contains the complete selected ${id === 'P15' ? 'raw request' : 'output'}${fail ? ' only after a successful full read' : ''}`, async t => {
      const native = nativeBoundary();
      const text = 'Complete output\n'.repeat(1000);
      const f = workspace(t, { native, session: {
        sideChat: { route: 'codex', entries: [{ id: 'side', question: 'Why?', answer: text,
          agentId: 'codex', route: 'codex', status: 'answered', askedAt: 1, steps: [] }] },
        background: [{ id: 'task-1', kind: 'shell', title: 'Build', command: 'npm run build', status: 'running', startedAt: 1 }],
      }, replies: { ...replies, 'sessions.taskOutput': { output: text, truncated: false },
        'sessions.modelRequests': { source: 'codex', turns: [{ id: 'turn-1', requests: [{ id: 'r1',
          turnId: 'turn-1', model: 'gpt-5', params: [], tokens: {}, actions: [], sent: [], received: [],
          status: 'done', records: 1, raw: 'r1' }] }], before: null },
        'sessions.modelRequestRaw': params => params.full && fail ? failure('unavailable', 'Raw unavailable') :
          { records: [{ prompt: params.full ? text : 'folded…' }], folded: !params.full },
      } });
      const ui = await panel(f, id === 'P10' ? 'Side chat' : id === 'P12' ? 'Board' : 'Requests');
      if (id === 'P12') await ui.click('npm run build');
      if (id === 'P15') {
        await ui.click('gpt-5');
        await ui.click('Raw');
      }
      await settle(ui);
      await ui.click(id === 'P10' ? 'Copy' : id === 'P12' ? 'Copy output' : 'Copy JSON');
      await settle(ui);
      if (fail) {
        assert.deepEqual(native.clipboard, []);
        assert.equal(ui.find('Copied'), undefined);
      } else {
        assert.equal(native.clipboard.length, 1);
        assert.equal(id === 'P15' ? JSON.parse(native.clipboard[0])[0].prompt : native.clipboard[0], text);
      }
    });
  }
}
