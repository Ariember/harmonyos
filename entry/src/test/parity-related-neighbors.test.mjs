import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionMcpServers } from '../main/ets/state/SessionInfoModel.ts';
import { host, session, storeFixture, eventStoreFixture, renderRelated, visible, click } from './parity/related-fixtures.mjs';

const server = (extra = {}) => ({ serverId: 'github', name: 'GitHub', state: { state: 'running', instances: 1 }, tools: 3, tokens: 100, routed: true, ...extra });

const keptServer = (flow = 'device', transport = 'http') => ({ id: 'github', name: 'github', title: 'GitHub', source: 'manual', version: null,
  spec: transport === 'stdio' ? { type: 'stdio', command: 'github-mcp', args: [] } : { type: 'http', url: 'https://github.example.test/mcp', oauth: { flow },
    headers: [{ name: 'Authorization', input: true, secret: true, required: true }] }, agents: 'all', on: true });
const toolDiffs = ['read_issue', 'create_issue'].map(name => ({ name, kind: 'added', before: null,
  after: { name, description: name === 'read_issue' ? 'Read issue details' : 'Create an issue', inputSchema: { type: 'object', properties: {} } } }));

function mcpReply(method, params, rows, flow = 'device', transport = 'http') {
  if (method === 'sessions.mcpServers') return rows;
  if (method === 'marketplace.setKeys' || method === 'market.keys') return { github: ['Authorization'] };
  if (method === 'settings.get') return { marketplace: { mcp: [keptServer(flow, transport)], skills: [] } };
  if (method === 'market.mcpInsight') return [{ serverId: 'github', tools: [
    { name: 'read_issue', summary: 'Read issue details', bytes: 100, tags: ['read-only'], off: false }],
    agents: [{ agentId: 'codex', carry: 'full', tokens: 100 }] }];
  if (method === 'market.mcpInstances') return [{ id: 'instance1', sharing: 'session', sessionId: 's1', folder: '/app', running: true, startedAt: 1 }];
  if (method === 'market.mcpCalls') return { calls: [{ at: Date.now() - 1000, serverId: 'github', sessionId: 's1', agentId: 'codex', tool: 'read_issue', ms: 10, bytes: 100, result: 'ok' }] };
  if (method === 'market.mcpLogs') return [{ instance: 'instance1', serverId: 'github', sessionId: 's1', folder: '/app', running: true, text: 'Connected to GitHub' }];
  if (method === 'market.connections') return { github: { state: 'connected', account: 'fixture-owner' } };
  if (method === 'market.mcpChecks') return { github: { state: rows[0]?.state.state === 'needs-sign-in' ? 'needs-sign-in' : 'connected', tools: 1 } };
  if (method === 'market.mcpToolChanges') return [{ serverId: 'github', guard: 'hold', added: toolDiffs.map(d => d.name), changed: [], removed: [], since: 1 }];
  if (method === 'market.mcpToolDiff') return toolDiffs;
  if (method === 'market.connect') return { kind: 'device', loginId: 'login1', userCode: 'ABCD-EFGH', verificationUri: 'https://github.example.test/device', expiresAt: Date.now() + 600000 };
  if (method === 'settings.update') return { marketplace: { mcp: params.patch.marketplace?.mcpEdit?.remove ? [] : [keptServer(flow, transport)], skills: [] } };
  if (['sessions.mcpServer', 'market.checkMcp', 'market.acceptMcpTools', 'market.disconnect', 'market.mcpStop'].includes(method)) return {};
  if (method === 'sessions.context') return { used: 1000, size: 10000, categories: [] };
  if (['sessions.contextEstimates', 'agents.autoCompact', 'sessions.modelRequestsOverview'].includes(method)) return null;
  throw new Error(`Unexpected MCP RPC ${method}`);
}

async function info(rows = [], extra = {}) {
  const calls = [];
  const { store } = storeFixture({ async requestHost(hostId, method, params) {
    calls.push([hostId, method, params]);
    return mcpReply(method, params, rows);
  }, sessions: [{ ...session, id: 'h1/s1', hostId: 'h1' }], ...extra });
  const ui = await renderRelated('ContextSheet', { store }, { shallow: true });
  ui.instance.alive = true;
  await ui.instance.loadMcpServers(); ui.refresh();
  return { ui, store, calls };
}

