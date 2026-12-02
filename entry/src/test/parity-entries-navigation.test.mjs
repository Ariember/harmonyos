import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBotList } from '../main/ets/state/BotProtocol.ts';
import { fixture, screen, visible, absent, click, change, settle, rawSession, response, human, agent, kit } from './parity/entries-fixture.mjs';
import { abilityFixture, visibleUsageHost } from './parity/entries-ability.mjs';
import { seedTask } from './parity/entries-records.mjs';
import { widgetFixture, activityFixture, formRouterWant, registeredForm } from './parity/entries-platform.mjs';
import { render } from './parity/arkui.mjs';
import { usageLimitsCards } from '../main/ets/state/UsageLimitsModel.ts';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { paint } from './parity/transcript-fixture.mjs';
import { transcriptPosition } from './parity/transcript-position.mjs';

// SessionListView.rows is session-only, including the split sidebar. HomeView
// and Overview supply task rows (iOS a1961418, MainView.swift:417 and TaskRows.swift).
for (const [source, kind] of [
  ['home', 'session'], ['split', 'session'], ['computer', 'session'], ['overview', 'session'],
  ['home', 'task'], ['overview', 'task'],
]) {
  test(`E01 ${source} opens ${kind} on its source computer`, async t => {
    const f = fixture(t, { session: { updatedAt: Date.now() } });
    f.store.closeSession();
    f.addHost('H2');
    const other = f.clients.get('H2').wire;
    f.store.receiveUpdate('H2', response(other, other.listSessions(), [rawSession({ title: 'Other desktop session' })]));
    f.store.selectedHostId = 'H';
    seedTask(f, 'H');
    const root = await screen(t, 'Index', { store: f.store, viewportWidth: source === 'split' ? 1024 : 390,
      overlayRoute: source === 'overview' ? 'overview' : source === 'computer' ? 'hosts' : 'none' }, { shallow: true });
    const component = source === 'overview' ? 'OverviewPage' : source === 'computer' ? 'HostsView' : 'HomeSessionsTab';
    const child = root.nodes().find(node => node.type === component); assert.ok(child, `${component} navigation entry`);
    const ui = await screen(t, component, child.args[0]);
    if (component !== 'HostsView') ui.instance.aboutToAppear?.();
    await settle(); ui.refresh();
    if (source === 'computer') {
      await click(ui, 'Desktop H'); await click(ui, 'Sessions');
      absent(ui, 'Review task');
      absent(ui, 'Other desktop session');
    }
    await click(ui, kind === 'task' ? 'Review task' : 'Search repair'); await settle(); root.refresh();
    if (kind === 'task') {
      assert.equal(root.instance.overlayRoute, 'task');
      assert.equal(f.store.activeSessionId, null);
      const task = root.nodes().find(node => node.args[0]?.taskId === 'task-1');
      assert.ok(task, 'task destination is rendered');
      assert.equal(task.args[0].hostId, 'H');
      assert.equal(task.args[0].taskId, 'task-1');
      root.instance.onBackPress();
      assert.equal(root.instance.overlayRoute, source === 'overview' ? 'overview' : 'none');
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

function assertSearchSnippetMarked(ui, hit, word) {
  let row = hit;
  while (row && !row.attrs?.onClick) row = row.parent;
  assert.ok(row, 'search hit has a rendered navigation action');
  const marked = ui.nodes().some(node => {
    if (!['Text', 'Span'].includes(node.type) || node.args[0] !== word) return false;
    const color = node.attrs.textBackgroundStyle?.color ?? node.attrs.backgroundColor;
    if (color === undefined || ['Transparent', '#00000000'].includes(color)) return false;
    for (let parent = node; parent; parent = parent.parent) if (parent === row) return true;
    return false;
  });
  assert.ok(marked, `The clicked result snippet visibly marks ${JSON.stringify(word)}`);
}

async function globalSearch(t, { width = 390, result = 'title', role = 'user', long = false, positioned = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('old-entry', 'Other computer cached decoy')] });
  f.store.closeSession();
  f.addHost('H2');
  f.replies.set('projects.list', (_request, hostId) => [{ path: hostId === 'H2' ? '/mobile' : '/other-project',
    name: hostId === 'H2' ? 'mobile' : 'other-project', missing: false, lastOpenedAt: 100 }]);
  for (const hostId of ['H', 'H2']) {
    const wire = f.clients.get(hostId).wire;
    f.store.hostProjectsByHost[hostId] = (await f.clients.get(hostId).call(wire.listProjects())).projects;
    f.store.receiveUpdate(hostId, response(wire, wire.listSessions(), [rawSession({
      title: hostId === 'H2' ? 'Target search' : 'Other computer session',
      projectPath: hostId === 'H2' ? '/mobile' : '/other-project',
    })]));
  }
  f.store.selectedHostId = null;
  const body = `${long ? 'Earlier line\n'.repeat(30) : ''}Needle belongs to H2`;
  const target = role === 'user' ? human('old-entry', body) : agent('old-entry', body);
  const latest = Array.from({ length: 8 }, (_, index) => human(`latest-${index}`, `Latest ${index}`));
  f.replies.set('routines.list', () => ({ routines: [], problem: null }));
  f.replies.set('artifacts.list', () => []);
  f.replies.set('sessions.search', (_request, hostId) => ({ hits: result === 'older body' && hostId === 'H2' ?
    [{ sessionId: 'S', entryId: target.id, pos: 4, role, snippet: 'Needle belongs to H2', matches: 1 }] : [], indexing: null }));
  f.replies.set('sessions.open', (_request, hostId) => ({ session: rawSession({ title: 'Target search' }),
    entries: hostId === 'H2' ? latest : [human('old-entry', 'Wrong host live decoy')], seq: 0, older: 80 }));
  f.replies.set('sessions.page', (request, hostId) => {
    assert.equal(hostId, 'H2');
    assert.equal(request.params.sessionId, 'S');
    const found = { entries: [human('prefix-one', 'First prefix'), agent('prefix-two', 'Second prefix'), target], older: null };
    if (positioned && request.params.from === 4) {
      assert.equal(request.params.before, 80);
      return found;
    }
    if (request.params.before === 80) return { entries: [human('middle', 'Middle page')], older: 40 };
    assert.equal(request.params.before, 40);
    return found;
  });
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: width, overlayRoute: 'search' }, { shallow: true });
  const search = root.nodes().find(node => node.type === 'GlobalSearchPage'); assert.ok(search);
  const ui = await screen(t, 'GlobalSearchPage', search.args[0]);
  ui.instance.aboutToAppear(); await settle(); ui.refresh();
  const scope = result === 'older body' ? 'Conversations' : result === 'project' ? 'Projects' : 'Sessions';
  await click(ui, scope === 'Conversations' ? scope : `${scope}  2`);
  change(ui, 'Search', result === 'older body' ? 'Needle' : result === 'project' ? 'mobile' : 'Target');
  t.mock.timers.tick(300); await settle(); ui.refresh();
  const label = result === 'project' ? 'mobile' : result === 'older body' ? 'Target search' : 'Target';
  const hit = ui.nodes().find(node => ['Text', 'Span'].includes(node.type) && node.args[0] === label);
  assert.ok(hit, `Search must render the ${result} hit`);
  if (result === 'older body') assertSearchSnippetMarked(ui, hit, 'Needle');
  await ui.click(hit);
  await settle(); root.refresh();
  return { f, root, body };
}

