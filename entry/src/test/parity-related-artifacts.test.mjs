import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { artifact, host, session, snapshot, storeFixture, eventStoreFixture, renderRelated, visible, click } from './parity/related-fixtures.mjs';
import { task, round } from './parity/related-workflow-fixtures.mjs';
import { nativeModules } from './parity/arkui.mjs';

const versions = [4, 3, 2, 1].map(version => ({ version, createdAt: version, size: 20, author: 's1', note: `Revision ${version}` }));
const content = version => ({ title: 'Release notes', version, html: '', type: { name: 'document' }, files: [{ path: 'document.md', type: 'text/markdown', size: 20 }] });
const markdown = version => `# Release notes\n\nRelease revision ${version}\n\nShared line`;

function artifactReply(method, params, arts) {
  if (method === 'artifacts.list') return arts;
  if (method === 'artifacts.read') {
    const kind = arts.find(a => a.id === params.id)?.kind ?? 'document';
    const version = params.version ?? 4;
    if (kind === 'document') return content(version);
    const path = kind === 'slides' ? 'slides.json' : 'canvas.json';
    return { title: 'Release notes', version, html: kind === 'page' ? '<h1>Release</h1>' : '',
      type: kind === 'page' ? undefined : { name: kind }, files: kind === 'page' ? [] : [
        { path, type: 'application/json', size: 100 }, { path: 'pages/first.html', type: 'text/html', size: 20 }, { path: 'pages/second.html', type: 'text/html', size: 20 } ] };
  }
  if (method === 'artifacts.file') {
    let source = markdown(params.version);
    if (params.path === 'slides.json') source = JSON.stringify({ slides: [{ title: 'Release', text: 'Ready' }] });
    if (params.path === 'canvas.json') source = JSON.stringify({ canvases: [{ id: 'board1', name: 'Board' }], pages: [
      { id: 'p1', name: 'Page 1', canvas: 'board1', file: 'pages/first.html', width: 800, height: 600 },
      { id: 'p2', name: 'Page 2', canvas: 'board1', file: 'pages/second.html', width: 800, height: 600 } ] });
    if (params.path.endsWith('.html')) source = '<h1>' + params.path + '</h1>';
    return new TextEncoder().encode(source);
  }
  if (method === 'artifacts.versions') return versions;
  if (method === 'artifacts.comments') return comments;
  if (method === 'artifacts.watch' || method === 'artifacts.unwatch') return {};
  if (method === 'host.info') return { sharing: true };
  if (method === 'sharing.status') return { kettu: { account: { email: 'owner@example.test' }, storage: { used: 100, limit: 10000 } }, published: [] };
  if (method === 'sessions.list') return [session];
  throw new Error(`Unexpected artifact RPC ${method}`);
}

async function library(arts = [artifact()], extra = {}) {
  const calls = [];
  const { store } = storeFixture({ artifacts: arts,
    sessions: [{ ...session, id: 'h1/s1', hostId: 'h1' }],
    async readArtifact(art) { return this.requestHost(art.hostId, 'artifacts.read', { id: art.id, version: art.version }); },
    async readArtifactFile(art, path) { return this.requestHost(art.hostId, 'artifacts.file', { id: art.id, version: art.version, path }); },
    ...extra,
    async requestHost(h, method, params = {}) {
      calls.push([h, method, params]);
      return extra.requestHost ? extra.requestHost(h, method, params) : artifactReply(method, params, arts);
    },
  });
  const ui = await renderRelated('ArtifactsTabView', { store }, { shallow: true });
  return { store, calls, ui };
}

async function viewer(extra = {}) {
  const result = await library([artifact()], extra);
  await click(result.ui, 'Release notes');
  return result;
}

class ResourceResponse {
  setResponseHeader(value) { this.headers = value; }
  setResponseEncoding(value) { this.encoding = value; }
  setResponseCode(value) { this.code = value; }
  setReasonMessage(value) { this.reason = value; }
  setResponseMimeType(value) { this.type = value; }
  setResponseData(value) { this.data = value; }
  setResponseIsReady(value) { this.ready = value; }
}

// This server owns its records. Tests change them before emitting a real host event;
// only production RPC/event handling can update the store or the visible viewer.
async function liveLibrary(t, { arts = [artifact({ kind: 'page' })], requestHost } = {}) {
  const records = new Map(arts.map(art => [`${art.hostId}/${art.id}`, { ...art }]));
  const reloads = [];
  const native = nativeModules({ WebResourceResponse: ResourceResponse,
    webview: { WebviewController: class {
      refresh() { reloads.push(this); }
      loadUrl() { reloads.push(this); }
      loadData() { reloads.push(this); }
    } },
  });
  const f = eventStoreFixture(t, {
    hosts: [{ ...host }, { ...host, id: 'h2', name: 'Other desk' }],
    async requestHost(hostId, method, params) {
      if (requestHost && method === 'artifacts.consent') return requestHost(hostId, method, params);
      const art = records.get(`${hostId}/${params.id}`);
      const version = params.version ?? art?.version;
      const marker = `${hostId}/${params.id}/revision-${version}`;
      if (method === 'artifacts.list') return params.deleted ? [] : [...records.values()]
        .filter(row => row.hostId === hostId).map(row => ({ ...row, type: row.kind, canvas: row.kind === 'canvas' }));
      if (method === 'artifacts.read') {
        assert.ok(art, `Unexpected artifact ${hostId}/${params.id}`);
        if (art.kind === 'page') return { title: art.title, version, html: `<h1>${marker}</h1>`, files: [] };
        const path = art.kind === 'document' ? 'document.md' : `${art.kind}.json`;
        return { title: art.title, version, html: '', type: { name: art.kind },
          files: [{ path, type: art.kind === 'document' ? 'text/markdown' : 'application/json' }] };
      }
      if (method === 'artifacts.file') {
        let source = `# ${marker}`;
        if (params.path === 'slides.json') source = JSON.stringify({ title: marker, slides: [{ title: marker, text: marker }] });
        if (params.path === 'canvas.json') source = JSON.stringify({ canvases: [{ id: 'board', name: marker }],
          pages: [{ id: 'page', name: marker, canvas: 'board', file: 'page.html', width: 800, height: 600 }] });
        if (params.path.endsWith('.html')) source = `<h1>${marker}</h1>`;
        return { bytes: Buffer.from(source).toString('base64') };
      }
      if (method === 'artifacts.versions') return versions;
      if (method === 'artifacts.comments') return [];
      if (method === 'artifacts.watch' || method === 'artifacts.unwatch') return {};
      if (method === 'host.info') return { sharing: false };
      if (method === 'sharing.status') return { published: [] };
      throw new Error(`Unexpected artifact RPC ${method}`);
    },
  });
  f.store.showArtifactLibrary(true);
  await f.settle();
  const mounted = new Set();
  const activate = async ui => {
    for (const instance of new Set([ui.instance, ...ui.nodes().map(node => node.instance)])) {
      if (mounted.has(instance)) continue;
      mounted.add(instance);
      await instance.aboutToAppear?.();
    }
    for (const node of ui.nodes()) {
      if (node.attrs.onVisibleAreaChange && node.instance.detail) node.attrs.onVisibleAreaChange[1](true, 1);
    }
    await f.settle();
    ui.refresh();
  };
  t.after(() => {
    for (const instance of mounted) instance.aboutToDisappear?.();
    f.store.showArtifactLibrary(false);
  });
  return { ...f, records, reloads,
    async open(hostId = 'h1', id = 'art1') {
      const ui = await renderRelated('ArtifactsTabView', { store: f.store }, {
        view: new (native.load('pages/ArtifactsTabView.ets').ArtifactsTabView.View)(),
      });
      await activate(ui);
      await click(ui, records.get(`${hostId}/${id}`).title);
      await activate(ui);
      return ui;
    },
  };
}

