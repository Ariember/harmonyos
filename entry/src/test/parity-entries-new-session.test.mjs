import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { fixture, screen, visible, absent, click, change, settle, deferred, response, event, rawSession, human } from './parity/entries-fixture.mjs';
import { render } from './parity/arkui.mjs';

const config = [{ id: 'mode', category: 'mode', name: 'Mode', type: 'select', value: 'plan',
  choices: [{ value: 'plan', name: 'Plan' }, { value: 'edit', name: 'Edit' }] }];

function seed(t) {
  const f = fixture(t);
  f.addHost('H2'); f.store.closeSession(); f.calls.length = 0;
  f.store.selectedHostId = 'H';
  for (const [host, client] of f.clients) {
    f.store.receiveUpdate(host, response(client.wire, client.wire.listSessions(), [rawSession({ origin: 'user', createdAt: host === 'H' ? 100 : 50 })]));
  }
  f.replies.set('agents.list', () => [{ id: 'codex', name: 'Codex', state: 'ready', registered: true }]);
  f.replies.set('projects.list', (_request, host) => host === 'H'
    ? [{ path: '/mobile', name: 'mobile' }]
    : [{ path: '/remote/default', name: 'Default project' }, { path: '/remote/mobile', name: 'Remote mobile' }]);
  f.store.hostProjectsByHost = { H: [{ path: '/mobile', name: 'mobile' }], H2: [
    { path: '/remote/default', name: 'Default project' }, { path: '/remote/mobile', name: 'Remote mobile' }] };
  f.replies.set('sessions.prepare', (_request, host) => ({ ...rawSession({ id: `prepared-${host}` }), prepared: { config } }));
  f.replies.set('sessions.create', request => rawSession({ id: 'created', title: 'Created session',
    projectPath: request.params.projectPath ?? '', scratch: request.params.projectPath === null }));
  f.replies.set('sessions.open', request => ({ session: rawSession({ id: request.params.sessionId }), entries: [], seq: 0 }));
  f.replies.set('attachments.held', () => []);
  f.replies.set('market.community', () => ({ signedIn: true, items: [], yours: [], next: null, error: null }));
  return f;
}

async function child(t, root, type) {
  root.refresh();
  const node = root.nodes().find(node => node.type === type);
  assert.ok(node, `${type} reached from Index`);
  const ui = await screen(t, type, node.args[0]);
  if (type !== 'HostsView') ui.instance.aboutToAppear?.();
  await settle(); await settle(); ui.refresh();
  return ui;
}

function composeButton(root) {
  const tabs = root.nodes().find(node => node.type === 'HdsTabs');
  const builder = tabs?.attrs.barFloatingStyle?.miniBar?.miniBarBuilder;
  assert.equal(typeof builder, 'function', 'the shell registers its native compose mini-bar');
  return render('ComposeMiniBar', {}, { view: { build() { builder(); } } });
}

async function creation(t) {
  const f = seed(t);
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: 390 }, { shallow: true });
  await click(composeButton(root), 'New session');
  const ui = await child(t, root, 'NewSessionPage');
  change(ui, 'TextArea', 'First prompt'); ui.refresh();
  return { ...f, root, ui };
}

