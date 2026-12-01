import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchCatalog, conversationQueryReady, highlightSearch } from '../main/ets/state/SearchCatalog.ts';

function session(id, overrides = {}) {
  return { id, hostId: 'host', hostName: 'Desktop', title: 'Search', projectName: '', projectPath: '',
    agentId: 'agent', agentName: 'Agent', model: '', effort: 'medium', permissionMode: 'default',
    phase: 'idle', pendingRequestCount: 0, contextPercent: 0, updatedAt: 0, unread: false, ...overrides };
}

function artifact(id, overrides = {}) {
  return { id, hostId: 'host', hostName: 'Desktop', title: 'Search', project: '', sessionId: '',
    kind: 'page', version: 1, writing: false, updatedAt: 0, ...overrides };
}

function routine(id, overrides = {}) {
  return { id, hostId: 'host', name: 'Search', prompt: '', enabled: true, ...overrides };
}

const ids = rows => rows.map(row => row.id);
const plain = text => ({ text, marked: false });
const marked = text => ({ text, marked: true });

test('all words match across session title, project name, path and optional branch', () => {
  const match = session('match', { title: '修复 Café', projectName: '客户端',
    projectPath: 'E:\\work\\Résumé', branch: 'Feature/Search' });
  const catalog = new SearchCatalog([match, session('partial', { title: '修复 Café', projectName: '客户端' })], [], [], null);
  assert.deepEqual(catalog.find('  SEARCH\t客户端\nCAFE résumé 修复  ').sessions, [match]);
  assert.deepEqual(catalog.find('cafe unknown').sessions, []);
  assert.deepEqual(catalog.find('Desktop').sessions, []);
  assert.deepEqual(catalog.find('Agent').sessions, []);
});

test('artifact title and project, and routine name and prompt, match all words', () => {
  const page = artifact('page', { title: 'Résumé 报告', project: '/work/Café' });
  const job = routine('job', { name: 'Résumé 日报', prompt: 'Review CAFÉ 项目', enabled: false });
  const catalog = new SearchCatalog([], [page], [job], null);
  assert.deepEqual(catalog.find('resume cafe').artifacts, [page]);
  assert.deepEqual(catalog.find('resume cafe').routines, [job]);
  assert.deepEqual(catalog.find('日报 项目').routines, [job]);
  assert.deepEqual(catalog.find('resume missing'), { sessions: [], artifacts: [], routines: [] });
});

test('host scope applies to every group and equal IDs on different hosts remain distinct', () => {
  const sessions = [session('same'), session('same', { hostId: 'other' })];
  const artifacts = [artifact('same'), artifact('same', { hostId: 'other' })];
  const routines = [routine('same'), routine('same', { hostId: 'other' })];
  for (const hostId of [null, '']) {
    assert.deepEqual(new SearchCatalog(sessions, artifacts, routines, hostId).find('search'),
      { sessions, artifacts, routines });
  }
  assert.deepEqual(new SearchCatalog(sessions, artifacts, routines, 'other').find('search'),
    { sessions: [sessions[1]], artifacts: [artifacts[1]], routines: [routines[1]] });
  assert.deepEqual(new SearchCatalog(sessions, artifacts, routines, 'missing').find('search'),
    { sessions: [], artifacts: [], routines: [] });
});

test('complete title matches precede metadata matches, with recent sessions first within each tier', () => {
  const sessions = [
    session('metadata-new', { title: 'Fix', projectName: 'Search Café', updatedAt: 100 }),
    session('title-old', { title: 'Search Café', updatedAt: 10, pinned: true }),
    session('title-new', { title: 'Café Search', updatedAt: 20 }),
    session('title-tie', { title: 'Café Search', updatedAt: 20 }),
    session('mixed', { title: 'Search', branch: 'cafe', updatedAt: 30 }),
  ];
  const artifacts = [artifact('metadata', { title: 'Fix', project: 'Search Café', updatedAt: 50 }),
    artifact('title-old', { title: 'Search Café', updatedAt: 10 }),
    artifact('title-new', { title: 'Search Café', updatedAt: 20 })];
  const routines = [routine('prompt', { name: 'Fix', prompt: 'Search Café' }),
    routine('name', { name: 'Search Café', enabled: false })];
  const found = new SearchCatalog(sessions, artifacts, routines, null).find('search cafe');
  assert.deepEqual(ids(found.sessions), ['title-new', 'title-tie', 'title-old', 'metadata-new', 'mixed']);
  assert.deepEqual(ids(found.artifacts), ['title-new', 'title-old', 'metadata']);
  assert.deepEqual(ids(found.routines), ['name', 'prompt']);
});