function renderedArtifact(ui) {
  ui.refresh();
  const web = ui.nodes().find(node => node.type === 'Web' && node.instance.detail);
  assert.ok(web, 'The opened artifact must reach the visible Web renderer');
  const response = web.attrs.onInterceptRequest({ request: { getRequestUrl: () => web.args[0].src } });
  assert.equal(response.code, 200);
  return { web, html: response.data };
}

test('Related event transport delivers delayed receipts and errors to their source host', async t => {
  const f = eventStoreFixture(t, { hosts: [{ ...host }, { ...host, id: 'h2', name: 'Other desk' }],
    requestHost: async () => undefined });
  const first = f.store.requestHost('h1', 'artifacts.consent', { requestId: 'consent1', allow: true });
  const second = f.store.requestHost('h2', 'artifacts.consent', { requestId: 'consent1', allow: false });
  const failed = assert.rejects(first, error => error.code === 'timeout' && error.message === 'Host reply timed out');
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].id, f.requests[1].id, 'Both connections deliberately use the same wire request ID');
  f.reply('h2', f.requests[1].id, { saved: false });
  assert.deepEqual(await second, { saved: false });
  f.fail('h1', f.requests[0].id, 'timeout', 'Host reply timed out');
  await failed;
  assert.deepEqual(f.calls, [
    ['h1', 'artifacts.consent', { requestId: 'consent1', allow: true }],
    ['h2', 'artifacts.consent', { requestId: 'consent1', allow: false }],
  ]);
});

async function artifactCard(extra = {}, storeExtra = {}) {
  const parsed = snapshot([{ id: 'entry1', kind: 'artifact', timestamp: 1, artifactId: 'art1',
    title: 'Release notes', action: 'updated', version: 2, writes: 3, ...extra }]);
  const { store, calls } = storeFixture({ artifacts: [artifact()], ...storeExtra });
  const ui = await renderRelated('ThreadEntryView', { store, row: parsed.rows[0] });
  return { ...parsed, store, calls, ui };
}

for (const action of ['created', 'updated']) {
  test(`J01 ${action} artifact conversation card renders title/version and opens the viewer`, async () => {
    const { ui } = await artifactCard({ action });
    visible(ui, 'Release notes'); visible(ui, '2');
    await click(ui, 'Release notes');
    assert.ok(ui.nodes().some(n => n.type === 'ArtifactPreview'), 'Card must open the artifact viewer');
  });
}

test('J01 conversation card long press reaches version history', async () => {
  const { ui } = await artifactCard();
  ui.longPress('Release notes');
  await click(ui, 'Version history');
  assert.ok(ui.find('v2'));
});

test('J01 soft-deleted conversation artifact can be restored', async () => {
  const calls = [];
  const deleted = artifact();
  const { ui } = await artifactCard({}, { artifacts: [], deletedArtifacts: [deleted], async changeArtifact(...args) { calls.push(args); } });
  await click(ui, 'Restore');
  assert.equal(calls.length, 1); assert.equal(calls[0][0].id, 'art1'); assert.equal(calls[0][1], 'undelete');
});

for (const destination of ['Artifacts', 'Board']) {
  test(`J02 session panel opens ${destination} with project/session scope`, async () => {
    const { store } = storeFixture({ artifacts: [artifact(), artifact({ id: 'art2', sessionId: 's2', title: 'Same project' }),
      artifact({ id: 'art3', project: '/other', title: 'Other project' })] });
    const ui = await renderRelated('SessionDetailPage', { store, hideComposer: true });
    await click(ui, 'More'); await click(ui, destination);
    visible(ui, 'Release notes'); assert.equal(ui.find('Other project'), undefined);
    if (destination === 'Board') assert.equal(ui.find('Same project'), undefined);
    else { visible(ui, 'Same project'); visible(ui, '1'); }
  });
}

for (const [kind, path] of [['page', null], ['document', 'document.md'], ['slides', 'slides.json'], ['canvas', 'canvas.json']]) {
  test(`J03 ${kind} preview reads actual content from the selected artifact version`, async () => {
    const reads = [];
    const files = path ? [{ path, type: 'text/plain' }] : [];
    const source = kind === 'document' ? '# Release notes' : kind === 'slides'
      ? JSON.stringify({ title: 'Release notes', slides: [{ title: 'Release', text: 'Ready' }] })
      : JSON.stringify({ pages: [{ id: 'p1', name: 'Release', file: 'pages/release.html', width: 800, height: 600 }] });
    const { store } = storeFixture({
      async readArtifact(art) { reads.push(['read', art.id, art.version]); return { html: '<h1>Release</h1>', files }; },
      async readArtifactFile(art, file) { reads.push(['file', art.id, art.version, file]); return new TextEncoder().encode(source); },
    });
    const ui = await renderRelated('ArtifactPreview', { store, art: artifact({ kind }), detail: true });
    await ui.instance.load();
    assert.equal(ui.instance.failed, false);
    assert.deepEqual(reads, [['read', 'art1', 4], ...(path ? [['file', 'art1', 4, path]] : [])]);
    assert.ok(ui.instance.html.length > 0);
    if (kind === 'page') assert.equal(ui.instance.html, '<h1>Release</h1>');
  });
}