for (const width of [390, 1024]) test(`E02 global title result renders H2/S at width ${width}`, async t => {
  const { f, root } = await globalSearch(t, { width });
  const destination = root.nodes().find(node => node.type === 'SessionDetailPage');
  assert.ok(destination, 'search result must render the destination page');
  assert.equal(destination.args[0].sessionId, 'H2/S');
  const page = paint(t, 'SessionDetailPage', destination.args[0]);
  const position = transcriptPosition(t, page);
  await position.advance(16);
  visible(page, 'Latest 7');
  assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
  assert.equal(f.rpc('sessions.page').length, 0, 'title selection does not load historical bodies');
  assert.equal(position.entry('latest-7').visible, true, 'title selection shows the latest message');
});

for (const width of [390, 1024]) for (const [role, long] of [['user', false], ['user', true], ['agent', false]]) {
  for (const positioned of [false, true]) test(`E02 global older body role=${role} long=${long} positioned=${positioned} reaches rendered H2/S message at width ${width}`, async t => {
    const { f, root, body } = await globalSearch(t, { width, result: 'older body', role, long, positioned });
    assert.deepEqual(f.rpc('sessions.search').map(call => [call.hostId, call.params]).sort(([left], [right]) => left.localeCompare(right)),
      [['H', { query: 'Needle' }], ['H2', { query: 'Needle' }]]);
    const destination = root.nodes().find(node => node.type === 'SessionDetailPage');
    assert.ok(destination, 'body result renders the actual target page');
    assert.equal(destination.args[0].sessionId, 'H2/S');
    const page = paint(t, 'SessionDetailPage', destination.args[0]);
    const position = transcriptPosition(t, page);
    assert.equal(position.entry('old-entry'), undefined, 'the live snapshot replaces the cached decoy');
    for (let pass = 0; pass < 6; pass++) await position.advance();
    assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
    const pages = f.rpc('sessions.page');
    assert.ok(pages.length > 0, 'an unloaded hit must request history from its host');
    assert.ok(pages.every(call => call.hostId === 'H2' && call.params.sessionId === 'S'));
    assert.equal(pages[0].params.before, 80);
    assert.deepEqual(pages.map(call => call.params.before), positioned && pages[0].params.from === 4 ? [80] : [80, 40]);
    position.assertAt('old-entry');
    if (long) {
      // iOS permits revealing a long bubble via Show more after opening its hit.
      const target = position.entry('old-entry');
      const buttons = page.nodes().filter(node => node.type === 'Button' && node.args[0] === 'Show more');
      const showMore = buttons.find(node => {
        for (let parent = node; parent; parent = parent.parent) if (parent === target.node) return true;
        return false;
      });
      if (showMore) await page.click(showMore);
      position.layout();
      position.assertExpanded('old-entry');
      position.assertAt('old-entry');
    }
    assert.ok(page.texts().some(text => text.includes('Needle belongs to H2')), 'target text is rendered');
    assert.equal(f.store.activeThread.entries.find(entry => entry.id === 'old-entry').text, body);
    absent(page, 'Other computer cached decoy');
    absent(page, 'Wrong host live decoy');
    assert.throws(() => position.assertAt('prefix-one'), assert.AssertionError);
    await position.advance(400);
    position.assertAt('old-entry');
  });
}