const entries = [
  { name: 'navigation', label: 'New session' },
  { name: 'search', component: 'GlobalSearchPage', route: 'search', label: 'New session' },
  { name: 'home empty', component: 'HomeSessionsTab', label: 'New session', empty: true },
  { name: 'home suggestion', component: 'HomeSessionsTab', label: 'Find and fix a failing test', empty: true, prompt: 'Find and fix a failing test' },
  { name: 'computer', component: 'HostsView', route: 'hosts', label: 'New session', host: 'H2' },
  { name: 'project', component: 'HostsView', route: 'hosts', label: 'New session', host: 'H2', project: '/remote/mobile' },
  { name: 'artifact empty', component: 'ArtifactsTabView', tab: 2, label: 'New session' },
  { name: 'artifact document', component: 'ArtifactsTabView', tab: 2, label: 'Document', prompt: 'Make a document artifact: ' },
  { name: 'artifact slides', component: 'ArtifactsTabView', tab: 2, label: 'Slides', prompt: 'Make a slide deck artifact: ' },
  { name: 'artifact web', component: 'ArtifactsTabView', tab: 2, label: 'Page', prompt: 'Make a web page artifact: ' },
  { name: 'artifact canvas', component: 'ArtifactsTabView', tab: 2, label: 'Canvas', prompt: 'Make a canvas artifact: ' },
  { name: 'market publishing', component: 'SearchMarketplace', route: 'market', host: 'H2', label: 'Ask an agent',
    prompt: 'Check the skill, plugin or MCP server in this project and publish it to the Kettu Marketplace.' },
];

for (const entry of entries) for (const width of [390, 1024]) test(`L11 ${entry.name} width=${width} passes source computer, project and exact prompt`, async t => {
  const f = seed(t);
  if (entry.empty) {
    for (const [host, client] of f.clients) f.store.receiveUpdate(host, response(client.wire, client.wire.listSessions(), []));
  }
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: width, overlayRoute: entry.route ?? 'none',
    currentTab: entry.tab ?? 0, marketHost: 'H2' }, { shallow: true });
  const source = entry.component ? await child(t, root, entry.component) : composeButton(root);
  if (entry.component === 'HostsView') {
    await click(source, 'Desktop H2');
    if (entry.project) await click(source, 'Remote mobile');
  }
  if (entry.component === 'SearchMarketplace') await click(source, 'Publish');
  if (entry.name.startsWith('artifact ') && entry.prompt) {
    visible(source, 'Ask an agent for one');
    const nodes = source.nodes();
    const heading = nodes.indexOf(source.find('Ask an agent for one'));
    const suggestion = nodes.slice(heading + 1).find(node => node.type === 'Text' && node.args[0] === entry.label);
    assert.ok(suggestion, `${entry.label} artifact suggestion below its heading`);
    await source.click(suggestion); await settle();
  } else await click(source, entry.label);
  const page = await child(t, root, 'NewSessionPage');
  const host = entry.host ?? 'H';
  const project = entry.project ?? (host === 'H' ? '/mobile' : '/remote/default');
  assert.equal(page.instance.hostId, host);
  visible(page, host === 'H' ? 'Desktop H' : 'Desktop H2');
  assert.equal(page.instance.prompt, entry.prompt ?? '');
  const prepare = f.rpc('sessions.prepare').at(-1);
  assert.ok(prepare, 'prefilled creation prepares the selected project');
  assert.equal(prepare.hostId, host); assert.equal(prepare.params.projectPath, project);
  assert.equal(f.rpc('sessions.create').length, 0, 'entering the form never starts a session');
});

test('L11 no-project group plus keeps normal defaults, explicit No project sends a scratch session', async t => {
  const f = seed(t);
  f.receive(response(f.wire, f.wire.listSessions(), [rawSession({ id: 'scratch', title: 'Scratch', projectPath: '', scratch: true })]));
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: 390 }, { shallow: true });
  const source = await child(t, root, 'HomeSessionsTab');
  await click(source, 'View options'); await click(source, 'Project');
  visible(source, 'No project');
  await click(source, 'New session');
  const page = await child(t, root, 'NewSessionPage');
  assert.equal(f.rpc('sessions.prepare').at(-1).params.projectPath, '/mobile', 'group plus leaves the form free to use its default project');
  await click(page, 'mobile'); await click(page, 'No project'); page.refresh();
  change(page, 'TextArea', 'Scratch prompt'); page.refresh();
  await click(page, 'Start session');
  assert.deepEqual(f.rpc('sessions.create').map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H', params: { agentId: 'codex', projectPath: null, options: { mode: 'plan' }, preparedId: 'prepared-H',
      prompt: [{ type: 'text', text: 'Scratch prompt' }] } }]);
  assert.equal(f.store.activeSessionId, 'H/created');
});

