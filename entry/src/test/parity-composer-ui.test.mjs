import test from 'node:test';
import assert from 'node:assert/strict';
import { composer, page, context, render, editor, input, enabled, tick } from './parity/composer-ui-fixture.mjs';
import { setup, storageFixture, readyTile, permission, record } from './parity/composer-fixture.mjs';

const config = [{ id: 'mode', category: 'mode', type: 'select', value: 'ask',
  choices: [{ value: 'ask', name: 'Ask' }, { value: 'full', name: 'Full access' }] },
{ id: 'model', category: 'model', type: 'select', value: 'A',
  choices: [{ value: 'A', name: 'Model A' }, { value: 'B', name: 'Model B' }] }];

for (const condition of ['subagent', 'archived', 'gone', 'auth_required', 'offline', 'heldOutside']) {
  test(`C-C01 ${condition} replaces the ordinary composer`, t => {
    const session = condition === 'subagent' ? { origin: 'subagent' }
      : condition === 'archived' ? { archivedAt: 1800000000000 }
      : condition === 'gone' ? { worktree: { state: 'gone', branch: 'gone' } }
      : condition === 'heldOutside' ? { heldOutside: true } : {};
    const f = setup(t, { session, status: condition === 'auth_required' ? 'auth_required' : 'ready',
      signal: condition === 'offline' ? 'offline' : 'connected' });
    f.store.onboardingFinished = true;
    const shell = render('Index', { store: f.store, shellReady: true, splashActive: false,
      overlayRoute: 'session', systemLanguage: 'en' }, { shallow: true });
    const detail = shell.nodes().find(node => node.type === 'SessionDetailPage');
    assert.ok(detail, 'The normal session route opens its detail page');
    const ui = render('SessionDetailPage', detail.args[0], { shallow: true });
    assert.equal(ui.nodes().some(node => node.type === 'ComposerBar'), false,
      `${condition} must display its state-specific bottom bar`);
    assert.equal(f.calls.length, 0);
  });
}

test('C-C02 permission dock alternates with text reply and resets on a new request', async t => {
  const f = page(t, { status: 'awaiting_permission', entries: [permission()] });
  await f.ui.click('Reply instead');
  assert.ok(editor(f.ui));
  await f.ui.click('Answer');
  assert.equal(f.ui.nodes().some(node => node.type === 'TextArea'), false);
  await f.ui.click('Reply instead');
  const update = f.wire.receive({ type: 'event', event: { type: 'session.patches', batch: {
    sessionId: 's1', seq: 1, patches: [{ op: 'entry.add', entry: {
      ...permission(), id: 'new-request', permission: { ...permission().permission, requestId: 'p2' },
    } }],
  } } });
  f.store.installThread(f.id, update.thread);
  f.ui.refresh();
  assert.equal(f.ui.nodes().some(node => node.type === 'TextArea'), false);
  assert.equal(f.calls.length, 0);
});

test('C-C03 Starting placeholder still permits a live prompt', async t => {
  const f = composer(t, { status: 'starting' });
  assert.ok(editor(f.ui).args[0].placeholder.includes('Starting'));
  await f.ui.click('Send');
  await tick();
  assert.deepEqual(f.methods(), ['sessions.prompt']);
});

for (const signal of ['connecting', 'reconnecting']) {
  test(`C-C04 ${signal} keeps editing and holds send while locking add/model/mode`, async t => {
    const toggles = [];
    const f = composer(t, { signal, session: { config }, props: { onCardToggle: kind => toggles.push(kind) } });
    input(f.ui, 'hello');
    assert.equal(f.store.activeDraft.text, 'hello');
    await f.ui.click('Send');
    await tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.storage.readDraft(f.id).held[0].text, 'hello');
    for (const label of ['Add', 'Model', 'Permission mode']) await f.ui.click(label);
    assert.deepEqual(toggles, []);
  });
}