test('E02 positioned global hit carries its host position through the destination page', async t => {
  const { f, root } = await globalSearch(t, { result: 'older body' });
  const destination = root.nodes().find(node => node.type === 'SessionDetailPage');
  assert.ok(destination);
  const page = paint(t, 'SessionDetailPage', destination.args[0]);
  const position = transcriptPosition(t, page);
  for (let pass = 0; pass < 6; pass++) await position.advance();
  position.assertAt('old-entry');
  const request = f.rpc('sessions.page')[0];
  assert.equal(request.hostId, 'H2');
  assert.deepEqual(request.params, { sessionId: 'S', before: 80, from: 4 },
    'iOS SessionModel.loadThrough forwards the search position in the first history request');
});

for (const width of [390, 1024]) test(`E02 project result opens its owning H2/mobile details at width ${width}`, async t => {
  const { f, root } = await globalSearch(t, { width, result: 'project' });
  const page = render('Index', {}, { view: root.instance });
  assert.ok(!page.nodes().some(node => node.type === 'Search'), 'project selection leaves search for project details');
  visible(page, 'mobile');
  visible(page, '/mobile');
  visible(page, 'Target search');
  absent(page, 'Other computer session');
  assert.equal(f.rpc('sessions.open').length, 0);
  await click(page, 'Back');
  assert.ok(page.nodes().some(node => node.type === 'GlobalSearchPage'), 'project Back returns to search');
});

for (const result of ['title', 'older body']) test(`E02 ${result} Back returns to the source search`, async t => {
  const { f, root } = await globalSearch(t, { result });
  const destination = root.nodes().find(node => node.type === 'SessionDetailPage');
  assert.ok(destination);
  const page = paint(t, 'SessionDetailPage', destination.args[0]);
  const position = transcriptPosition(t, page);
  for (let pass = 0; pass < 6; pass++) await position.advance();
  await click(page, 'Back');
  root.refresh();
  assert.equal(f.store.activeSessionId, null);
  assert.ok(root.nodes().some(node => node.type === 'GlobalSearchPage'), 'popping a search destination restores SearchView');
});