for (const kind of ['page', 'document', 'slides', 'canvas']) {
  for (const pinned of [false, true]) {
    test(`J03 ${kind} version event ${pinned ? 'preserves selected v2' : 'refreshes latest to v5'} in the visible renderer`, async t => {
      const f = await liveLibrary(t, { arts: [artifact({ kind })] });
      const ui = await f.open();
      assert.ok(renderedArtifact(ui).html.includes('h1/art1/revision-4'));
      if (pinned) {
        await click(ui, 'Version history'); await click(ui, 'v2');
        await f.settle();
        assert.ok(renderedArtifact(ui).html.includes('h1/art1/revision-2'));
      }
      const before = f.calls.length;
      f.records.get('h1/art1').version = 5;
      await f.emit('h1', { type: 'artifacts.version', id: 'art1', version: 5 });
      assert.ok(renderedArtifact(ui).html.includes(`h1/art1/revision-${pinned ? 2 : 5}`),
        'The emitted version event must update the displayed content while preserving an explicitly selected version');
      const reads = f.calls.slice(before).filter(call => ['artifacts.read', 'artifacts.file'].includes(call[1]));
      if (pinned) assert.equal(reads.length, 0, 'A new head must preserve the selected older content');
      else assert.ok(reads.some(([source, method, params]) => source === 'h1' && method === 'artifacts.read' &&
        params.id === 'art1' && (params.version === undefined || params.version === 5)), 'Read the announced version from its host');
    });
  }
}

for (const [otherHost, otherId] of [['h2', 'art1'], ['h1', 'art2']]) {
  test(`J03 version events isolate the visible h1/art1 from ${otherHost}/${otherId}`, async t => {
    const f = await liveLibrary(t, { arts: [artifact({ kind: 'page' }),
      artifact({ hostId: otherHost, id: otherId, kind: 'page', title: 'Other artifact' })] });
    const ui = await f.open();
    const other = await f.open(otherHost, otherId);
    const before = f.calls.length;
    f.records.get('h1/art1').version = 5;
    await f.emit('h1', { type: 'artifacts.version', id: 'art1', version: 5 });
    assert.ok(renderedArtifact(other).html.includes(`${otherHost}/${otherId}/revision-4`));
    assert.equal(f.calls.slice(before).filter(([source, method, params]) =>
      source === otherHost && method === 'artifacts.read' && params.id === otherId).length, 0);
    assert.ok(renderedArtifact(ui).html.includes('h1/art1/revision-5'), 'The matching visible viewer must consume its event');
  });
}

test('J03 artifacts.changed reaches the mounted library and rereads only the emitting host', async t => {
  const f = await liveLibrary(t, { arts: [artifact({ kind: 'page' }),
    artifact({ hostId: 'h2', kind: 'page', title: 'Other host artifact' })] });
  const ui = await renderRelated('ArtifactsTabView', { store: f.store }, { shallow: true });
  ui.instance.aboutToAppear();
  t.after(() => ui.instance.aboutToDisappear?.());
  visible(ui, 'Release notes'); visible(ui, 'Other host artifact');
  const before = f.calls.length;
  f.records.get('h1/art1').title = 'Updated release notes';
  await f.emit('h1', { type: 'artifacts.changed' });
  visible(ui, 'Updated release notes'); visible(ui, 'Other host artifact');
  assert.equal(ui.find('Release notes'), undefined);
  assert.deepEqual(f.calls.slice(before).filter(call => call[1] === 'artifacts.list'), [
    ['h1', 'artifacts.list', {}], ['h1', 'artifacts.list', { deleted: true }],
  ]);
});

test('J04 version history selects v2 and restore submits current baseVersion v4', async () => {
  const calls = [];
  const { ui } = await viewer({ async requestHost(hostId, method, params) {
    calls.push([hostId, method, params]);
    if (method === 'artifacts.versions') return [{ version: 4, createdAt: 4, size: 10 }, { version: 2, createdAt: 2, size: 10 }];
    if (method === 'artifacts.restoreVersion') return { version: 5 };
    return artifactReply(method, params, [artifact()]);
  } });
  await click(ui, 'Version history'); await click(ui, 'v2'); await click(ui, 'Restore this version');
  assert.ok(calls.some(c => c[1] === 'artifacts.restoreVersion' && c[2].id === 'art1' && c[2].version === 2 && c[2].baseVersion === 4));
});

const comments = [
  { id: 'c1', anchor: { path: 'index.html', version: 2, page: null, offset: null, tag: null, text: '', missing: false }, comments: [{ author: { person: 'Owner' }, body: 'Fix date', createdAt: 1 }] },
  { id: 'c2', anchor: { path: 'index.html', version: 2, page: null, offset: null, tag: null, text: '', missing: false }, comments: [{ author: { person: 'Owner' }, body: 'Add migration', createdAt: 2 }] },
  { id: 'c3', anchor: { path: 'index.html', version: 2, page: null, offset: null, tag: null, text: '', missing: false }, comments: [{ author: { person: 'Owner' }, body: 'Resolved issue', createdAt: 3 }], resolvedAt: 4 },
];

for (const [label, method, fields] of [
  ['Add comment', 'artifacts.comment', { body: 'Fix date' }], ['Reply', 'artifacts.reply', { threadId: 'c1', body: 'Fix date' }],
  ['Mark resolved', 'artifacts.resolve', { threadId: 'c1', resolved: true }], ['Reopen', 'artifacts.resolve', { threadId: 'c3', resolved: false }],
]) {
  test(`J05 ${label} mutates the correct comment thread and version anchor`, async () => {
    const calls = [];
    const { ui } = await viewer({ async requestHost(hostId, name, params) { calls.push([hostId, name, params]); if (name === 'artifacts.comments') return comments;
      if (['artifacts.comment', 'artifacts.reply', 'artifacts.resolve'].includes(name)) return { ...comments[0], id: params.threadId ?? 'c4' };
      return artifactReply(name, params, [artifact()]); } });
    await click(ui, 'Comments');
    if (label === 'Reopen') await click(ui, 'Show 1 resolved');
    if (label !== 'Add comment') await click(ui, label);
    if ('body' in fields) {
      const editor = ui.nodes().find(n => n.type === 'TextArea' || n.type === 'TextInput'); assert.ok(editor);
      editor.attrs.onChange(fields.body); ui.refresh();
      const submit = ui.nodes().filter(n => n.attrs.accessibilityText === (label === 'Reply' ? 'Reply' : 'Comment')).at(-1);
      assert.ok(submit); await ui.click(submit); await new Promise(resolve => setImmediate(resolve));
    }
    const mutation = calls.find(c => c[1] === method); assert.ok(mutation);
    assert.equal(mutation[2].id, 'art1');
    for (const [key, value] of Object.entries(fields)) assert.equal(mutation[2][key], value);
    if (method === 'artifacts.comment') { assert.equal(mutation[2].anchor.version, 4); assert.ok(mutation[2].anchor.page || mutation[2].anchor.path); }
  });
}