for (const kind of ['blank', 'text', 'attachment', 'text+upload']) for (const fails of [false, true]) {
  test(`C-C05 new session ${kind}, creation fails=${fails}`, async t => {
    const f = setup(t);
    const text = kind === 'blank' ? ' \n ' : kind === 'attachment' ? '' : ' hello ';
    f.store.setDraft('new-session', text);
    if (kind === 'attachment') f.setTiles([readyTile()], 'new-session');
    if (kind === 'text+upload') f.setTiles([{ key: 'upload', name: 'pending' }], 'new-session');
    f.respond = () => ({ id: 'created', agentId: 'codex', status: 'ready', updatedAt: 1 });
    if (fails) f.fail = () => Error('creation refused');
    const created = [];
    const ui = render('NewSessionPage', { store: f.store, hosts: f.store.hosts,
      hostId: 'h1', agentId: 'codex', prompt: text, visible: true, onCreated: id => created.push(id) });
    await ui.click('Start session');
    await tick();
    const valid = ['text', 'attachment'].includes(kind);
    assert.equal(f.calls.length, valid ? 1 : 0);
    if (valid) {
      assert.equal(f.calls[0].method, 'sessions.create');
      assert.deepEqual(created, fails ? [] : ['h1/created']);
      assert.equal(f.store.newSessionText(), fails ? text : '');
      assert.equal(f.store.newTiles.length, kind === 'attachment' && fails ? 1 : 0);
      assert.equal(ui.instance.failed, fails);
    }
  });
}

test('C-C06 worktree hold prevents creation after an invalid branch is chosen', async t => {
  const f = setup(t);
  f.respond = request => request.method === 'git.status'
    ? { repo: '/p', head: { branch: 'main', oid: '1234567890abcdef' }, files: [] }
    : { branchTemplate: 'kettu/{slug}' };
  const ui = render('NewSessionPage', { store: f.store, hosts: f.store.hosts,
    hostId: 'h1', agentId: 'codex', prompt: 'hello', projects: [{ path: '/p', name: 'Project' }], projectPath: '/p' });
  await ui.click('Local');
  await ui.click('New worktree');
  await ui.click('Branch');
  const field = ui.nodes().find(node => node.type === 'TextInput' && node.args[0].placeholder === 'named for you');
  assert.ok(field);
  field.attrs.onChange('invalid..branch');
  ui.refresh();
  assert.equal(enabled(ui.find('Done')), false);
  assert.equal(enabled(ui.find('Start session')), false);
  assert.equal(f.calls.some(call => call.method === 'sessions.create'), false);
});

test('C-C06 a vanished parent blocks new sub-session creation', async t => {
  const f = page(t);
  await f.ui.click('More');
  await f.ui.click('New sub-session');
  f.store.sessions = [];
  f.ui.refresh();
  assert.equal(enabled(f.ui.find('Start session')), false);
  await f.ui.click('Start session');
  assert.equal(f.calls.some(call => call.method === 'sessions.create'), false);
});

for (const count of [19, 20]) for (const connected of [false, true]) for (const capable of [false, true]) {
  test(`C-A01 attachment gate count=${count} connected=${connected} bytes=${capable}`, t => {
    const f = setup(t, { signal: connected ? 'connected' : 'offline' });
    f.store.connections.get(f.hostId).carriesBytes = capable;
    f.setTiles(Array.from({ length: count }, (_, index) => ({ ...readyTile(), key: String(index) })));
    const ui = render('SessionDetailPage', { store: f.store, sessionId: f.id }, { shallow: true });
    const menu = ui.nodes().find(node => node.type === 'ComposerMenuLayer');
    assert.ok(menu);
    assert.equal(menu.args[0].canAttach, count < 20 && connected && capable);
  });
}

for (const length of [10000, 10001]) for (const gate of ['ready', 'no-capability', 'full', 'reconnecting']) {
  test(`C-A04 UTF-16 paste length=${length}, ${gate}`, async t => {
    const f = composer(t, { text: '', signal: gate === 'reconnecting' ? gate : 'connected' });
    if (gate === 'no-capability') f.store.connections.get(f.hostId).carriesBytes = false;
    if (gate === 'full') f.setTiles(Array.from({ length: 20 }, (_, index) => ({ ...readyTile(), key: String(index) })));
    f.ui.instance.canAttach = f.store.canUpload(f.hostId) && f.store.activeTiles.length < 20;
    f.respond = () => record;
    const text = '😀'.repeat(5000) + (length === 10001 ? 'x' : '');
    let prevented = false;
    editor(f.ui).attrs.onPaste(text, { preventDefault: () => { prevented = true; } });
    if (!prevented) input(f.ui, text);
    await tick();
    const attached = length === 10001 && (gate === 'ready' || gate === 'reconnecting');
    assert.equal(prevented, attached);
    assert.equal(f.store.activeDraft.text, attached ? '' : text);
    if (gate !== 'reconnecting') assert.deepEqual(f.methods(), attached ? ['attachments.add'] : []);
    if (attached) assert.equal(f.store.activeTiles[0].pasted, text);
  });
}