// iOS SearchView:50-68 uses HostModel.userSessions (origin=user); tasks are
// reached via Home/Overview in E01.
for (const scope of ['Sessions', 'Conversations']) test(`E02 ${scope} excludes workflow task sessions`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.store.closeSession();
  f.addHost('H2');
  for (const hostId of ['H', 'H2']) {
    const wire = f.clients.get(hostId).wire;
    f.store.receiveUpdate(hostId, response(wire, wire.listSessions(), [rawSession(), rawSession({
      id: 'step-session', title: 'Taskneedle', origin: 'task',
      task: { taskId: 'task-1', stepId: 'review', roundId: 'round-1' },
    })]));
  }
  seedTask(f, 'H2');
  f.store.selectedHostId = null;
  f.replies.set('routines.list', () => ({ routines: [], problem: null }));
  f.replies.set('artifacts.list', () => []);
  f.replies.set('sessions.search', () => ({ hits: [{ sessionId: 'step-session', entryId: 'task-entry',
    pos: 4, role: 'user', snippet: 'Taskneedle', matches: 1 }], indexing: null }));
  const ui = await screen(t, 'GlobalSearchPage', { store: f.store });
  ui.instance.aboutToAppear(); await settle(); ui.refresh();
  const tab = ui.texts().find(label => label === scope || label.startsWith(`${scope}  `));
  assert.ok(tab); await click(ui, tab);
  change(ui, 'Search', 'Taskneedle');
  t.mock.timers.tick(300); await settle(); ui.refresh();
  assert.ok(!ui.nodes().some(node => ['Text', 'Span'].includes(node.type) && node.args[0] === 'Taskneedle'),
    'task-owned sessions must be excluded from global search results');
  absent(ui, 'Review task');
  assert.ok(ui.texts().some(text => /No matches|No results for/.test(text)), 'search shows an empty-result state');
  assert.equal(f.rpc('sessions.open').length, 0);
});

test('E02 legacy unknown_method searches the saved thread and opens H2/S without a positioned target', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('cached-hit', 'Other host has no matching text')] });
  f.store.closeSession();
  const wire = f.addHost('H2');
  const snapshot = { session: rawSession({ title: 'Saved legacy session' }),
    entries: [human('cached-hit', 'Legacyneedle in a saved user message')], seq: 0 };
  f.store.receiveUpdate('H2', response(wire, wire.snapshotSession('S'), snapshot));
  const files = new Map();
  const cache = new DeviceCache('/e02-cache', {
    read: path => files.get(path),
    write: (path, text) => files.set(path, text),
    remove(path, recursive) {
      for (const key of files.keys()) if (key === path || recursive && key.startsWith(path + '/')) files.delete(key);
    },
    list: path => [...files.keys()].filter(key => key.startsWith(path + '/') && !key.slice(path.length + 1).includes('/')),
    size: path => [...files].filter(([key]) => key === path || key.startsWith(path + '/'))
      .reduce((total, [, text]) => total + Buffer.byteLength(text), 0),
  });
  t.after(() => cache.close());
  for (const hostId of ['H', 'H2']) {
    cache.saveLists(hostId, () => ({ savedAt: 1, sessions: f.store.sessions.filter(session => session.hostId === hostId) }));
    cache.saveThread(hostId, 'S', () => ({ savedAt: 1, thread: f.store.getThread(`${hostId}/S`) }));
  }
  cache.flush();
  assert.equal(cache.thread('H2', 'S').thread.entries[0].text, 'Legacyneedle in a saved user message');
  assert.equal(cache.thread('H', 'S').thread.entries[0].text, 'Other host has no matching text');
  f.store.deviceCache = cache;
  f.store.threads = {};
  f.store.selectedHostId = null;
  f.replies.set('routines.list', () => ({ routines: [], problem: null }));
  f.replies.set('artifacts.list', () => []);
  f.replies.set('sessions.search', () => ({ hits: [], indexing: null }));
  const latest = Array.from({ length: 8 }, (_, index) => human(`live-${index}`, `Live message ${index}`));
  const client = new HostSessions('H2', 'Desktop H2', async json => {
    const request = JSON.parse(json);
    f.calls.push({ hostId: 'H2', ...request });
    if (request.method === 'sessions.search') {
      client.receive({ type: 'error', id: request.id, error: { code: 'unknown_method', message: 'Search is unavailable' } });
      return;
    }
    const result = f.replies.has(request.method) ? await f.replies.get(request.method)(request, 'H2') :
      request.method === 'sessions.open' ? { session: snapshot.session, entries: latest, seq: 0, older: 80 } : null;
    client.receive({ type: 'response', id: request.id, result });
  }, update => f.store.receiveUpdate('H2', update));
  f.clients.get('H2').close();
  f.clients.set('H2', client); f.store.clients.set('H2', client);
  client.wire.identify('Desktop H2', 'phone', false);
  const root = await screen(t, 'Index', { store: f.store, overlayRoute: 'search' }, { shallow: true });
  const search = root.nodes().find(node => node.type === 'GlobalSearchPage');
  const ui = await screen(t, 'GlobalSearchPage', search.args[0]);
  ui.instance.aboutToAppear(); await settle(); ui.refresh();
  await click(ui, 'Conversations');
  change(ui, 'Search', 'Legacyneedle');
  t.mock.timers.tick(300); await settle(); ui.refresh();
  assert.deepEqual(f.rpc('sessions.search').map(call => [call.hostId, call.params.query]).sort(),
    [['H', 'Legacyneedle'], ['H2', 'Legacyneedle']]);
  const hit = ui.nodes().find(node => ['Text', 'Span'].includes(node.type) && node.args[0] === 'Saved legacy session');
  assert.ok(hit, 'unknown_method must expose the matching saved conversation');
  assertSearchSnippetMarked(ui, hit, 'Legacyneedle');
  await ui.click(hit); await settle(); root.refresh();
  const destination = root.nodes().find(node => node.type === 'SessionDetailPage');
  assert.ok(destination);
  assert.equal(destination.args[0].sessionId, 'H2/S');
  const page = paint(t, 'SessionDetailPage', destination.args[0]);
  const position = transcriptPosition(t, page);
  for (let pass = 0; pass < 6; pass++) await position.advance();
  assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
  assert.equal(f.rpc('sessions.page').length, 0, 'a saved match has no historical entry or position target');
  assert.equal(position.entry('live-7').visible, true);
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