test('J05 comment panel separates sent/open threads from expandable resolved threads', async () => {
  const { ui } = await viewer({ async requestHost(_h, method, params) { return method === 'artifacts.comments' ? comments.map((c, i) => i === 0 ? { ...c, sentAt: 3, sentTo: 's1' } : c) : artifactReply(method, params, [artifact()]); } });
  await click(ui, 'Comments'); visible(ui, 'Fix date'); visible(ui, 'Sent'); assert.equal(ui.find('Resolved issue'), undefined);
  await click(ui, 'Show 1 resolved'); visible(ui, 'Resolved issue');
});

for (const source of ['editor', 'author', 'selected session']) {
  test(`J06 comment dispatch prioritizes ${source} and queues one message before marking sent`, async () => {
    const calls = [];
    const chosen = source === 'editor' ? 'editing' : source === 'author' ? 's1' : 'other';
    const summaries = [
      { ...session, id: 'other', title: 'Other eligible session', origin: 'user', updatedAt: 300 },
      { ...session, id: 's1', title: 'Artifact author', origin: 'user', updatedAt: 100 },
      { ...session, id: 'editing', title: 'Current editor', origin: 'user', updatedAt: 200 },
      { ...session, id: 'wrong-project', title: 'Wrong project', projectPath: '/other', origin: 'user' },
      { ...session, id: 'archived', title: 'Archived session', origin: 'user', archivedAt: 20 },
      { ...session, id: 'child', title: 'Child session', origin: 'user', parentId: 's1' },
      { ...session, id: 'bot-main', title: 'Bot main session', origin: 'bot_main' },
      { ...session, id: 'step', title: 'Task step', origin: 'task' },
    ];
    const arts = [artifact({ editing: source === 'author' ? [] : ['editing'] })];
    const { ui } = await viewer({ artifacts: arts,
      sessions: summaries.map(s => ({ ...s, id: 'h1/' + s.id, hostId: 'h1' })),
      async requestHost(h, method, params) {
        calls.push([h, method, params]);
        if (method === 'sessions.list') return summaries;
        if (method === 'sessions.queue') return { itemId: 'queued1' };
        if (method === 'artifacts.markSent') return {};
        return artifactReply(method, params, arts);
      },
    });
    await click(ui, 'Comments');
    visible(ui, source === 'author' ? 'Artifact author' : 'Current editor');
    await click(ui, 'Session');
    for (const title of ['Wrong project', 'Archived session', 'Child session', 'Bot main session', 'Task step']) assert.equal(ui.find(title), undefined);
    for (const title of ['Other eligible session', 'Artifact author', 'Current editor']) assert.ok(ui.find(title));
    await click(ui, source === 'selected session' ? 'Other eligible session' : source === 'editor' ? 'Current editor' : 'Artifact author');
    await click(ui, 'Send');
    const queued = calls.filter(c => c[1] === 'sessions.queue');
    assert.equal(queued.length, 1); assert.equal(queued[0][2].sessionId, chosen);
    assert.equal(queued[0][2].content.length, 1); assert.equal(queued[0][2].content[0].type, 'text');
    const text = queued[0][2].content[0].text;
    for (const body of ['Release notes', 'Fix date', 'Add migration']) assert.ok(text.includes(body));
    assert.ok(!text.includes('Resolved issue'));
    assert.deepEqual(calls.find(c => c[1] === 'artifacts.markSent')?.[2], { id: 'art1', threadIds: ['c1', 'c2'], sessionId: chosen });
    assert.ok(calls.findIndex(c => c[1] === 'sessions.queue') < calls.findIndex(c => c[1] === 'artifacts.markSent'));
  });
}

async function roundDocument(version, source) {
  const calls = [];
  const view = task({ needsYou: true, needs: [{ kind: 'review', stepId: 'build', roundId: 'round1' }],
    rounds: [round({ state: 'reviewing', outcome: 'ready', document: { artifactId: 'art1', version, title: 'Release notes' } })] });
  const delivery = { id: 'd1', kind: 'task_delivery', timestamp: 1, taskId: 'task1', title: 'Release app', status: 'done', steps: 1, durationMs: 1000,
    deliverables: [{ kind: 'document', artifactId: 'art1', version, title: 'Release notes' }] };
  const parsed = snapshot(source === 'delivery block' ? [delivery] : [], { session: { ...session,
    ...(source === 'delivery block' ? {} : { origin: 'task', task: { taskId: 'task1', stepId: 'build', roundId: 'round1' } }) } });
  const { store } = storeFixture({ artifacts: [artifact()], activeThread: parsed.thread, conversation: parsed.rows,
    activeSummary: { ...session, id: 'h1/s1', hostId: 'h1', origin: source === 'delivery block' ? 'user' : 'task',
      task: source === 'delivery block' ? undefined : { taskId: 'task1', stepId: 'build', roundId: 'round1' } },
    async requestHost(h, method, params) {
      calls.push([h, method, params]);
      if (method === 'tasks.get') return view;
      if (method === 'tasks.sessions') return [{ ...session, id: 'step1' }];
      return artifactReply(method, params, [artifact()]);
    },
    async readArtifact(art) { return this.requestHost('h1', 'artifacts.read', { id: art.id, version: art.version }); },
    async readArtifactFile(art, path) { return this.requestHost('h1', 'artifacts.file', { id: art.id, version: art.version, path }); },
  });
  const ui = await renderRelated('SessionDetailPage', { store, hideComposer: true });
  if (source !== 'delivery block') await click(ui, 'Open task');
  await click(ui, 'Release notes');
  return { ui, calls };
}