test('C-A07 pasted text restores at the caret and is unavailable after restart', async t => {
  const f = composer(t, { text: 'AB', tiles: [{ ...readyTile(), pasted: '原文' }] });
  editor(f.ui).attrs.onTextSelectionChange(1, 1);
  f.ui.instance.editor.caretPosition = value => { f.caret = value; };
  await f.ui.click('notes.txt');
  await f.ui.click('Paste as text');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.store.activeDraft.text, 'A原文B');
  assert.equal(f.store.activeTiles.length, 0);
  assert.equal(f.caret, 3);
  f.setTiles([{ ...readyTile(), pasted: '原文' }]);
  await f.store.persistDraft(f.id);
  const restarted = setup(t, { storage: storageFixture(new Map(f.storage.saved)) });
  restarted.store.connections.clear();
  restarted.store.restoreAttachments(restarted.id, restarted.hostId);
  const ui = render('ComposerBar', { session: restarted.store.activeSummary, thread: restarted.store.activeThread,
    draft: restarted.store.activeDraft, items: restarted.store.activeTiles });
  assert.equal(ui.find('Paste as text'), undefined);
  assert.equal(restarted.store.activeTiles[0].pasted, undefined);
});

for (const usage of [false, true]) for (const pending of [false, true]) {
  for (const running of [false, true]) for (const connected of [false, true]) {
    test(`C-X01 context read usage=${usage} pending=${pending} running=${running} live=${connected}`, async t => {
      const f = context(t, { status: running ? 'running' : 'ready', signal: connected ? 'connected' : 'offline',
        session: usage ? { usage: { used: 20, size: 100, pending } } : {} });
      f.respond = () => ({ used: 20, size: 100, categories: [], lists: [], observedAt: 1 });
      await f.ui.instance.loadBreakdown();
      assert.deepEqual(f.methods(), usage && !pending && !running ? ['sessions.context'] : []);
      if (f.calls.length) assert.deepEqual(f.calls[0].params, { sessionId: 's1' });
    });
  }
}

for (const outcome of ['success', 'unknown_method', 'failure']) {
  test(`C-X02 context response ${outcome}`, async t => {
    const f = context(t, { session: { usage: { used: 20, size: 100 } } });
    f.respond = () => ({ used: 20, size: 100, categories: [{ name: 'messages', tokens: 20, share: 0.2 }],
      lists: [], observedAt: 1 });
    if (outcome !== 'success') f.fail = () => Error(outcome === 'failure' ? 'Context rejected' : outcome);
    await f.ui.instance.loadBreakdown();
    f.ui.refresh();
    if (outcome === 'success') {
      assert.equal(f.ui.instance.breakdown.categories[0].tokens, 20);
      assert.ok(f.ui.texts().some(text => text.includes('20')));
    } else {
      assert.equal(f.ui.instance.breakdown, null);
      assert.ok(f.ui.texts().some(text => text.includes(outcome === 'failure' ? 'Context rejected' : 'unknown_method')));
      assert.equal(f.ui.instance.readingBreakdown, false);
    }
  });
}

for (const pending of [false, true]) {
  test(`C-X03 context percentage pending=${pending}`, t => {
    const f = composer(t, { session: { usage: { used: 125, size: pending ? 0 : 100, pending } } });
    assert.ok(f.ui.find(pending ? '—' : '125%'));
  });
}