// Notification links remain supplemental lifecycle checks. E10/E11 below begin
// with production system registrations and generated controls/actions.
for (const temperature of ['cold', 'warm']) for (const [id, source, uri, route] of [
  ['E08', 'notification session', 'kettu://session?host=H&id=S', 'session'],
  ['E08', 'notification usage', 'kettu://usage?host=H', 'usage'],
]) test(`${id} ${temperature} ${source} delivered URI`, async t => {
  const f = fixture(t); f.store.closeSession();
  const native = await abilityFixture(t, f.store);
  await native.deliver({ uri }, temperature);
  if (route === 'usage') assert.equal(visibleUsageHost(native.root.instance), 'H');
  else {
    assert.equal(native.root.instance.overlayRoute, route);
    assert.equal(f.store.activeSessionId, 'H/S');
  }
});

function widgetData(t, { task = false } = {}) {
  const f = fixture(t, { session: { title: 'Session H', status: 'running', updatedAt: Date.now() } });
  f.addHost('H2');
  f.addHost('idle', { name: 'Idle computer' });
  const wire = f.clients.get('H2').wire;
  f.store.receiveUpdate('H2', response(wire, wire.listSessions(), [rawSession({ title: 'Session H2', status: 'running' })]));
  const idle = f.clients.get('idle').wire;
  f.store.receiveUpdate('idle', response(idle, idle.listSessions(), []));
  if (task) seedTask(f, 'H2', 'task-session');
  f.store.closeSession();
  f.store.selectedHostId = 'H';
  f.store.usageLimits = usageLimitsCards(['H', 'H2'].map(hostId => ({ id: hostId, name: `Desktop ${hostId}`,
    connected: true, agents: [{ id: 'codex', name: 'Codex', account: { kind: 'account', label: `Plan ${hostId}`,
      email: `${hostId}@example.test` }, limits: [{ window: 'weekly', label: 'Weekly', usedPercent: 95,
      observedAt: Date.now(), resetsAt: Date.now() + 3600000, state: 'ok' }] }] })));
  return f;
}