for (const version of [2, 4]) {
  test(`J07 round document v${version} reads v${version - 1} for comparison and exposes review`, async () => {
    const { ui, calls } = await roundDocument(version, 'round review');
    assert.ok(calls.some(c => c[1] === 'artifacts.file' && c[2].version === version && c[2].path === 'document.md'));
    await click(ui, `Compare with version ${version - 1}`);
    assert.ok(calls.some(c => c[1] === 'artifacts.file' && c[2].version === version - 1));
    visible(ui, `Release revision ${version}`); visible(ui, `Release revision ${version - 1}`);
    await click(ui, 'Close');
    assert.ok(ui.find('Approve, go to Verify')); assert.ok(ui.find('Send back')); assert.ok(ui.find('Add a note'));
  });
}

for (const [source, expected] of [['delivery block', 4], ['round review', 2]]) {
  test(`J08 ${source} opens v${expected} when delivery is v2 and head is v4`, async () => {
    const { ui, calls } = await roundDocument(2, source);
    assert.ok(calls.some(c => c[1] === 'artifacts.read' && (c[2].version ?? 4) === expected));
    assert.ok(calls.some(c => c[1] === 'artifacts.file' && c[2].version === expected));
    if (source === 'round review') {
      await click(ui, 'Compare with version 1');
      assert.ok(calls.some(c => c[1] === 'artifacts.file' && c[2].version === 1));
    }
  });
}

for (const mode of ['permanently deleted', 'restore denied']) {
  test(`J09 artifact ${mode} preserves an accurate recoverability state`, async () => {
    const { ui, store } = await artifactCard({}, { artifacts: [], deletedArtifacts: mode === 'restore denied' ? [artifact()] : [],
      async changeArtifact() { throw new Error('Restore denied by host'); } });
    if (mode === 'permanently deleted') { visible(ui, 'Permanently deleted'); assert.equal(ui.find('Restore'), undefined); }
    else { await click(ui, 'Restore'); visible(ui, 'Restore denied by host'); assert.equal(store.deletedArtifacts.length, 1); assert.ok(ui.find('Restore')); }
  });
}

for (const failure of ['no eligible session', 'queue rejected']) {
  test(`J10 ${failure} leaves unresolved comments unsent`, async () => {
    const calls = [];
    const { ui } = await viewer({ async requestHost(h, method, params) {
      calls.push([h, method, params]);
      if (method === 'artifacts.comments') return comments;
      if (method === 'sessions.list') return failure === 'no eligible session' ? [] : [{ id: 's1', projectPath: '/app', origin: 'user' }];
      if (method === 'sessions.queue') throw new Error('Queue rejected');
      return artifactReply(method, params, [artifact()]);
    } });
    await click(ui, 'Comments');
    if (failure === 'queue rejected') await click(ui, 'Send');
    else assert.equal(ui.find('Send'), undefined);
    assert.equal(calls.filter(c => c[1] === 'artifacts.markSent').length, 0);
    if (failure === 'queue rejected') visible(ui, 'Queue rejected');
    visible(ui, 'Fix date');
  });
}

for (const [filter, value, expected] of [
  ['kind', 'document', ['Alpha']], ['agents', ['claude'], ['Beta']], ['projects', ['h1\n/docs'], ['Gamma']],
  ['sortOrder', 'name', ['Alpha', 'Beta', 'Gamma']], ['sortOrder', 'updated', ['Beta', 'Gamma', 'Alpha']],
]) {
  test(`Z01 artifact ${filter}=${value} changes visible production rows`, async () => {
    const arts = [artifact({ id: 'a', title: 'Alpha', updatedAt: 1 }), artifact({ id: 'b', title: 'Beta', kind: 'page', sessionId: 's2', updatedAt: 3 }),
      artifact({ id: 'c', title: 'Gamma', kind: 'canvas', project: '/docs', updatedAt: 2 })];
    const { ui } = await library(arts, { findSession: id => ({ agentId: id === 'h1/s2' ? 'claude' : 'codex' }) });
    ui.instance[filter] = value; ui.refresh();
    assert.deepEqual(ui.texts().filter(t => ['Alpha', 'Beta', 'Gamma'].includes(t)), expected);
  });
}

test('Z01 artifact search filters by the entered title', async () => {
  const { ui } = await library([artifact(), artifact({ id: 'other', title: 'Build report' })]);
  const search = ui.nodes().find(n => n.type === 'Search' || (n.type === 'TextInput' && n.args[0]?.placeholder?.includes('Search')));
  assert.ok(search, 'Artifact library must expose search');
  search.attrs.onChange('Release'); ui.refresh();
  visible(ui, 'Release notes'); assert.equal(ui.find('Build report'), undefined);
});

for (const [action, method] of [['Rename', 'rename'], ['Move to recently deleted', 'delete'], ['Restore', 'undelete']]) {
  test(`Z01 artifact menu ${action} forwards the selected artifact and edited title`, async () => {
    const sent = [];
    const { ui } = await library([artifact()], { deletedArtifacts: [artifact()], async changeArtifact(...args) { sent.push(args); } });
    if (method === 'undelete') { ui.instance.deleted = true; ui.refresh(); }
    ui.longPress('Release notes'); await click(ui, action);
    if (method === 'rename') {
      const field = ui.nodes().find(n => n.type === 'TextInput'); assert.ok(field);
      field.attrs.onChange('  New title  '); ui.refresh(); await click(ui, 'Save');
    }
    assert.equal(sent.length, 1); assert.equal(sent[0][0].id, 'art1'); assert.equal(sent[0][1], method);
    if (method === 'rename') assert.equal(sent[0][2], 'New title');
  });
}

test('Z01 source navigation and artifacts.changed refresh are reachable from the session library', async () => {
  const { ui } = await library(); ui.longPress('Release notes'); await click(ui, 'Go to session');
  const wire = new LiveSessions('h1', 'Desk');
  assert.equal(wire.receive({ type: 'event', event: { type: 'artifacts.changed' } }).artifactsChanged, true);
});

