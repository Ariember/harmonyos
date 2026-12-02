import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBotList } from '../main/ets/state/BotProtocol.ts';
import { fixture, screen, visible, absent, click, change, settle, rawSession, response, human, kit } from './parity/entries-fixture.mjs';
import { abilityFixture } from './parity/entries-ability.mjs';
import { seedTask } from './parity/entries-records.mjs';

for (const source of ['home', 'split', 'computer', 'overview']) for (const kind of ['session', 'task']) {
  test(`E01 ${source} opens ${kind} on its source computer`, async t => {
    const f = fixture(t, { session: { updatedAt: Date.now() } });
    f.store.closeSession();
    if (kind === 'task') seedTask(f, 'H');
    const root = await screen(t, 'Index', { store: f.store, viewportWidth: source === 'split' ? 1024 : 390,
      overlayRoute: source === 'overview' ? 'overview' : source === 'computer' ? 'hosts' : 'none' }, { shallow: true });
    const component = source === 'overview' ? 'OverviewPage' : source === 'computer' ? 'HostsView' : 'HomeSessionsTab';
    const child = root.nodes().find(node => node.type === component); assert.ok(child, `${component} navigation entry`);
    const ui = await screen(t, component, child.args[0]);
    if (component !== 'HostsView') ui.instance.aboutToAppear?.();
    await settle(); ui.refresh();
    if (source === 'computer') { await click(ui, 'Desktop H'); await click(ui, 'Sessions'); }
    await click(ui, kind === 'task' ? 'Review task' : 'Search repair'); await settle(); root.refresh();
    if (kind === 'task') {
      assert.equal(root.instance.overlayRoute, 'task');
      assert.equal(f.store.activeSessionId, null);
    } else {
      assert.equal(f.store.activeSessionId, 'H/S');
      assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H', 'S']]);
      assert.equal(root.instance.overlayRoute, source === 'split' ? 'none' : 'session');
      if (source !== 'split') {
        root.instance.onBackPress();
        assert.equal(root.instance.overlayRoute, source === 'overview' ? 'overview' : source === 'computer' ? 'hosts' : 'none');
      }
    }
  });
}