async function liveInfo(t, { hostId = 'h1', rows = [server()], status = 'ready', transport = 'http' } = {}) {
  const state = { rows, holdMcp: false };
  const source = { ...session, id: 'inspector', title: 'Inspect MCP', status, usage: { used: 1000, size: 10000 } };
  const f = eventStoreFixture(t, {
    hosts: [{ ...host }, { ...host, id: 'h2', name: 'Other computer' }],
    requestHost(h, method, params) {
      if (method === 'sessions.list') return [source, session];
      if (method === 'sessions.open' || method === 'sessions.snapshot') {
        const selected = params.sessionId === source.id ? source : session;
        return { session: selected, seq: 0, entries: [{ id: 'reply', kind: 'agent', markdown: `${h}/${selected.id} transcript` }] };
      }
      if (['sessions.watch', 'sessions.unwatch', 'sessions.show'].includes(method)) return null;
      if (method === 'sessions.mcpServers' && state.holdMcp) return undefined;
      return mcpReply(method, params, state.rows, 'device', transport);
    },
  });
  for (const row of f.store.hosts) await f.store.requestHost(row.id, 'sessions.list');
  await f.store.openSession(`${hostId}/${source.id}`);
  const ui = await renderRelated('Index', { store: f.store, viewportWidth: 390,
    overlayRoute: 'session', splashActive: false, shellReady: true });
  await click(ui, '10%');
  const sheet = ui.nodes().find(node => node.type === 'ContextSheet')?.instance;
  assert.ok(sheet, 'The conversation context control must open Session info');
  sheet.aboutToAppear();
  t.after(() => sheet.aboutToDisappear());
  await f.settle();
  ui.refresh();
  const reads = () => f.requests.filter(request => request.method === 'sessions.mcpServers');
  return { ...f, ui, sheet, state, reads,
    async emit(event, eventHost = hostId) {
      const before = sheet.metricsKey;
      await f.emit(eventHost, event);
      ui.refresh();
      // The native runtime invokes this @Watch only when the parent's real prop changes.
      if (sheet.metricsKey !== before) sheet.onMetricsChanged();
      await f.settle();
      ui.refresh();
    },
  };
}

const mcpTriggers = [
  ['metrics', 'ready', { type: 'session.patches', batch: { sessionId: 'inspector', seq: 1,
    patches: [{ op: 'session.update', changes: { usage: { used: 2000, size: 10000 } } }] } }],
  ['idle', 'running', { type: 'session.patches', batch: { sessionId: 'inspector', seq: 1,
    patches: [{ op: 'session.update', changes: { status: 'ready' } }] } }],
  ['list change', 'ready', { type: 'session.patches', batch: { sessionId: 'inspector', seq: 1,
    patches: [{ op: 'session.update', changes: { mcpChanged: ['github'] } }] } }],
  ['connection event', 'ready', { type: 'market.connectionChanged', serverId: 'github', connection: { state: 'connected' } }],
  ['tools event', 'ready', { type: 'market.mcpToolsChanged', serverId: 'github', changes: {
    serverId: 'github', guard: 'hold', added: ['create_issue'], changed: [], removed: [], since: 100 } }],
];

test('Z08 no MCP servers and no changes hide the MCP section', async () => {
  const { ui, calls } = await info();
  assert.equal(ui.find('MCP servers'), undefined);
  assert.deepEqual(calls, [['h1', 'sessions.mcpServers', { sessionId: 's1' }]]);
});

test('Z08 an off server prioritizes Turn on over held changes and sign-in', async () => {
  const { ui, calls } = await info([server({ off: true, state: { state: 'needs-sign-in' }, changes: { holds: true, count: 2 } })]);
  visible(ui, 'Off for this session'); assert.equal(ui.find('Review'), undefined); assert.equal(ui.find('Sign in'), undefined);
  await click(ui, 'Turn on');
  assert.ok(calls.some(c => c[1] === 'sessions.mcpServer' && c[2].serverId === 'github' && c[2].sessionId === 's1' && c[2].action === 'on'));
});

test('Z08 held changes review permits accepting a selected subset of tools', async () => {
  const { ui, calls } = await info([server({ project: true, changes: { holds: true, count: 2 } })]);
  await click(ui, 'Review');
  await click(ui, 'Accept create_issue');
  await click(ui, 'Accept 1');
  assert.deepEqual(calls.find(c => c[1] === 'market.acceptMcpTools')?.[2], { serverId: 'github', names: ['read_issue'] });
});