for (const [kind, label, format] of [
  ['document', 'Export as Word…', 'docx'], ['document', 'Export as Markdown…', 'md'],
  ['slides', 'Export as PowerPoint…', 'pptx'], ['page', 'Export as PDF…', 'pdf'],
  ['canvas', 'Export as PDF…', 'pdf'], ['canvas', 'Save as PNG…', 'png'],
]) {
  test(`Z02 ${kind} exports ${format} using the displayed v2`, async () => {
    const { ui, calls } = await library([artifact({ kind, version: 2 })], { async requestHost(_h, method, params) {
      if (method === 'artifacts.export') return { title: 'Release notes', files: [{ path: 'release.' + format, bytes: 'Zml4dHVyZQ==' }] };
      if (method === 'artifacts.printPdf') return 'JVBERi0xLjQ=';
      return artifactReply(method, params, [artifact({ kind, version: 2 })]);
    } });
    await click(ui, 'Release notes'); await click(ui, 'More');
    const before = calls.length; await click(ui, label);
    if (['docx', 'md', 'pptx'].includes(format)) {
      assert.deepEqual(calls.slice(before).find(c => c[1] === 'artifacts.export')?.[2], { id: 'art1', version: 2, format });
    } else {
      assert.ok(calls.slice(before).some(c => ['artifacts.read', 'artifacts.printPdf', 'artifacts.file'].includes(c[1]) && c[2].id === 'art1' && c[2].version === 2), 'Rendering the export must read the displayed version');
    }
  });
}

test('Z02 recycle-bin artifact context menu only offers Restore', async () => {
  const { ui } = await library([], { deletedArtifacts: [artifact()] });
  ui.instance.deleted = true; ui.refresh(); ui.longPress('Release notes');
  assert.deepEqual(ui.nodes().filter(n => n.type === 'MenuItem').map(n => n.args[0].content), ['Restore']);
});

for (const [kind, action] of [['page', 'Desktop view'], ['canvas', 'Page 2'], ['canvas', 'Next page'], ['canvas', 'Previous page'], ['canvas', 'Focus the page'], ['canvas', 'Zoom'], ['canvas', 'Board']]) {
  test(`Z03 ${kind} viewer supports ${action} on the selected view`, async () => {
    const { ui } = await library([artifact({ kind })]);
    await click(ui, 'Release notes');
    if (action === 'Desktop view') await click(ui, 'More');
    if (action === 'Previous page') await click(ui, 'Next page');
    await click(ui, action);
    if (action === 'Zoom') { await click(ui, '100%'); visible(ui, '100%'); }
    else if (action === 'Focus the page') assert.ok(ui.find('Back to the canvas'));
    else if (action === 'Previous page') visible(ui, 'Page 1');
    else if (action === 'Next page' || action === 'Page 2') visible(ui, 'Page 2');
    else visible(ui, action === 'Board' ? 'Board' : 'Release notes');
  });
}

for (const [failure, expected] of [
  ['unsupported', "This Kettu can't show it yet"], ['unreadable', 'This content could not be read'],
  ['not_found', 'It is no longer on the host'], ['terminated', 'The page stopped'],
]) {
  test(`Z03 viewer reports ${failure} from its actual content or renderer failure`, async () => {
    const { store } = storeFixture({
      async readArtifact() {
        if (failure === 'not_found') throw Object.assign(new Error('Missing artifact'), { code: 'not_found' });
        return { title: 'Release notes', version: 4, html: '<h1>Release</h1>',
          type: failure === 'unsupported' ? { name: 'future-format' } : failure === 'unreadable' ? { name: 'slides' } : undefined,
          files: failure === 'unreadable' ? [{ path: 'slides.json', type: 'application/json' }] : [] };
      },
      async readArtifactFile() { return new TextEncoder().encode('{invalid json'); },
    });
    const ui = await renderRelated('ArtifactPreview', { store, art: artifact({ kind: failure === 'unreadable' ? 'slides' : 'page' }), detail: true });
    ui.instance.visible = true; await ui.instance.load(); ui.refresh();
    if (failure === 'terminated') {
      const web = ui.nodes().find(n => n.type === 'Web'); assert.ok(web);
      assert.equal(typeof web.attrs.onRenderExited, 'function', 'A terminated web renderer needs a recovery callback');
      web.attrs.onRenderExited({ renderExitReason: 1 }); ui.refresh();
    }
    visible(ui, expected);
    if (failure === 'not_found') assert.ok(ui.find('Retry'));
    if (failure === 'terminated') assert.ok(ui.find('Reload'));
  });
}

for (const path of ['../secret', '%2e%2e/secret', 'assets/../secret', 'assets%2f..%2fsecret', 'assets\\secret', 'assets//img.png', '%ZZ']) {
  test(`Z04 artifact resource boundary rejects ${path}`, async () => {
    const { store } = storeFixture();
    const ui = await renderRelated('ArtifactPreview', { store, art: artifact() });
    ui.instance.files = [{ path: 'assets/img.png', type: 'image/png' }, { path: '../secret', type: 'text/plain' }];
    assert.equal(ui.instance.fileFor(ui.instance.root + path), undefined);
  });
}

test('Z04 artifact resources accept only listed same-origin paths and block external navigation', async () => {
  const { store } = storeFixture();
  const ui = await renderRelated('ArtifactPreview', { store, art: artifact(), detail: true });
  const file = { path: 'assets/img.png', type: 'image/png' };
  Object.assign(ui.instance, { files: [file], visible: true, html: '<h1>Release</h1>' }); ui.refresh();
  assert.equal(ui.instance.fileFor(ui.instance.root + 'assets/img.png?v=4'), file);
  assert.equal(ui.instance.fileFor('https://other.test/assets/img.png'), undefined);
  const web = ui.nodes().find(n => n.type === 'Web'); assert.ok(web);
  assert.equal(web.attrs.onLoadIntercept({ data: { getRequestUrl: () => 'https://other.test', isMainFrame: () => true } }), true);
});

const consentAsk = (extra = {}) => ({ requestId: 'consent1', artifactId: 'art1',
  title: 'Read project files', project: '/app', capability: 'files', ...extra });
const hasConsent = (ui, title = 'Read project files') => {
  ui.refresh();
  return ui.texts().some(text => text.includes(title));
};