for (const outcome of ['success', 'failure']) test(`L13 prepared creation ${outcome} uses selected config and keeps editable failure state`, async t => {
  const f = await creation(t);
  assert.deepEqual(f.rpc('sessions.prepare')[0].params, { agentId: 'codex', projectPath: '/mobile' });
  await click(f.ui, 'Plan'); await click(f.ui, 'Edit'); f.ui.refresh();
  const receipt = deferred();
  f.replies.set('sessions.create', () => receipt.promise);
  await click(f.ui, 'Start session');
  await click(f.ui, 'Start session');
  assert.deepEqual(f.rpc('sessions.create').map(call => ({ host: call.hostId, params: call.params })),
    [{ host: 'H', params: { agentId: 'codex', projectPath: '/mobile', options: { mode: 'edit' }, preparedId: 'prepared-H',
      prompt: [{ type: 'text', text: 'First prompt' }] } }]);
  if (outcome === 'failure') receipt.reject(new Error('Create refused'));
  else receipt.resolve(rawSession({ id: 'created', title: 'Created session' }));
  await settle(); await settle(); f.ui.refresh(); f.root.refresh();
  if (outcome === 'failure') {
    visible(f.ui, f.ui.instance.strings.nsStartFailed); visible(f.ui, 'First prompt');
    assert.equal(f.store.activeSessionId, null);
    change(f.ui, 'TextArea', 'Revised prompt'); f.ui.refresh(); visible(f.ui, 'Revised prompt');
    assert.equal(f.rpc('sessions.create').length, 1);
  } else {
    assert.equal(f.store.activeSessionId, 'H/created');
    assert.ok(f.rpc('sessions.open').some(call => call.hostId === 'H' && call.params.sessionId === 'created'));
    assert.equal(f.rpc('sessions.discard').filter(call => call.params.sessionId === 'prepared-H').length, 0, 'the consumed prepared session is retained');
  }
});

for (const delivery of ['snapshot', 'patch']) test(`L13 first prompt is visible before the thread arrives and ${delivery} acknowledgement is deduplicated`, async t => {
  const f = await creation(t);
  const snapshot = deferred();
  f.replies.set('sessions.open', () => snapshot.promise);
  const summary = rawSession({ id: 'created', title: 'Created session' });
  const echo = human('first-host-message', 'First prompt', { device: { id: 'phone' }, at: Date.now() });
  t.after(() => snapshot.resolve({ session: summary, entries: [echo], seq: 0 }));
  await click(f.ui, 'Start session'); await settle(); await settle(); f.root.refresh();
  assert.equal(f.store.activeSessionId, 'H/created');
  assert.deepEqual(f.store.activeThread.entries.filter(entry => entry.kind === 'user').map(entry => entry.text), ['First prompt'], 'first prompt is present while sessions.open is still pending');
  const detail = await child(t, f.root, 'SessionDetailPage');
  visible(detail, 'First prompt');
  if (delivery === 'patch') {
    f.receive(event(f.wire, { type: 'session.patches', batch: { sessionId: 'created', seq: 1,
      patches: [{ op: 'entry.add', entry: echo }] } }));
  }
  snapshot.resolve({ session: summary, entries: delivery === 'snapshot' ? [echo] : [], seq: 0 });
  await settle(); await settle(); detail.refresh();
  assert.deepEqual(f.store.activeThread.entries.filter(entry => entry.kind === 'user').map(entry => ({ id: entry.id, text: entry.text })),
    [{ id: 'first-host-message', text: 'First prompt' }]);
  assert.equal(detail.texts().filter(text => text === 'First prompt').length, 1);
  assert.equal(f.rpc('sessions.create').length, 1);
});