for (const result of ['title', 'older body', 'project', 'task']) test(`E02 global search ${result}`, async t => {
  const f = fixture(t);
  f.store.closeSession();
  if (result === 'task') seedTask(f, 'H');
  f.replies.set('routines.list', () => ({ routines: [], problem: null }));
  f.replies.set('artifacts.list', () => []);
  f.replies.set('sessions.search', () => ({ hits: result === 'older body' ?
    [{ sessionId: 'S', entryId: 'old-entry', pos: 4, snippet: 'Older body', matches: 1 }] : [], indexing: null }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = await screen(t, 'Index', { store: f.store, overlayRoute: 'search' }, { shallow: true });
  const search = root.nodes().find(node => node.type === 'GlobalSearchPage'); assert.ok(search);
  const ui = await screen(t, 'GlobalSearchPage', search.args[0]);
  ui.instance.aboutToAppear(); await settle(); ui.refresh();
  const scope = result === 'older body' ? 'Conversations' : result === 'project' ? 'Projects' : result === 'task' ? 'All' : 'Sessions';
  await click(ui, scope === 'Sessions' || scope === 'Projects' ? `${scope}  1` : scope);
  change(ui, 'Search', result === 'older body' ? 'older' : result === 'project' ? 'mobile' : result === 'task' ? 'Review task' : 'Search');
  t.mock.timers.tick(120); await settle(); ui.refresh();
  if (result === 'older body') {
    assert.deepEqual(f.rpc('sessions.search').map(call => [call.hostId, call.params]), [['H', { query: 'older' }]]);
  }
  if (result === 'project') {
    const row = ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'mobile');
    assert.ok(row, 'project search result row'); await ui.click(row);
  } else if (result === 'task') {
    const row = ui.nodes().find(node => ['Text', 'Span'].includes(node.type) && ['Review task', 'Review'].includes(node.args[0]));
    assert.ok(row, 'task search result'); await ui.click(row);
  } else await click(ui, result === 'older body' ? 'Search repair' : ' repair');
  await settle(); root.refresh();
  if (result === 'project') {
    assert.equal(ui.instance.project, null, 'project hit must navigate to project details');
    assert.equal(root.instance.overlayRoute, 'project');
  } else if (result === 'task') assert.equal(root.instance.overlayRoute, 'task');
  else {
    assert.equal(f.store.activeSessionId, 'H/S');
    assert.equal(root.instance.searchEntryId, result === 'older body' ? 'old-entry' : '');
  }
});

for (const source of ['routine run', 'task timeline', 'task flowchart', 'pending round']) for (const associated of [false, true]) {
  test(`E03 ${source} session association=${associated}`, async t => {
    const f = fixture(t); f.addHost('H2'); f.store.selectedHostId = 'H2';
    const opened = [];
    const associatedId = associated ? 'S' : null;
    const routine = { id: 'routine-1', name: 'Daily review', prompt: 'Review', enabled: true, agentId: 'codex', projectPath: '/mobile' };
    const run = { id: 'run-1', routineId: routine.id, trigger: 'manual', count: 1, status: associated ? 'running' : 'skipped',
      sessionId: associatedId, startedAt: 10, workingMs: 0, changedFiles: [], seen: false };
    seedTask(f, 'H2', associatedId);
    f.replies.set('routines.list', (_request, host) => ({ routines: host === 'H2' ? [{ ...routine, activeRun: run }] : [], problem: null }));
    f.replies.set('routines.runs', (_request, host) => ({ runs: host === 'H2' ? [run] : [], older: null }));
    f.replies.set('artifacts.list', () => []);
    const ui = await screen(t, source === 'routine run' ? 'GlobalSearchPage' : 'OverviewPage', { store: f.store,
      onSession: id => opened.push(id), onOpenSession: id => opened.push(id) });
    if (source === 'routine run') {
      ui.instance.aboutToAppear(); await settle();
      ui.refresh();
      await click(ui, 'Routines  1'); change(ui, 'Search', 'Daily review'); ui.refresh();
      // SearchController is a native boundary. Observe its editing dismissal.
      let stoppedEditing = false;
      ui.instance.editor.stopEditing = () => { stoppedEditing = true; };
      const row = ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'Daily');
      assert.ok(row, 'routine search result'); await ui.click(row);
      assert.equal(stoppedEditing, true);
      await click(ui, 'Run history');
    } else {
      ui.instance.aboutToAppear?.(); await settle(); ui.refresh();
      await click(ui, 'Review task');
      await click(ui, source === 'task timeline' ? 'Timeline' : source === 'task flowchart' ? 'Flowchart' : 'Needs you');
    }
    if (associated) { await click(ui, source === 'routine run' ? 'Open session' : 'Review step'); assert.deepEqual(opened, ['H2/S']); }
    else { absent(ui, 'Open session'); assert.deepEqual(opened, []); assert.equal(f.rpc('sessions.open').length, 0); }
  });
}