for (const allow of [false, true]) {
  for (const result of ['accepted', 'already settled', 'offline', 'timeout']) {
    test(`Z04 visible runtime consent allow=${allow} result=${result} preserves host/request and receipt state`, async t => {
      const f = await liveLibrary(t, { requestHost: async () => undefined });
      const ui = await f.open();
      assert.ok(renderedArtifact(ui).html.includes('h1/art1/revision-4'));
      const ask = consentAsk();
      await f.emit('h1', { type: 'artifacts.consentAsked', ask });
      assert.ok(hasConsent(ui), 'The delivered request must appear on the visible artifact');
      const answering = ui.click(allow ? 'Allow' : 'Don’t allow');
      await f.settle();
      const sent = f.requests.filter(request => request.method === 'artifacts.consent');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].hostId, 'h1');
      assert.deepEqual(sent[0].params, { requestId: 'consent1', allow });
      const button = ui.find(allow ? 'Allow' : 'Don’t allow');
      if (button) {
        const ancestors = [];
        for (let node = button; node?.attrs; node = node.parent) ancestors.push(node);
        assert.ok(ancestors.some(node => node.attrs.enabled === false), 'The pending answer must prevent duplicate submission');
      }
      if (result === 'accepted') f.reply('h1', sent[0].id, {});
      else f.fail('h1', sent[0].id, result === 'already settled' ? 'not_found' : result,
        result === 'already settled' ? 'Already answered' : `Consent answer failed: ${result}`);
      await answering;
      await f.settle();
      if (result === 'offline' || result === 'timeout') {
        assert.ok(hasConsent(ui), 'A failed answer keeps the same question available for retry');
        visible(ui, result);
        const retrying = ui.click(allow ? 'Allow' : 'Don’t allow');
        await f.settle();
        const retry = f.requests.filter(request => request.method === 'artifacts.consent');
        assert.equal(retry.length, 2);
        assert.equal(retry[1].hostId, 'h1');
        assert.deepEqual(retry[1].params, { requestId: 'consent1', allow });
        f.reply('h1', retry[1].id, {});
        await retrying;
        await f.settle();
      }
      assert.equal(hasConsent(ui), false, 'The host receipt removes the question, including one already settled on another device');
      const before = f.calls.length;
      await f.emit('h1', { type: 'artifacts.consentSettled', requestId: 'consent1', artifactId: 'art1', reload: false });
      assert.equal(hasConsent(ui), false);
      assert.equal(f.calls.slice(before).filter(call => call[1] === 'artifacts.consent').length, 0);
    });
  }
}

for (const [otherHost, otherId] of [['h2', 'art1'], ['h1', 'art2']]) {
  test(`Z04 consent and settlement for ${otherHost}/${otherId} leave the h1/art1 question unchanged`, async t => {
    const f = await liveLibrary(t, { arts: [artifact({ kind: 'page' }),
      artifact({ hostId: otherHost, id: otherId, kind: 'page', title: 'Other artifact' })] });
    const ui = await f.open();
    const other = await f.open(otherHost, otherId);
    const ask = consentAsk();
    await f.emit('h1', { type: 'artifacts.consentAsked', ask });
    await f.emit('h1', { type: 'artifacts.consentAsked', ask });
    assert.ok(hasConsent(ui), 'The matching request appears once even when its event is repeated');
    assert.equal(ui.nodes().filter(node => node.type === 'Button' && node.args[0] === 'Allow').length, 1);
    assert.equal(hasConsent(other), false);
    const next = consentAsk({ requestId: 'consent2', title: 'Next project question' });
    await f.emit('h1', { type: 'artifacts.consentAsked', ask: next });
    assert.ok(hasConsent(ui));
    assert.equal(hasConsent(ui, next.title), false, 'Questions wait in order while the first is unanswered');
    const otherRequest = otherHost === 'h2' ? 'consent1' : 'other-consent';
    await f.emit(otherHost, { type: 'artifacts.consentAsked', ask: consentAsk({
      requestId: otherRequest, artifactId: otherId, title: 'Other project question',
    }) });
    assert.ok(hasConsent(other, 'Other project question'));
    assert.equal(hasConsent(ui, 'Other project question'), false);
    await f.emit(otherHost, { type: 'artifacts.consentSettled', requestId: otherRequest, artifactId: otherId, reload: false });
    assert.ok(hasConsent(ui));
    assert.equal(hasConsent(other, 'Other project question'), false);
    await f.emit('h1', { type: 'artifacts.consentSettled', requestId: 'unrelated-request', artifactId: 'art1', reload: false });
    assert.ok(hasConsent(ui));
    await f.emit('h1', { type: 'artifacts.consentSettled', requestId: 'consent1', artifactId: 'art1', reload: false });
    assert.equal(hasConsent(ui), false);
    assert.ok(hasConsent(ui, next.title), 'Settlement removes only the matching request and reveals the next one');
    assert.equal(f.calls.filter(call => call[1] === 'artifacts.consent').length, 0, 'Remote settlement must not send an answer');
  });
}

for (const reload of [false, true]) {
  test(`Z04 settlement reload=${reload} refreshes only the matching visible artifact Web renderer`, async t => {
    const f = await liveLibrary(t, { arts: [artifact({ kind: 'page' }),
      artifact({ id: 'art2', kind: 'page', title: 'Other artifact' }),
      artifact({ hostId: 'h2', kind: 'page', title: 'Other host artifact' })] });
    const views = [await f.open(), await f.open('h1', 'art2'), await f.open('h2', 'art1')];
    const initial = views.map(ui => renderedArtifact(ui).web.args[0]);
    await f.emit('h1', { type: 'artifacts.consentAsked', ask: consentAsk() });
    assert.ok(hasConsent(views[0]));
    const before = f.reloads.length;
    await f.emit('h1', { type: 'artifacts.consentSettled', requestId: 'consent1', artifactId: 'art1', reload });
    assert.equal(hasConsent(views[0]), false, 'Settlement removes the question');
    const reloaded = views.map((ui, index) => {
      const next = renderedArtifact(ui).web.args[0];
      return f.reloads.slice(before).includes(initial[index].controller) ||
        next.src !== initial[index].src || next.controller !== initial[index].controller;
    });
    assert.deepEqual(reloaded, [reload, false, false], 'Only a matching reload request refreshes the page');
    assert.equal(f.calls.filter(call => call[1] === 'artifacts.consent').length, 0);
  });
}

test('Z05 markSent failure retries marking without enqueuing the comments twice', async () => {
  let queued = 0, marked = 0;
  const { ui } = await viewer({ async requestHost(_h, method, params) {
    if (method === 'artifacts.comments') return comments;
    if (method === 'sessions.list') return [{ id: 's1', projectPath: '/app', origin: 'user' }];
    if (method === 'sessions.queue') { queued++; return {}; }
    if (method === 'artifacts.markSent') {
      if (++marked === 1) throw new Error('Marking failed after queueing');
      return {};
    }
    return artifactReply(method, params, [artifact()]);
  } });
  await click(ui, 'Comments'); await click(ui, 'Send');
  assert.equal(queued, 1); visible(ui, 'queued');
  await click(ui, 'Retry'); assert.equal(queued, 1); assert.equal(marked, 2);
});

