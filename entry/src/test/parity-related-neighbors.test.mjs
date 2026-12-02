import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionMcpServers } from '../main/ets/state/SessionInfoModel.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { host, session, storeFixture, renderRelated, visible, click } from './parity/related-fixtures.mjs';

const server = (extra = {}) => ({ serverId: 'github', name: 'GitHub', state: { state: 'running', instances: 1 }, tools: 3, tokens: 100, routed: true, ...extra });

const keptServer = (flow = 'device') => ({ id: 'github', name: 'github', title: 'GitHub', source: 'manual', version: null,
  spec: { type: 'http', url: 'https://github.example.test/mcp', oauth: { flow },
    headers: [{ name: 'Authorization', input: true, secret: true, required: true }] }, agents: 'all', on: true });
const toolDiffs = ['read_issue', 'create_issue'].map(name => ({ name, kind: 'added', before: null,
  after: { name, description: name === 'read_issue' ? 'Read issue details' : 'Create an issue', inputSchema: { type: 'object', properties: {} } } }));

function mcpReply(method, params, rows, flow = 'device') {
  if (method === 'sessions.mcpServers') return rows;
  if (method === 'marketplace.setKeys' || method === 'market.keys') return { github: ['Authorization'] };
  if (method === 'settings.get') return { marketplace: { mcp: [keptServer(flow)], skills: [] } };
  if (method === 'market.mcpInsight') return [{ serverId: 'github', tools: [
    { name: 'read_issue', summary: 'Read issue details', bytes: 100, tags: ['read-only'], off: false }],
    agents: [{ agentId: 'codex', carry: 'full', tokens: 100 }] }];
  if (method === 'market.mcpInstances') return [{ id: 'instance1', sharing: 'session', sessionId: 's1', folder: '/app', running: true, startedAt: 1 }];
  if (method === 'market.mcpCalls') return { calls: [{ at: 1, serverId: 'github', sessionId: 's1', agentId: 'codex', tool: 'read_issue', ms: 10, bytes: 100, result: 'ok' }] };
  if (method === 'market.mcpLogs') return [{ instance: 'instance1', serverId: 'github', sessionId: 's1', folder: '/app', running: true, text: 'Connected to GitHub' }];
  if (method === 'market.connections') return { github: { state: 'connected', account: 'fixture-owner' } };
  if (method === 'market.mcpChecks') return { github: { state: 'connected', tools: 1 } };
  if (method === 'market.mcpToolChanges') return [{ serverId: 'github', guard: 'hold', added: toolDiffs.map(d => d.name), changed: [], removed: [], since: 1 }];
  if (method === 'market.mcpToolDiff') return toolDiffs;
  if (method === 'market.connect') return { kind: 'device', loginId: 'login1', userCode: 'ABCD-EFGH', verificationUri: 'https://github.example.test/device', expiresAt: Date.now() + 600000 };
  if (method === 'settings.update') return { marketplace: { mcp: params.patch.marketplace?.mcpEdit?.remove ? [] : [keptServer(flow)], skills: [] } };
  if (['sessions.mcpServer', 'market.checkMcp', 'market.acceptMcpTools', 'market.disconnect', 'market.mcpStop'].includes(method)) return {};
  if (method === 'sessions.contextBreakdown') return { total: 0, items: [] };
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
  test(`Z09 MCP Manage reaches the ${section} section for the selected server`, async () => {
    const { ui, calls } = await info([server()]);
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
  test(`Z09 MCP server detail ${operation} sends its supported operation`, async () => {
    const { ui, calls } = await info([server({ state: { state: operation === 'Sign in' ? 'needs-sign-in' : 'running', instances: 1 } })]);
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

test('Z09 MCP call record navigates back to the originating session', async () => {
  const { ui } = await info([server()]);
  await click(ui, 'Manage'); await click(ui, 'GitHub'); await click(ui, 'Calls'); await click(ui, 'Release app');
  visible(ui, 'Release app'); assert.ok(ui.find('More'));
});

test('Z09 failed server reload retains the previously displayed tools and state', async () => {
  let reads = 0;
  const { ui } = await info([server()], { async requestHost() {
    if (++reads === 1) return [server()];
    throw new Error('Host disconnected');
  } });
  await ui.instance.loadMcpServers(); ui.refresh();
  assert.equal(reads, 2);
  assert.deepEqual(ui.instance.mcpServers, parseSessionMcpServers([server()]));
  visible(ui, 'GitHub');
});

for (const trigger of ['metrics', 'idle', 'server event', 'list change']) {
  test(`Z09 ${trigger} refreshes the session MCP server data`, async () => {
    const { ui, calls, store } = await info([server()]);
    const before = calls.length;
    if (trigger === 'metrics' || trigger === 'idle') {
      if (trigger === 'idle') store.activeThread.status = 'ready';
      ui.instance.onMetricsChanged();
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(calls.slice(before).some(c => c[1] === 'sessions.mcpServers'));
    } else {
      const wire = new LiveSessions('h1', 'Desk');
      const update = wire.receive({ type: 'event', event: { type: trigger === 'server event' ? 'market.connectionChanged' : 'market.mcpToolsChanged', serverId: 'github', connection: { state: 'connected' } } });
      assert.ok(update && Object.keys(update).length > 0, 'MCP events must reach session detail refresh');
    }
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