for (const flow of ['device', 'browser']) {
  test(`Z08 ${flow} authentication uses the appropriate phone/computer entry`, async () => {
    const { ui } = await info([server({ state: { state: 'needs-sign-in' } })], {
      async requestHost(_h, method, params) {
        return mcpReply(method, params, [server({ state: { state: 'needs-sign-in' } })], flow);
      },
    });
    if (flow === 'device') { await click(ui, 'Sign in'); visible(ui, 'ABCD-EFGH'); }
    else { visible(ui, 'Sign in on Desk'); assert.equal(ui.find('Sign in'), undefined); }
  });
}

for (const routed of [false, true]) {
  for (const [label, action] of [['Reconnect', 'reconnect'], ['Turn off for this session', 'off']]) {
    test(`Z08 ${label} routed=${routed} forwards only permitted session actions`, async () => {
      const { ui, calls } = await info([server({ routed })]);
      const menu = ui.nodes().find(n => Array.isArray(n.attrs.bindMenu) && n.attrs.bindMenu.some(item => item.value === label));
      assert.ok(menu); ui.click(menu);
      const node = ui.find(label); assert.ok(node);
      assert.equal(node.attrs.enabled, routed);
      await click(ui, label);
      assert.equal(calls.filter(c => c[1] === 'sessions.mcpServer' && c[2].action === action).length, routed ? 1 : 0);
    });
  }
}

for (const section of ['Overview', 'Tools', 'Calls', 'Logs', 'Settings']) {
  test(`Z09 MCP Manage reaches the ${section} section for the selected server`, async t => {
    const { ui, calls } = await liveInfo(t, { transport: section === 'Logs' ? 'stdio' : 'http' });
    await click(ui, 'Manage'); await click(ui, 'GitHub'); await click(ui, section);
    visible(ui, 'GitHub');
    const method = { Overview: 'market.mcpChecks', Tools: 'market.mcpInsight', Calls: 'market.mcpCalls', Logs: 'market.mcpLogs', Settings: 'settings.get' }[section];
    assert.ok(calls.some(c => c[1] === method));
    if (section === 'Tools' || section === 'Calls') visible(ui, 'read_issue');
    if (section === 'Logs') visible(ui, 'Connected to GitHub');
  });
}

for (const [operation, method, expected] of [
  ['Check', 'market.checkMcp', { serverId: 'github' }],
  ['Sign in', 'market.connect', { serverId: 'github' }],
  ['Disconnect', 'market.disconnect', { serverId: 'github' }],
  ['Stop', 'market.mcpStop', { serverId: 'github', instance: 'instance1' }],
  ['Change keys…', 'marketplace.setKeys', { patch: { serverId: 'github', values: { Authorization: 'fixture-token' } } }],
  ['Remove from Kettu…', 'settings.update', { patch: { marketplace: { mcpEdit: { remove: ['github'] } } } }],
]) {
  test(`Z09 MCP server detail ${operation} sends its supported operation`, async t => {
    const { ui, calls } = await liveInfo(t, { transport: operation === 'Stop' ? 'stdio' : 'http',
      rows: [server({ state: { state: operation === 'Sign in' ? 'needs-sign-in' : 'running', instances: 1 } })] });
    await click(ui, 'Manage'); await click(ui, 'GitHub');
    if (['Disconnect', 'Change keys…', 'Remove from Kettu…'].includes(operation)) await click(ui, 'More');
    await click(ui, operation);
    if (operation === 'Remove from Kettu…') {
      assert.equal(calls.filter(c => c[1] === method).length, 0); await click(ui, 'Remove');
    }
    if (operation === 'Change keys…') {
      const key = ui.nodes().find(n => n.type === 'TextInput'); assert.ok(key);
      key.attrs.onChange('fixture-token'); ui.refresh(); await click(ui, 'Save');
    }
    const action = calls.find(c => c[1] === method); assert.ok(action);
    if (expected) assert.deepEqual(action[2], expected);
    else assert.ok(action[2].patch.marketplace, 'Configuration must reach the server settings patch');
  });
}