for (const source of ['artifact', 'memory', 'published item', 'MCP overview', 'MCP calls']) for (const valid of [false, true]) {
  test(`E04 ${source} source record valid=${valid}`, async t => {
    const f = fixture(t); f.addHost('H2'); f.store.selectedHostId = 'H2'; const opened = [];
    const sessionId = 'source';
    for (const host of ['H', 'H2']) {
      const wire = f.clients.get(host).wire;
      // H has the same raw ID even when H2's source has disappeared.
      const sessions = [rawSession(), ...(host === 'H' || valid ? [rawSession({ id: sessionId, title: 'Source session' })] : [])];
      f.store.receiveUpdate(host, response(wire, wire.listSessions(), sessions));
    }
    const artifact = { id: 'report', title: 'Report', type: 'document', sessionId, project: '/mobile', version: 1, updatedAt: 10 };
    f.replies.set('artifacts.list', (_request, host) => host === 'H2' ? [artifact] : []);
    await f.store.refreshArtifacts('H2');
    const memory = { id: 'memory-1', title: 'Project note', description: '', body: 'Learned fact',
      source: { sessionId, agentId: 'codex' }, createdAt: 1, updatedAt: 10 };
    f.replies.set('memory.overview', () => ({ enabled: true, global: [memory], projects: [], importable: 0 }));
    f.replies.set('memory.list', () => [memory]);
    const listing = { id: 'published-1', handle: 'tester', slug: 'published-tool', kind: 'skill', name: 'Published tool',
      description: 'A published tool', visibility: 'public', current: '1.0.0',
      versions: [{ version: '1.0.0', notes: 'Initial', status: 'live', bytes: 10, files: 1, checks: [],
        agent: 'codex', session: 'Source session', publishedAt: '2026-01-01T00:00:00Z' }],
      installs: { total: 0, week: 0, days: [] }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
    f.replies.set('market.community', () => ({ signedIn: true, items: [], yours: [{ ...listing, version: '1.0.0', installs: 0 }], next: null, error: null }));
    f.replies.set('market.published', () => ({ account: { id: 'account-1', email: 'tester@example.com' },
      mine: { publisher: null, listings: [listing], storage: { bytes: 10, limit: 1000 } }, error: null,
      drafts: [], origins: { 'published-1': { path: '/mobile/tool', sessions: { '1.0.0': sessionId } } } }));
    f.replies.set('market.mcpInstances', () => [{ id: 'instance-1', sharing: 'session', sessionId,
      folder: '/mobile', running: true, startedAt: 10 }]);
    f.replies.set('settings.get', () => ({ marketplace: { mcp: [{ id: 'server-1', name: 'server', title: 'Server',
      source: 'manual', version: null, spec: { type: 'stdio', command: 'server', args: [] },
      agents: { mode: 'all' }, on: true }], skills: [] } }));
    f.replies.set('market.mcpCalls', () => ({ calls: [{ sessionId, serverId: 'server-1', agentId: 'codex',
      tool: 'read', at: 10, ms: 1, bytes: 10, result: 'ok' }] }));
    const component = source === 'artifact' ? 'ArtifactsTabView' : source === 'memory' ? 'HostsView' : 'SearchMarketplace';
    const ui = await screen(t, component, { store: f.store, hostId: 'H2',
      onOpenSession: id => opened.push(id) });
    if (source === 'artifact') await ui.longPress('Report');
    else if (source === 'memory') {
      await click(ui, 'Desktop H2'); await click(ui, 'Memory'); await click(ui, 'Project note');
    } else {
      ui.instance.aboutToAppear(); await settle(); ui.refresh();
      if (source === 'published item') {
        await click(ui, 'Published'); await click(ui, 'Published tool'); await click(ui, '1.0.0');
      } else {
        await click(ui, 'Manage'); await click(ui, 'Server');
        await click(ui, source === 'MCP calls' ? 'Calls' : 'Overview');
      }
    }
    const label = source === 'artifact' ? 'Open its session' : source === 'memory' ?
      'Go to the session that wrote it: Source session' : source === 'published item' ? 'Open the session' : 'Source session';
    if (valid) { await click(ui, label); assert.deepEqual(opened, ['H2/source']); }
    else { absent(ui, label); assert.deepEqual(opened, []); }
  });
}

for (const temperature of ['cold', 'warm']) test(`E04 ${temperature} internal published link stays local to its owning page`, async t => {
  const f = fixture(t);
  const native = await abilityFixture(t, f.store);
  native.root.instance.overlayRoute = 'search';
  await native.deliver({ uri: 'kettu-session:S' }, temperature);
  assert.equal(f.store.activeSessionId, f.id);
  assert.equal(native.root.instance.overlayRoute, 'search');
  assert.equal(f.rpc('sessions.open').length, 0);
});

for (const source of ['Home subagent', 'Board', 'sub-sessions', 'sender', 'delegation']) {
  for (const targetHost of ['H', 'H2']) test(`E05 ${source} targets ${targetHost}/child`, async t => {
    const entries = source === 'sender' ? [human('forwarded', 'Forwarded message', { from: { sessionId: 'child', title: 'Child work' } })]
      : source === 'delegation' ? [{ id: 'delegation', kind: 'session_started', sessionId: 'child', title: 'Child work' }]
      : [{ id: 'subagent', kind: 'subagent', sessionId: 'child', title: 'Child work' }];
    const f = fixture(t, { entries });
    f.addHost('H2');
    const wire = f.clients.get(targetHost).wire;
    f.store.receiveUpdate(targetHost, response(wire, wire.listSessions(), [rawSession(),
      rawSession({ id: 'child', title: 'Child work', parentId: 'S', origin: source === 'sub-sessions' ? 'user' : 'subagent', status: 'running' })]));
    f.store.selectedHostId = targetHost; await f.store.openSession(`${targetHost}/S`);
    const opened = [];
    const component = source === 'Home subagent' ? 'HomeSessionsTab' : 'SessionDetailPage';
    const ui = await screen(t, component, { store: f.store, sessionId: `${targetHost}/S`,
      onSelectSession: id => opened.push(id), onOpenSession: id => opened.push(id) });
    if (source === 'Home subagent') await click(ui, 'Subagents');
    if (source === 'Board' || source === 'sub-sessions') { await click(ui, 'Side panel'); await click(ui, source === 'Board' ? 'Board' : 'Sub-sessions'); }
    await click(ui, 'Child work');
    assert.deepEqual(opened, [`${targetHost}/child`]);
  });
}

for (const targetHost of ['H', 'H2']) test(`E05 Bot workbench opens actual target ${targetHost}/S`, async t => {
  const f = fixture(t); f.addHost('H2'); const opened = [];
  const botList = parseBotList({ bots: [{ id: 'bot-1', name: 'Helper', agentId: 'codex', handle: 'helper' }],
    requests: [{ id: 'work-1', botId: 'bot-1', title: 'Cross-host work', status: 'running', source: { kind: 'manual' },
      targetHostId: targetHost, targetHostName: `Desktop ${targetHost}`, sessionId: 'S', projectPath: '/mobile', createdAt: 1, updatedAt: 2 }] }, 'H');
  f.store.bots = botList.bots; f.store.botRequests = botList.requests;
  const ui = await screen(t, 'BotWorkbenchSheet', { store: f.store, hostId: 'H', bot: botList.bots[0],
    onOpenSession: id => opened.push(id) });
  await click(ui, 'Cross-host work'); assert.deepEqual(opened, [`${targetHost}/S`]);
});

for (const temperature of ['cold', 'warm']) {
  for (const target of ['session', 'task']) for (const availability of ['online', 'offline', 'unlisted']) {
    test(`E06 ${temperature} ${target} link ${availability}`, async t => {
      const f = fixture(t, { signal: availability === 'offline' ? 'offline' : 'connected' });
      f.store.closeSession();
      if (availability === 'unlisted') f.store.sessions = [];
      const native = await abilityFixture(t, f.store);
      native.root.instance.overlayRoute = 'search'; native.root.instance.currentTab = 2;
      await native.deliver({ uri: `kettu://${target}?host=H&id=S` }, temperature);
      assert.equal(native.root.instance.currentTab, 0);
      assert.equal(native.root.instance.overlayRoute, target);
      assert.equal(f.store.activeSessionId, target === 'session' ? 'H/S' : null);
    });
  }
  for (const uri of ['kettu://session?id=S', 'kettu://session?host=H', 'kettu://session?host=removed&id=S', 'kettu://task?id=S']) {
    test(`E07 ${temperature} ignores invalid target ${uri}`, async t => {
      const f = fixture(t); f.addHost('H2');
      const native = await abilityFixture(t, f.store);
      await native.deliver({ uri }, temperature);
      assert.equal(f.store.activeSessionId, 'H/S'); assert.equal(f.rpc('sessions.open').length, 0);
    });
  }
}

// Headless lifecycle delivery. OS dispatch, widgets and Live Activity rendering
// need device evidence; EntryAbility currently exposes only URI handling.
for (const temperature of ['cold', 'warm']) for (const [id, source, uri, route] of [
  ['E08', 'notification session', 'kettu://session?host=H&id=S', 'session'],
  ['E08', 'notification usage', 'kettu://usage?host=H', 'usage'],
  ['E10', 'widget session', 'kettu://session?host=H&id=S', 'session'],
  ['E10', 'widget task', 'kettu://task?host=H&id=task-1', 'task'],
  ['E10', 'widget plus', 'kettu://new-session', 'create'],
  ['E10', 'widget usage', 'kettu://usage?host=H', 'usage'],
  ['E11', 'activity session', 'kettu://session?host=H&id=S', 'session'],
  ['E11', 'activity usage', 'kettu://usage?host=H', 'usage'],
  ['E11', 'expired activity', 'kettu://', 'none'],
]) test(`${id} ${temperature} ${source} delivered URI`, async t => {
  const f = fixture(t); f.store.closeSession();
  const native = await abilityFixture(t, f.store);
  await native.deliver({ uri }, temperature);
  assert.equal(native.root.instance.overlayRoute, route);
  if (route === 'session') assert.equal(f.store.activeSessionId, 'H/S');
  if (route === 'create') assert.equal(f.rpc('sessions.create').length, 0);
});

for (const choice of ['allow', 'deny', 'single choice']) test(`E09 headless AppStore response preserves source IDs for ${choice}`, async t => {
  const f = fixture(t, { entries: [{ id: 'request', kind: 'tool', title: 'Request', permission: {
    requestId: 'request-H', options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }, { id: 'deny', name: 'Deny', kind: 'reject_once' }],
  } }] });
  f.addHost('H2');
  if (choice === 'single choice') await f.store.submitQuestion('H/S', 'request-H', [{ question: 0, choices: [1] }]);
  else await f.store.resolvePermission('H/S', 'request-H', choice);
  const calls = f.rpc('permissions.respond'); assert.equal(calls.length, 1);
  assert.equal(calls[0].hostId, 'H'); assert.equal(calls[0].params.sessionId, 'S'); assert.equal(calls[0].params.requestId, 'request-H');
  if (choice === 'single choice') assert.deepEqual(calls[0].params.answers, [{ question: 0, choices: [1] }]);
  else assert.equal(calls[0].params.optionId, choice);
});