test('catalog preserves input order and original rows, and returns independent result arrays', () => {
  const sessions = Object.freeze([Object.freeze(session('old', { updatedAt: 1 })),
    Object.freeze(session('new', { updatedAt: 2 }))]);
  const artifacts = Object.freeze([Object.freeze(artifact('page'))]);
  const routines = Object.freeze([Object.freeze(routine('job'))]);
  const catalog = new SearchCatalog(sessions, artifacts, routines, null);
  const first = catalog.find('search');
  assert.equal(first.sessions[0], sessions[1]);
  assert.equal(first.artifacts[0], artifacts[0]);
  assert.equal(first.routines[0], routines[0]);
  first.sessions.length = first.artifacts.length = first.routines.length = 0;
  assert.deepEqual(ids(catalog.find('search').sessions), ['new', 'old']);
  assert.equal(catalog.find('search').artifacts.length, 1);
  assert.equal(catalog.find('search').routines.length, 1);
  assert.deepEqual(ids(sessions), ['old', 'new']);
});

test('empty and whitespace queries return every scoped row in browsing order', () => {
  const sessions = [session('old', { title: '搜索', updatedAt: 1 }), session('new', { updatedAt: 2 }),
    session('other', { hostId: 'other', updatedAt: 10 })];
  const artifacts = [artifact('old', { updatedAt: 1 }), artifact('new', { updatedAt: 2 }),
    artifact('other', { hostId: 'other', updatedAt: 10 })];
  const routines = [routine('z', { name: 'Zulu' }), routine('a', { name: 'Alpha', enabled: false }),
    routine('other', { hostId: 'other', name: 'Beta' })];
  const catalog = new SearchCatalog(sessions, artifacts, routines, 'host');
  for (const query of ['', ' \t\r\n\u3000\u00a0', '\u0301']) {
    assert.deepEqual(catalog.find(query), { sessions: [sessions[1], sessions[0]],
      artifacts: [artifacts[1], artifacts[0]], routines: [routines[1], routines[0]] });
    const all = new SearchCatalog(sessions, artifacts, routines, null).find(query);
    assert.deepEqual(all, { sessions: [sessions[2], sessions[1], sessions[0]],
      artifacts: [artifacts[2], artifacts[1], artifacts[0]], routines: [routines[1], routines[2], routines[0]] });
  }
  assert.deepEqual(ids(catalog.find('搜').sessions), ['old']);
  assert.deepEqual(new SearchCatalog([], [], [], null).find('search'), { sessions: [], artifacts: [], routines: [] });
  const first = catalog.find('');
  first.sessions.length = first.artifacts.length = first.routines.length = 0;
  assert.deepEqual(ids(catalog.find('').sessions), ['new', 'old']);
  assert.equal(catalog.find('').artifacts.length, 2);
  assert.equal(catalog.find('').routines.length, 2);
});

test('all matching rows are returned so the UI can bound rendering without losing counts', () => {
  const sessions = Array.from({ length: 250 }, (_, i) => session(String(i), { updatedAt: i }));
  const artifacts = Array.from({ length: 250 }, (_, i) => artifact(String(i)));
  const routines = Array.from({ length: 250 }, (_, i) => routine(String(i)));
  const catalog = new SearchCatalog(sessions, artifacts, routines, null);
  for (const query of ['', ' \t ', 'search']) {
    const found = catalog.find(query);
    assert.equal(found.sessions.length, 250);
    assert.equal(found.artifacts.length, 250);
    assert.equal(found.routines.length, 250);
    assert.deepEqual(ids(found.sessions), sessions.map(row => row.id).reverse());
  }
});

test('repeated finds only normalize the query after the catalog has been built', t => {
  const normalize = String.prototype.normalize;
  const spy = t.mock.method(String.prototype, 'normalize', function (form) { return normalize.call(this, form); });
  const catalog = new SearchCatalog([session('one'), session('two')], [artifact('page')], [routine('job')], null);
  const indexedCalls = spy.mock.callCount();
  assert.ok(indexedCalls > 0);
  for (const query of ['search', 'SEARCH', 'résumé']) catalog.find(query);
  assert.equal(spy.mock.callCount() - indexedCalls, 3);
});