function assertCallDestination({ ui, store, calls }, hostId, before) {
  assert.equal(store.activeSessionId, `${hostId}/s1`);
  assert.equal(store.activeSummary.hostId, hostId);
  assert.equal(store.activeThread.sessionId, `${hostId}/s1`);
  const opening = calls.slice(before).filter(call => call[1] === 'sessions.open' || call[1] === 'sessions.snapshot');
  assert.ok(opening.length > 0, 'Call navigation must read the target conversation');
  assert.ok(opening.every(call => call[0] === hostId && call[2].sessionId === 's1'));
  visible(ui, `${hostId}/s1 transcript`);
  assert.equal(ui.find(`${hostId}/inspector transcript`), undefined);
  const destination = ui.nodes().find(node => node.type === 'SessionDetailPage');
  assert.equal(destination?.args[0].sessionId, `${hostId}/s1`);
}

for (const hostId of ['h1', 'h2']) {
  test(`MCP navigation fixture executes the app's ${hostId}/s1 route and destination assertions`, async t => {
    const f = await liveInfo(t, { hostId });
    await click(f.ui, 'Close');
    const page = f.ui.nodes().find(node => node.type === 'SessionDetailPage');
    const before = f.calls.length;
    page.args[0].onOpenSession(`${hostId}/s1`);
    await f.settle();
    f.ui.refresh();
    assertCallDestination(f, hostId, before);
  });

  test(`Z09 MCP call opens ${hostId}/s1 when both computers have the same raw session ID and title`, async t => {
    const f = await liveInfo(t, { hostId });
    const { ui, calls } = f;
    await click(ui, 'Manage'); await click(ui, 'GitHub'); await click(ui, 'Calls');
    const before = calls.length;
    await click(ui, 'Release app');
    await f.settle();
    assertCallDestination(f, hostId, before);
  });
}

test('Z09 Session info lifecycle reads sessions.context from its originating host', async t => {
  const { calls, sheet, ui } = await liveInfo(t, { hostId: 'h2' });
  assert.deepEqual(calls.filter(call => call[1] === 'sessions.context'), [['h2', 'sessions.context', { sessionId: 'inspector' }]]);
  assert.equal(sheet.breakdown.used, 1000);
  assert.equal(sheet.breakdown.size, 10000);
  visible(ui, '1K of 10K');
});

for (const [trigger, status, event] of mcpTriggers) {
  for (const outcome of ['updated', 'failed']) {
    test(`Z09 ${trigger} rereads source-host MCP state and handles ${outcome} receipt in the displayed info`, async t => {
      const f = await liveInfo(t, { status, hostId: 'h2' });
      visible(f.ui, 'GitHub'); visible(f.ui, '3 tools'); visible(f.ui, 'Connected');
      const before = f.reads().length;
      f.state.holdMcp = true;
      await f.emit(event);
      const rereads = f.reads().slice(before);
      assert.equal(rereads.length, 1, `${trigger} must request current session MCP data`);
      assert.deepEqual([rereads[0].hostId, rereads[0].params], ['h2', { sessionId: 'inspector' }]);
      visible(f.ui, 'GitHub'); visible(f.ui, '3 tools'); visible(f.ui, 'Connected');
      if (outcome === 'failed') f.fail('h2', rereads[0].id, 'offline', 'Host disconnected');
      else f.reply('h2', rereads[0].id, [server({ name: 'Updated GitHub', tools: 7, state: { state: 'idle' } })]);
      await f.settle();
      f.ui.refresh();
      if (outcome === 'failed') {
        assert.deepEqual(f.sheet.mcpServers, parseSessionMcpServers([server()]));
        visible(f.ui, 'GitHub'); visible(f.ui, '3 tools'); visible(f.ui, 'Connected');
      } else {
        visible(f.ui, 'Updated GitHub'); visible(f.ui, '7 tools'); visible(f.ui, 'Idle');
        assert.equal(f.ui.find('GitHub'), undefined);
        assert.ok(!f.ui.texts().some(text => text.includes('3 tools')));
      }
    });
  }
}

for (const type of ['market.connectionChanged', 'market.mcpToolsChanged']) {
  test(`Z09 ${type} from another computer cannot refresh this session`, async t => {
    const f = await liveInfo(t, { hostId: 'h2' });
    const before = f.reads().length;
    await f.emit({ type, serverId: 'github', connection: { state: 'connected' }, changes: null }, 'h1');
    assert.equal(f.reads().length, before);
    visible(f.ui, 'GitHub'); visible(f.ui, '3 tools');
    assert.equal(f.store.activeSessionId, 'h2/inspector');
  });
}