// a1961418 SessionsSnapshot.filtered/availableHosts and OverviewProvider.read.
// Overview's computer filter applies to session rows; usage accounts stay global.
// FormDimension 3 is 2x4 (medium); 4 is 4x4 (large). Overview renders one/two rows.
const widgetLayouts = [
  { name: 'Sessions', size: 'medium', dimension: 3 },
  { name: 'Sessions', size: 'large', dimension: 4 },
  { name: 'Overview', size: 'medium', dimension: 3 },
  { name: 'Overview', size: 'large', dimension: 4 },
];
for (const dimension of [3, 4]) test(`E10 Overview dimension ${dimension} respects its row capacity with mixed targets`, async t => {
  const f = widgetData(t, { task: true });
  const card = await widgetFixture(t, f, 'Overview', dimension);
  await card.chooseComputer('All computers');
  visible(card.ui, 'Review task');
  if (dimension === 3) absent(card.ui, 'Session H');
  else visible(card.ui, 'Session H');
  absent(card.ui, 'Session H2');
  visible(card.ui, 'New');
});

for (const { name, size, dimension } of widgetLayouts) {
  test(`E10 ${name} ${size} card selects one/all loaded computers using its real control`, async t => {
    const f = widgetData(t);
    const card = await widgetFixture(t, f, name, dimension);
    await card.chooseComputer('All computers');
    visible(card.ui, 'Session H');
    if (name === 'Overview' && size === 'medium') absent(card.ui, 'Session H2');
    else visible(card.ui, 'Session H2');
    await card.chooseComputer('Desktop H2');
    absent(card.ui, 'Session H'); visible(card.ui, 'Session H2');
    if (name === 'Overview') { visible(card.ui, 'Plan H'); visible(card.ui, 'Plan H2'); }
    await card.chooseComputer('Idle computer');
    absent(card.ui, 'Session H'); absent(card.ui, 'Session H2'); absent(card.ui, 'Review task');
    await card.chooseComputer('All computers');
    visible(card.ui, 'Session H');
    if (name === 'Overview' && size === 'medium') absent(card.ui, 'Session H2');
    else visible(card.ui, 'Session H2');
    assert.equal(f.rpc('sessions.open').length, 0, 'changing card filter never opens a conversation');
  });

  for (const temperature of ['cold', 'warm']) for (const target of ['session', 'task']) {
    test(`E10 ${name} ${size} ${temperature} card ${target} control delivers its source H2 target`, async t => {
      const f = widgetData(t, { task: target === 'task' });
      const card = await widgetFixture(t, f, name, dimension);
      await card.chooseComputer('Desktop H2');
      await card.click(target === 'session' ? 'Session H2' : 'Review task', temperature);
      assert.equal(card.native.root.instance.overlayRoute, target);
      assert.equal(f.store.activeSessionId, target === 'session' ? 'H2/S' : null);
      const root = render('Index', {}, { view: card.native.root.instance, shallow: true });
      if (target === 'session') {
        assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
      } else {
        const page = root.nodes().find(node => node.args[0]?.taskId === 'task-1');
        assert.ok(page, 'task destination exists'); assert.equal(page.args[0].hostId, 'H2');
        assert.equal(f.rpc('sessions.open').length, 0);
      }
      assert.equal(f.rpc('permissions.respond').length, 0);
    });
  }
}

for (const temperature of ['cold', 'warm']) {
  for (const { name, size, dimension } of widgetLayouts) test(`E10 ${name} ${size} ${temperature} plus uses ordinary new-session defaults after filtering to H2`, async t => {
    const f = widgetData(t);
    const normal = await screen(t, 'NewSessionPage', { store: f.store, hosts: f.store.hosts });
    normal.instance.aboutToAppear(); await settle(); normal.refresh();
    const expected = [normal.instance.hostId, normal.instance.projectPath, normal.instance.prompt];
    normal.instance.aboutToDisappear();
    const card = await widgetFixture(t, f, name, dimension);
    await card.chooseComputer('Desktop H2');
    // SessionsHeader draws a plus icon followed by Text("New") in both sizes.
    await card.click('New', temperature);
    assert.equal(card.native.root.instance.overlayRoute, 'create');
    const root = render('Index', {}, { view: card.native.root.instance, shallow: true });
    const page = root.nodes().find(node => node.type === 'NewSessionPage'); assert.ok(page);
    const actual = await screen(t, 'NewSessionPage', page.args[0]);
    actual.instance.aboutToAppear(); await settle(); actual.refresh();
    assert.deepEqual([actual.instance.hostId, actual.instance.projectPath, actual.instance.prompt], expected);
    assert.equal(f.rpc('sessions.create').length, 0);
    assert.equal(f.rpc('sessions.send').length, 0);
  });

  for (const dimension of [3, 4]) test(`E10 Overview dimension ${dimension} ${temperature} limit control opens the account's computer despite H2 filter`, async t => {
    const f = widgetData(t);
    const card = await widgetFixture(t, f, 'Overview', dimension);
    await card.chooseComputer('Desktop H2');
    await card.click('Plan H', temperature);
    assert.equal(visibleUsageHost(card.native.root.instance), 'H');
    assert.equal(f.rpc('sessions.open').length, 0);
  });
}