for (const compact of [false, true]) for (const running of [false, true]) for (const online of [false, true]) {
  test(`C-X04 compact=${compact}, running=${running}, online=${online}`, async t => {
    const f = context(t, { status: running ? 'running' : 'ready', signal: online ? 'connected' : 'offline',
      session: { usage: { used: 20, size: 100 }, commands: compact ? [{ name: 'compact', description: 'Compact' }] : [] } });
    let compacted = 0;
    f.ui.instance.onCompact = () => { compacted++; };
    assert.equal(Boolean(f.ui.find('Compact now')), compact);
    if (compact) await f.ui.click('Compact now');
    assert.equal(compacted, compact && !running && online ? 1 : 0);
  });
}

for (const state of ['none', 'ready', 'uploading']) {
  test(`C-X05 compact action with ${state} attachment keeps unsent content recoverable`, async t => {
    const f = setup(t);
    f.store.setDraft(f.id, '旧稿');
    if (state !== 'none') f.setTiles(state === 'ready' ? [readyTile()] : [{ key: 'upload', name: 'Pending' }]);
    const ui = render('SessionDetailPage', { store: f.store, sessionId: f.id }, { shallow: true });
    ui.instance.infoOpen = true;
    ui.instance.compactNow();
    await tick();
    assert.equal(ui.instance.infoOpen, false);
    assert.deepEqual(f.methods(), state === 'uploading' ? [] : ['sessions.prompt']);
    if (state !== 'uploading') assert.equal(f.calls[0].params.content[0].text, '/compact');
    if (state === 'ready') assert.equal(f.calls[0].params.content[1].ref.attachment.id, record.id);
    if (state === 'uploading') assert.equal(f.store.activeTiles[0].key, 'upload');
    assert.ok(f.store.activeDraft.text.includes('旧稿'), 'Compaction keeps the unsent draft recoverable');
  });
}

for (const count of [19, 20]) for (const connected of [false, true]) {
  for (const capable of [false, true]) for (const cameraAvailable of [false, true]) {
    test(`C-A01 camera count=${count}, connected=${connected}, bytes=${capable}, available=${cameraAvailable}`, async t => {
      const f = setup(t, { signal: connected ? 'connected' : 'offline' });
      f.store.connections.get(f.hostId).carriesBytes = capable;
      f.setTiles(Array.from({ length: count }, (_, index) => ({ ...readyTile(), key: String(index) })));
      const page = render('SessionDetailPage', { store: f.store, sessionId: f.id }, { shallow: true });
      const props = page.nodes().find(node => node.type === 'ComposerMenuLayer').args[0];
      const picked = [];
      const ui = render('ComposerMenuLayer', { ...props, card: 'commands', cameraAvailable,
        onPickAttachment: source => picked.push(source) });
      assert.equal(enabled(ui.find('Take photo')), count < 20 && connected && capable && cameraAvailable);
      await ui.click('Take photo');
      assert.deepEqual(picked, count < 20 && connected && capable && cameraAvailable ? ['camera'] : []);
    });
  }
}

for (const status of ['ready', 'running']) for (const action of ['Send now', 'Resume']) {
  test(`C-Q06 paused ${status} queue action ${action} follows the visible gate`, async t => {
    const f = composer(t, { status, text: '', session: { queuePaused: true,
      queue: [{ id: 'q1', content: [{ type: 'text', text: 'Queued' }] }] },
    });
    f.ui.instance.onResume = () => f.store.sessionAction(f.id, 'resumeQueue');
    await f.ui.click(action);
    await tick();
    const allowed = action === 'Resume' || status === 'running';
    assert.deepEqual(f.methods(), allowed ? ['sessions.' + (action === 'Resume' ? 'resumeQueue' : 'sendNow')] : []);
  });
}

const extraResponses = {
  'sessions.contextEstimates': { skills: [{ name: 'review', tokens: 200 }] },
  'agents.autoCompact': { unit: 'percent', min: 1, max: 100, all: 80 },
  'sessions.modelRequestsOverview': { source: 'host', requests: 12, costUsd: 1.23 },
};
for (const failedMethod of Object.keys(extraResponses)) {
  test(`C-X06 ${failedMethod} failure leaves other extras available`, async t => {
    const f = context(t);
    f.respond = request => extraResponses[request.method];
    f.fail = request => request.method === failedMethod ? Error('unavailable') : null;
    await f.ui.instance.loadExtras();
    for (const [method, field] of [['sessions.contextEstimates', 'estimates'],
      ['agents.autoCompact', 'autoCompact'], ['sessions.modelRequestsOverview', 'overview']]) {
      assert.equal(f.ui.instance[field] !== null, method !== failedMethod);
    }
    assert.equal(f.calls.length, 3);
  });
}