test('Z10 no runnable agent blocks creating a session', async () => {
  const calls = [];
  const { store } = storeFixture({ async createSession(...args) { calls.push(args); return 'created'; } });
  const ui = await renderRelated('NewSessionPage', { store, hosts: [host] }, { shallow: true });
  Object.assign(ui.instance, { hostId: 'h1', prompt: 'Ship app', agents: [], agentId: '' });
  await ui.instance.start();
  assert.deepEqual(calls, []); assert.equal(ui.instance.starting, false);
});

for (const scenario of ['re-detect', 'found unregistered', 'external program', 'node missing', 'install package', 'install running', 'install failed', 'add agent']) {
  test(`Z10 agent setup handles ${scenario} with the matching host state`, async () => {
    const calls = [];
    const status = { id: 'codex', name: 'Codex', harnessId: 'codex', harnessName: 'Codex', registered: false,
      state: 'not-installed', package: { installed: false, isSdk: false, name: '@test/codex-adapter', version: '1' },
      cli: { command: 'codex' } };
    if (['re-detect', 'found unregistered'].includes(scenario)) { status.state = 'ready'; status.cli.installed = { path: '/bin/codex', version: '1' }; }
    if (scenario === 'external program') status.installMethods = [{ id: 'npm', label: 'npm', command: 'npm install -g @openai/codex', available: true }];
    if (scenario === 'node missing') status.state = 'node-missing';
    if (scenario === 'install package') status.state = 'available';
    if (scenario === 'install running') { status.state = 'installing'; status.task = { kind: 'install', state: 'running', command: 'npm install', progress: ['Downloading adapter'] }; }
    if (scenario === 'install failed') { status.state = 'available'; status.task = { kind: 'install', state: 'failed', command: 'npm install', error: 'Registry unreachable', progress: [] }; }
    const { store } = storeFixture({ hostAgentsByHost: { h1: [status] },
      async availableAgents(h) { calls.push(['availableAgents', h]); return []; },
      async requestHost(h, method, params) {
        calls.push([method, h, params]);
        if (method === 'agents.detectedPrograms') return ['codex'];
        if (method === 'agents.list') return [status];
        if (method === 'agents.install') return {};
        if (method === 'settings.get' || method === 'settings.update') return { agents: { codex: { enabled: true } } };
        if (method === 'host.info') return { platform: 'linux', node: scenario === 'node missing' ? null : '22.0.0' };
        throw new Error(`Unexpected agent setup RPC ${method}`);
      },
    });
    const ui = await renderRelated('NewSessionPage', { store, hosts: [host] });
    Object.assign(ui.instance, { hostId: 'h1', agents: [], agentId: '' }); ui.refresh();
    if (scenario === 'install running') { visible(ui, 'Installing…'); assert.equal(ui.find('Install'), undefined); }
    else if (['re-detect', 'found unregistered'].includes(scenario)) {
      if (scenario === 'found unregistered') visible(ui, 'Found on this computer');
      await click(ui, 'Re-detect');
      assert.equal(calls.filter(c => c[0] === 'agents.detectedPrograms').length, 1);
      assert.deepEqual(calls.find(c => c[0] === 'settings.update')?.[2], { patch: { agents: { codex: { enabled: true } } } });
    } else if (scenario === 'add agent') { await click(ui, 'Add an agent…'); visible(ui, 'Agents'); }
    else {
      if (scenario === 'install failed') visible(ui, 'Registry unreachable');
      await click(ui, scenario === 'install failed' ? 'Retry' : 'Install');
      if (scenario === 'external program' || scenario === 'node missing') {
        visible(ui, scenario === 'node missing' ? 'Node.js' : 'npm install -g @openai/codex');
        assert.equal(calls.filter(c => c[0] === 'agents.install').length, 0);
      } else {
        assert.deepEqual(calls.find(c => c[0] === 'agents.install')?.[2], { agentId: 'codex' });
        assert.deepEqual(calls.find(c => c[0] === 'settings.update')?.[2], { patch: { agents: { codex: { enabled: true } } } });
      }
    }
  });
}