test('native form adapter preserves the production router parameters without inventing a URI', () => {
  const params = { host: 'H2', id: '会话/1', nested: { action: 'open' } };
  const want = formRouterWant({ action: 'router', abilityName: 'EntryAbility', params }, '41');
  assert.deepEqual(want, { abilityName: 'EntryAbility', parameters: {
    'ohos.extra.param.key.form_identity': '41', params: JSON.stringify(params),
  } });
  assert.deepEqual(formRouterWant({ action: 'router', abilityName: 'EntryAbility' }, '42'), {
    abilityName: 'EntryAbility', parameters: { 'ohos.extra.param.key.form_identity': '42', params: '{}' },
  });
});

test('native form lookup matches each card with its declaring provider across all profiles', () => {
  const sessions = { name: 'Sessions', src: './ets/cards/Sessions.ets' };
  const overview = { name: 'Overview', src: './ets/cards/Overview.ets' };
  const profiles = { other: { forms: [{ name: 'Other' }] }, sessions: { forms: [sessions] }, overview: { forms: [overview] } };
  const extension = (name, profile) => ({ name, type: 'form', srcEntry: `./ets/${name}.ets`,
    metadata: [{ name: 'ohos.extension.form', resource: `$profile:${profile}` }] });
  const otherProvider = extension('OtherProvider', 'other');
  const sessionsProvider = extension('SessionsProvider', 'sessions');
  const overviewProvider = extension('OverviewProvider', 'overview');
  const module = { extensionAbilities: [{ type: 'service', name: 'Unrelated' }, otherProvider, sessionsProvider, overviewProvider] };
  const read = [];
  const readProfile = name => { read.push(name); return profiles[name]; };
  assert.deepEqual(registeredForm(module, 'Overview', readProfile), { extension: overviewProvider, form: overview });
  assert.deepEqual(read, ['other', 'sessions', 'overview']);
  assert.deepEqual(registeredForm(module, 'Sessions', readProfile), { extension: sessionsProvider, form: sessions });
  assert.throws(() => registeredForm(module, 'Missing', readProfile), {
    code: 'ERR_ASSERTION', message: 'registered Missing system card',
  });
});