// The production push module opens bytes and verifies signatures. It has no
// PushNotice decoder, notification router or system action receiver yet.
const pushVectors = JSON.parse(readFileSync(new URL('../../../kettu_kit/src/test/vectors/push-vectors.json', import.meta.url), 'utf8'));
for (const [kind, fields] of [
  ['turn-ended', { sessionId: 'S' }],
  ['routine-ended', { sessionId: 'routine-session' }],
  ['routine-paused', { agentId: 'codex' }],
  ['device-request', { requestId: 17 }],
  ['device-joined', { deviceId: 'device-2' }],
  ['plan-limit', { agentId: 'codex', limitLevel: 'reached' }],
]) for (const integrity of ['valid', 'wrong host', 'altered envelope']) {
  test(`E08 headless signed ${kind} payload ${integrity}`, async () => {
    const primitives = kit.currentCryptoPrimitives();
    const keys = pushVectors.keys;
    const device = await primitives.importX25519KeyPair(kit.decodeBase64Url(keys.devicePrivateKey));
    const body = { v: 1, host: keys.hostId, hostName: 'Desktop H2', at: 1700000000000,
      tag: `parity-${kind}`, kind, ...fields };
    const envelope = await kit.sealPushBytes(kit.utf8Encode(JSON.stringify(body)), device.publicKey, kit.decodeBase64Url(keys.hostSeed));
    if (integrity === 'altered envelope') envelope[envelope.length - 1] ^= 1;
    const opened = await kit.openPush(envelope, device);
    if (integrity === 'altered envelope') { assert.equal(opened, null); return; }
    assert.ok(opened);
    const publicKey = kit.decodeBase64Url(keys.hostPublicKey);
    if (integrity === 'wrong host') publicKey[0] ^= 1;
    assert.equal(await kit.verifyRelaySignature(publicKey, opened.signature, opened.signed), integrity === 'valid');
    assert.deepEqual(JSON.parse(kit.utf8Decode(opened.body)), body);
  });
}