for (const [off, routed] of [[true, false], [false, false], [false, true]]) {
  for (const action of off ? ['on'] : ['reconnect', 'off']) {
    test(`C-X07 server off=${off}, routed=${routed}, ${action}`, async t => {
      const f = context(t);
      const raw = { serverId: 'srv1', name: 'Server', off, routed, state: { state: 'running' } };
      f.respond = request => request.method === 'sessions.mcpServers' ? [raw] : null;
      await f.ui.instance.loadMcpServers();
      f.calls.length = 0;
      f.ui.refresh();
      if (off) await f.ui.click('Turn on');
      else {
        const menu = f.ui.find('More for Server').attrs.bindMenu;
        const item = menu.find(item => item.value === (action === 'off' ? 'Turn off for this session' : 'Reconnect'));
        assert.equal(item.enabled, routed);
        if (item.enabled) item.action();
      }
      await tick();
      assert.equal(f.calls.filter(call => call.method === 'sessions.mcpServer').length, off || routed ? 1 : 0);
      if (off || routed) assert.deepEqual(f.calls[0].params, { sessionId: 's1', serverId: 'srv1', action });
    });
  }
}

for (const running of [false, true]) for (const connected of [false, true]) for (const applying of [false, true]) {
  test(`C-X08 apply MCP running=${running}, connected=${connected}, applying=${applying}`, async t => {
    const f = context(t, { status: running ? 'running' : 'ready', signal: connected ? 'connected' : 'offline',
      session: { mcpChanged: ['srv1'] } });
    f.ui.instance.mcpApplying = applying;
    f.ui.refresh();
    f.fail = () => Error('MCP refused');
    await f.ui.click(applying ? 'Applying…' : 'Use now');
    await tick();
    const allowed = !running && connected && !applying;
    assert.deepEqual(f.methods(), allowed ? ['sessions.applyMcp'] : []);
    if (allowed) {
      assert.equal(f.ui.instance.mcpApplying, false);
      f.ui.refresh();
      assert.ok(f.ui.texts().some(text => text.includes('MCP refused')));
    }
  });
}

for (const [condition, project, state, flow, action] of [
  ['heldChanges', true, 'running', 'browser', 'Review'],
  ['needs sign-in on computer', false, 'needs-sign-in', 'browser', undefined],
  ['device flow in library', false, 'needs-sign-in', 'device', 'Sign in'],
  ['project device flow', true, 'needs-sign-in', 'device', undefined],
  ['connected library device flow', false, 'running', 'device', undefined],
]) {
  test(`C-X09 ${condition} follows the iOS review and sign-in gates`, async t => {
    const f = context(t);
    f.respond = request => request.method === 'settings.get'
      ? { marketplace: { mcp: [{ id: 'srv1', name: 'Server', spec: { oauthFlow: flow } }], skills: [] } }
      : [{ serverId: 'srv1', name: 'Server', title: 'Server', project, state: { state },
        ...(condition === 'heldChanges' ? { changes: { serverId: 'srv1', guard: 'hold',
          added: ['read_file'], changed: ['write_file'], removed: [], since: 1 } } : {}) }];
    await f.ui.instance.loadMcpServers();
    f.ui.refresh();
    assert.ok(f.ui.find('Server'));
    assert.equal(Boolean(f.ui.find('Review')), action === 'Review');
    assert.equal(Boolean(f.ui.find('Sign in')), action === 'Sign in');
    if (action === 'Review') {
      await f.ui.click('Review');
      assert.ok(f.ui.find('Tool changes in Server'));
    }
    if (action === 'Sign in') {
      await f.ui.click('Sign in');
      assert.ok(f.calls.some(call => call.method === 'settings.get'));
    }
    if (condition === 'needs sign-in on computer') {
      assert.ok(f.ui.texts().some(text => text.includes('Sign in on Desktop')));
    }
  });
}