function activityData(t) {
  const f = fixture(t, { entries: [{ id: 'request', kind: 'tool', title: 'Run pwd', permission: {
    requestId: 'request-H2', options: [{ id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { id: 'deny-once', name: 'Deny', kind: 'reject_once' }],
  } }] });
  f.addHost('H2'); f.store.closeSession(); f.store.selectedHostId = 'H';
  return f;
}

const waitingActivity = { kind: 'waiting', count: 1, sessionId: 'S', requestId: 'request-H2',
  title: 'Request on H2', body: 'Run pwd', actions: {
    allow: { optionId: 'allow-once', label: 'Allow once' }, deny: { optionId: 'deny-once', label: 'Deny' },
  } };

test('usage destination probe follows the existing conversation action to its filtered tab', async t => {
  const f = fixture(t); f.addHost('H2'); await f.store.openSession('H2/S');
  const root = await screen(t, 'Index', { store: f.store, viewportWidth: 390, overlayRoute: 'session' }, { shallow: true });
  assert.equal(visibleUsageHost(root.instance), undefined);
  root.nodes().find(node => node.type === 'SessionDetailPage').args[0].onOpenUsage('H2');
  assert.equal(visibleUsageHost(root.instance), 'H2');
});

// a1961418 WaitingRequestsActivity.LiveShown.link and RequestIntents. Use the
// platform's published body/action WantAgents, including a signed state update.
for (const temperature of ['cold', 'warm']) {
  for (const [description, fields] of [
    ['waiting', waitingActivity], ['running', { kind: 'running', sessionId: 'S', title: 'Running on H2' }],
    ['limit with window and reset', { kind: 'limit', agentId: 'codex', label: '5-hour', resetsAt: Date.now() + 3600000 }],
    ['limit with window only', { kind: 'limit', agentId: 'a', label: 'weekly' }],
    ['limit with reset only', { kind: 'limit', agentId: '🦊'.repeat(100), resetsAt: Date.now() + 3600000 }],
  ]) {
    test(`E11 ${temperature} ${description} activity body opens its H2 destination`, async t => {
      const f = activityData(t), activity = await activityFixture(t, f);
      await activity.receive(fields);
      await activity.body(temperature);
      if (fields.kind === 'limit') {
        assert.equal(visibleUsageHost(activity.native.root.instance), 'H2');
        assert.equal(f.store.activeSessionId, null);
        assert.equal(f.rpc('sessions.open').length, 0);
      } else {
        assert.equal(activity.native.root.instance.overlayRoute, 'session');
        assert.equal(f.store.activeSessionId, 'H2/S');
        assert.deepEqual(f.rpc('sessions.open').map(call => [call.hostId, call.params.sessionId]), [['H2', 'S']]);
      }
      assert.equal(f.rpc('permissions.respond').length, 0, 'body tap never approves the request');
    });
  }

  // PushContent.kind accepts a limit only for an agent ID of 1...200 UTF-16 code units.
  for (const [name, fields] of [['missing', {}], ['empty', { agentId: '' }], ['non-string', { agentId: 27 }],
    ['over 200 UTF-16 units', { agentId: '🦊'.repeat(100) + 'a' }]]) {
    test(`E11 ${temperature} limit with ${name} agent ID cannot open usage or a session`, async t => {
      const f = activityData(t), activity = await activityFixture(t, f);
      await activity.receive({ kind: 'limit', label: '5-hour', resetsAt: Date.now() + 3600000, ...fields });
      // A system surface that displays the unavailable state may still open the app.
      if (activity.published.length && activity.current().clickAction) await activity.body(temperature);
      assert.equal(activity.native.root.instance.overlayRoute, 'none');
      assert.equal(visibleUsageHost(activity.native.root.instance), undefined);
      assert.equal(f.store.activeSessionId, null);
      assert.equal(f.rpc('sessions.open').length, 0);
      assert.equal(f.rpc('permissions.respond').length, 0);
    });
  }

  for (const state of ['expired', 'no target']) test(`E11 ${temperature} ${state} activity body wakes the application safely`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1800000000000 });
    const f = activityData(t), activity = await activityFixture(t, f);
    await activity.receive(waitingActivity);
    activity.current();
    const before = activity.published.length;
    if (state === 'expired') {
      // iOS LiveActivityPicker.activeStaleHorizon is 30 minutes.
      t.mock.timers.tick(30 * 60 * 1000 + 1); await settle();
    } else await activity.receive({ kind: 'waiting', count: 0 }, 'update');
    const current = activity.current();
    assert.ok(activity.published.length > before, 'stale/empty state updates the system surface');
    assert.match(current.title, /sync paused|open kettu/i);
    assert.ok(!current.layoutData?.isServiceButtonsDisplayed || !current.layoutData?.serviceButtons?.some(button => /allow|deny/i.test(button.name)),
      'inactive activity offers no stale permission action');
    await activity.body(temperature);
    assert.equal(activity.native.root.instance.overlayRoute, 'none');
    assert.equal(f.store.activeSessionId, null);
    assert.equal(activity.delivered.length, 1, 'home entry really reaches an ability');
    assert.ok(activity.native.initialized.some(([name]) => name === 'foreground'));
    assert.equal(f.rpc('sessions.open').length, 0); assert.equal(f.rpc('permissions.respond').length, 0);
  });

  for (const [label, optionId] of [['Allow once', 'allow-once'], ['Deny', 'deny-once']]) {
    test(`E11 ${temperature} activity ${label} submits the source request without body navigation`, async t => {
      const f = activityData(t), activity = await activityFixture(t, f);
      await activity.receive(waitingActivity);
      await activity.button(label, temperature);
      assert.deepEqual(f.rpc('permissions.respond').map(call => [call.hostId, call.params]),
        [['H2', { sessionId: 'S', requestId: 'request-H2', optionId }]]);
      assert.equal(f.rpc('sessions.open').length, 0);
      assert.equal(f.store.activeSessionId, null);
      assert.notEqual(activity.native.root.instance.overlayRoute, 'session');
    });
  }
}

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