test('Unicode case and accent folding agree between catalog matching and highlighting', () => {
  for (const [text, query] of [
    ['CAFÉ', 'cafe'], ['Cafe\u0301', 'CAFÉ'], ['İstanbul', 'istanbul'], ['Straße', 'STRAẞE'],
    ['ΟΣ', 'ος'], ['οσ', 'ΟΣ'], ['𐐀', '𐐨'], ['修复搜索', '修复搜索'], ['한', '한'],
  ]) {
    const row = session('unicode', { title: text });
    assert.deepEqual(new SearchCatalog([row], [], [], null).find(query).sessions, [row], text);
    assert.deepEqual(highlightSearch(text, query), [marked(text)], text);
  }
});

test('highlighting keeps original UTF-16 offsets after astral characters and decomposed accents', () => {
  const text = '🦊 Cafe\u0301 — CAFÉ 搜索 🚀';
  assert.deepEqual(highlightSearch(text, 'cafe 搜'),
    [plain('🦊 '), marked('Cafe\u0301'), plain(' — '), marked('CAFÉ'), plain(' '), marked('搜'), plain('索 🚀')]);
  assert.deepEqual(highlightSearch('a𐐀🦊z', '𐐨 🦊'), [plain('a'), marked('𐐀🦊'), plain('z')]);
});

test('highlighting retains combining marks, including marks beyond the basic combining block', () => {
  for (const text of ['e\u0301\u0327', 'e\u1ab0', 'e\u{1d165}']) {
    assert.deepEqual(highlightSearch(text + '!', 'e'), [marked(text), plain('!')]);
  }
  assert.deepEqual(highlightSearch('한\u0301!', 'ᄒ'), [marked('한\u0301'), plain('!')]);
  assert.deepEqual(highlightSearch('한!', 'ᄒ'), [marked('한'), plain('!')]);
  assert.deepEqual(highlightSearch('\u0301a', 'a'), [plain('\u0301'), marked('a')]);
});

test('highlighting merges repeated, overlapping and adjacent literal matches', () => {
  assert.deepEqual(highlightSearch('banana banana', 'ana an ana'), [plain('b'), marked('anana'), plain(' b'), marked('anana')]);
  assert.deepEqual(highlightSearch('abcd', 'ab cd'), [marked('abcd')]);
  assert.deepEqual(highlightSearch('C++ [x] .*', '[x] C++ .*'), [marked('C++'), plain(' '), marked('[x]'), plain(' '), marked('.*')]);
  assert.deepEqual(highlightSearch('Café', 'cafe project'), [marked('Café')]);
});

test('empty and unmatched highlighting preserves the original text', () => {
  assert.deepEqual(highlightSearch('', 'search'), []);
  for (const query of ['', ' \t\n\u3000', '\u0301', 'absent', '[.*]']) {
    assert.deepEqual(highlightSearch('🦊 Café 搜索', query), [plain('🦊 Café 搜索')]);
  }
});

test('highlight parts reconstruct the input without empty runs or broken surrogate pairs', () => {
  for (const text of ['🦊 搜索 Café', 'Cafe\u0301 cafe\u1ab0', '𐐀𐐨 Straße', '한글', 'banana']) {
    for (const query of ['cafe', '🦊 搜', '𐐨 ss', 'ᄒ', 'an ana', 'x', '']) {
      const parts = highlightSearch(text, query);
      assert.equal(parts.map(part => part.text).join(''), text);
      parts.forEach((part, index) => {
        assert.ok(part.text.length > 0);
        assert.equal(part.text.isWellFormed(), true);
        if (index > 0) assert.notEqual(part.marked, parts[index - 1].marked);
      });
    }
  }
});

test('conversation readiness counts code points across folded words like desktop', () => {
  for (const query of ['', ' \t\n\u3000\u00a0', 'a', ' 搜 ', '🦊', '𐐀', ' \t🦊\u3000',
    'é', ' e\u0301 ', ' \u0301 ', 'İ', 'ß']) {
    assert.equal(conversationQueryReady(query), false, query);
  }
  for (const query of ['ab', 'a b', '搜 索', '🦊🚀', 'a 🦊', ' e\u0301 x ', '\n搜\u00a0索\t', '한']) {
    assert.equal(conversationQueryReady(query), true, query);
  }
});