const publishedPage = (extra = {}) => ({ id: 'art1', url: 'https://share.example.test/release', version: 2,
  publishedAt: 1, target: 'kettu', otherAccount: false, access: 'code', code: 'ABC123', codeLocked: false, ...extra });
const sharingStatus = (published = [], extra = {}) => ({ kettu: { account: { email: 'owner@example.test' }, storage: { used: 100, limit: 10000 } },
  cloudflare: { accountId: 'test-account', subdomain: 'test-pages', plainText: false }, auto: { enabled: false, blocked: [] }, published, ...extra });

for (const [action, method, change, params] of [
  ['Private', 'sharing.setAccess', { access: 'private' }, { id: 'art1', access: 'private' }],
  ['Access code', 'sharing.setAccess', { access: 'code', code: 'XYZ789' }, { id: 'art1', access: 'code' }],
  ['Public', 'sharing.setAccess', { access: 'public' }, { id: 'art1', access: 'public' }],
  ['Update to version 4', 'sharing.update', { version: 4 }, { id: 'art1', version: 4 }],
  ['New code', 'sharing.newCode', { code: 'XYZ789' }, { id: 'art1' }],
  ['Unpublish…', 'sharing.unpublish', null, { id: 'art1' }],
]) {
  test(`Z06 published artifact ${action} uses the host receipt`, async () => {
    const calls = [];
    let page = publishedPage({ access: action === 'Access code' ? 'private' : 'code' });
    let status = sharingStatus([page]);
    const { ui } = await viewer({ publishedArtifacts: new Map([['h1', [page]]]), async requestHost(h, name, args) {
      calls.push([h, name, args]);
      if (name === 'sharing.status') return status;
      if (name === 'sharing.visitors') return 3;
      if (name === method) {
        page = change ? { ...page, ...change } : null;
        status = sharingStatus(page ? [page] : []);
        return { status };
      }
      return artifactReply(name, args, [artifact()]);
    } });
    await click(ui, 'Share'); await click(ui, action);
    if (action === 'Unpublish…') {
      assert.equal(calls.filter(c => c[1] === method).length, 0);
      await click(ui, 'Unpublish');
    }
    assert.deepEqual(calls.filter(c => c[1] === method).map(c => c[2]), [params]);
    if (!page) { assert.ok(ui.find('Publish')); assert.equal(ui.find('Copy'), undefined); }
    else {
      visible(ui, 'Version ' + page.version);
      if (action === 'New code' || action === 'Access code') visible(ui, 'XYZ789');
      if (action === 'Private') visible(ui, 'Only you can open it');
      if (action === 'Public') visible(ui, 'Anyone with the link can open it');
    }
  });
}

for (const follows of [false, true]) {
  test(`Z06 ${follows ? 'follow latest' : 'fixed version'} is rendered from confirmed sharing status`, async () => {
    const page = publishedPage();
    const { ui } = await viewer({ publishedArtifacts: new Map([['h1', [page]]]), async requestHost(_h, method, params) {
      if (method === 'sharing.status') return sharingStatus([page], { auto: { enabled: follows, blocked: [] } });
      if (method === 'sharing.visitors') return 3;
      return artifactReply(method, params, [artifact()]);
    } });
    await click(ui, 'Share');
    visible(ui, follows ? 'Follows the latest version automatically' : 'Stays on this version until you update it');
    assert.equal(Boolean(ui.find('Update to version 4')), !follows);
  });
}

test('Z06 copy link and visitor count use the published address and live host count', async () => {
  const page = publishedPage({ access: 'public' });
  const { ui, calls } = await viewer({ publishedArtifacts: new Map([['h1', [page]]]), async requestHost(_h, method, params) {
    if (method === 'sharing.status') return sharingStatus([page]);
    if (method === 'sharing.visitors') return 7;
    return artifactReply(method, params, [artifact()]);
  } });
  await click(ui, 'Share'); visible(ui, 'share.example.test/release');
  await click(ui, 'Copy'); visible(ui, 'Copied');
  assert.ok(calls.some(c => c[1] === 'sharing.visitors' && c[2].id === 'art1')); visible(ui, '7');
});

for (const [target, label] of [['kettu', 'Kettu'], ['cloudflare', 'Cloudflare']]) {
  test(`Z06 publish via configured ${label} preserves service, displayed version and access`, async () => {
    const { ui, calls } = await viewer({ async requestHost(_h, method, params) {
      if (method === 'sharing.status') return sharingStatus();
      if (method === 'sharing.publish') return { status: sharingStatus([publishedPage({ target, version: params.version, access: params.access })]) };
      if (method === 'sharing.visitors') return 0;
      return artifactReply(method, params, [artifact()]);
    } });
    await click(ui, 'Share'); await click(ui, 'Publish to'); await click(ui, label); await click(ui, 'Publish');
    assert.deepEqual(calls.find(c => c[1] === 'sharing.publish')?.[2], { id: 'art1', version: 4, target, access: target === 'cloudflare' ? 'public' : 'private' });
  });
}

for (const [code, message] of [
  ['network', 'The sharing service could not be reached'], ['signed_out', 'Sign in to Kettu to publish'],
  ['other_account', 'published with another account'], ['storage_full', 'cloud storage is full'],
  ['page_too_large', 'too large to publish'], ['taken_down', 'Kettu took this page down'],
  ['rate_limited', 'Too many publishes'], ['not_found', 'page is no longer online'],
  ['invalid_token', 'Cloudflare refused the API token'], ['no_subdomain', 'no workers.dev subdomain'],
  ['worker_limit', 'already has 100 Workers'], ['no_account', 'Connect a Cloudflare account'],
  ['encryption', 'cannot encrypt the API token'], ['unavailable', 'host did not answer'],
]) {
  test(`Z07 publishing ${code} failure remains readable and creates no published version`, async () => {
    const { ui, store, calls } = await viewer({ async requestHost(_h, method, params) {
      if (method === 'sharing.status') return sharingStatus();
      if (method === 'sharing.publish') return { failed: code, message: 'Provider rejected publication' };
      return artifactReply(method, params, [artifact()]);
    } });
    await click(ui, 'Share'); await click(ui, 'Publish');
    assert.equal(calls.filter(c => c[1] === 'sharing.publish').length, 1);
    visible(ui, message); assert.equal(store.publishedArtifacts.size, 0); assert.ok(ui.find('Publish'));
  });
}