for (const state of ['offline', 'no agent', 'blank', 'uploading', 'attachment ready']) test(`L14 create gate ${state} is enforced by the send control`, async t => {
  const f = await creation(t);
  if (state === 'offline') {
    f.store.hosts = f.store.hosts.map(host => ({ ...host, connection: 'offline', signal: 'offline' }));
    f.ui.instance.hosts = f.store.hosts;
    f.ui.instance.hostsChanged();
  }
  if (state === 'no agent') {
    f.replies.set('agents.list', () => []);
    await click(f.ui, 'Desktop H'); await click(f.ui, 'Desktop H2'); await settle();
  }
  if (state === 'blank' || state === 'attachment ready') change(f.ui, 'TextArea', '   ');
  if (state === 'uploading' || state === 'attachment ready') {
    const box = f.store.attachmentBox('new-session', 'H');
    box.putBack([{ key: 'proof', name: 'proof.txt', ...(state === 'attachment ready' ? {
      record: { id: 'attachment', name: 'proof.txt', mimeType: 'text/plain', path: '/proof.txt' },
    } : {}) }]);
    assert.equal(attachmentsReady(f.store.newTiles), state === 'attachment ready');
  }
  f.ui.refresh(); await click(f.ui, 'Start session'); await settle();
  assert.equal(f.rpc('sessions.create').length, state === 'attachment ready' ? 1 : 0);
  if (state === 'attachment ready') {
    assert.deepEqual(f.rpc('sessions.create')[0].params.prompt, [{ type: 'ref', ref: { kind: 'attachment',
      attachment: { id: 'attachment', name: 'proof.txt', mimeType: 'text/plain', path: '/proof.txt' } } }]);
    assert.equal(f.rpc('sessions.create')[0].hostId, 'H');
    assert.equal(f.rpc('attachments.delete').length, 0, 'uploaded reference is retained for the first message');
  }
});

for (const pendingPrepare of [false, true]) test(`L14 switching computer clears old prepared session and attachments, late reply=${pendingPrepare}`, async t => {
  const f = await creation(t);
  const old = deferred();
  if (pendingPrepare) {
    f.replies.set('sessions.prepare', (_request, host) => host === 'H' ? old.promise
      : { ...rawSession({ id: 'prepared-H2' }), prepared: { config } });
    await click(f.ui, 'mobile'); await click(f.ui, 'No project'); await settle();
  }
  f.store.attachmentBox('new-session', 'H').putBack([{ key: 'proof-H', name: 'H proof.txt',
    record: { id: 'attachment-H', name: 'H proof.txt', mimeType: 'text/plain', path: '/proof.txt' } }]);
  f.ui.refresh(); visible(f.ui, 'H proof.txt');
  await click(f.ui, 'Desktop H'); await click(f.ui, 'Desktop H2'); await settle(); await settle();
  if (pendingPrepare) {
    old.resolve({ ...rawSession({ id: 'late-prepared-H' }), prepared: { config } });
    await settle(); await settle();
  }
  f.ui.refresh(); absent(f.ui, 'H proof.txt');
  assert.equal(f.store.newTiles.some(tile => tile.record?.id === 'attachment-H'), false);
  await click(f.ui, 'Start session'); await settle();
  assert.equal(f.rpc('sessions.create').length, 1);
  const sent = f.rpc('sessions.create')[0];
  assert.equal(sent.hostId, 'H2'); assert.equal(sent.params.preparedId, 'prepared-H2');
  assert.deepEqual(sent.params.prompt, [{ type: 'text', text: 'First prompt' }]);
  assert.ok(f.rpc('sessions.discard').some(call => call.hostId === 'H' && call.params.sessionId === 'prepared-H'));
  if (pendingPrepare) assert.ok(f.rpc('sessions.discard').some(call => call.hostId === 'H' && call.params.sessionId === 'late-prepared-H'));
  assert.equal(f.rpc('sessions.discard').filter(call => call.hostId === 'H2' && call.params.sessionId === 'prepared-H').length, 0);
});
