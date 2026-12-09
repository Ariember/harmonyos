import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { ConversationRows } from '../../../kettu_kit/src/main/ets/model/Conversation.ts';

// Execute the component's lifecycle and scroll methods with deterministic layout and timers.
function componentMethods(path, end) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  return stripTypeScriptTypes(source.slice(0, source.indexOf(end))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/@Component\s+export struct /, 'class ')
    .replace(/@(ObjectLink|Prop|State)\s*/g, '')
    .replace(/@Storage(?:Prop|Link)\([^)]+\)\s*/g, '')
    .replace(/@Watch\('[^']+'\)\s*/g, '') + '\n}');
}

const source = componentMethods('../main/ets/pages/SessionDetailPage.ets', '  build() {');
const factory = new Function('TextAreaController', 'Scroller', 'setTimeout', 'clearTimeout', 'Date', 'Edge', 'ScrollState',
  source + '\nreturn SessionDetailPage;');
const ScrollState = { Idle: 0, Scroll: 1, Fling: 2 };
const entry = (id, kind = 'assistant', text = id) => ({ id, kind, text, createdAt: 0 });

function setup(t, entries = [entry('hit')], older) {
  let now = 0;
  let timerId = 0;
  const timers = new Map();
  const scrolls = [];
  const measured = [];
  const rows = new ConversationRows();
  const id = 'host/session';
  const store = {
    activeSessionId: id, readySession: id, activeHost: { signal: 'connected' },
    pageLoading: false, threadError: null,
    isLive(sessionId) { return this.readySession === sessionId && this.activeHost.signal === 'connected'; },
  };
  const fixture = { store, scrolls, measured, timers, requests: [], layoutReady: true, atEnd: false };
  fixture.install = (items, cursor) => {
    store.activeThread = { sessionId: store.activeSessionId, entries: items, older: cursor };
    store.conversation = rows.build(items);
  };
  fixture.install(entries, older);
  store.loadOlder = async sessionId => {
    fixture.requests.push(sessionId);
    store.pageLoading = true;
    try { await fixture.respond?.(); } finally { store.pageLoading = false; }
  };
  const Page = factory(class {}, class {
    currentOffset() { return { yOffset: 40 }; }
    isAtEnd() { return fixture.atEnd; }
    scrollTo(options) { scrolls.push(options); }
    scrollEdge(edge) { scrolls.push(edge); }
  }, (callback, delay) => {
    const key = ++timerId;
    timers.set(key, { callback, due: now + delay });
    return key;
  }, key => timers.delete(key), { now: () => now }, { Bottom: 'bottom' }, ScrollState);
  const page = new Page();
  fixture.page = page;
  page.store = store;
  page.sessionId = id;
  page.searchEntryId = 'hit';
  page.getUIContext = () => ({
    px2vp: value => value / 2,
    getComponentUtils: () => ({ getRectangleById(anchor) {
      measured.push(anchor);
      return {
        size: { height: fixture.layoutReady ? 50 : 0 },
        windowOffset: { y: anchor === `transcript:${encodeURIComponent(page.sessionId)}` ? 100 : 500 },
      };
    } }),
  });
  fixture.tick = async () => {
    const next = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
    assert.ok(next, 'expected a pending timer');
    timers.delete(next[0]);
    now = next[1].due;
    next[1].callback();
    await Promise.resolve();
    await Promise.resolve();
  };
  fixture.drain = async () => {
    for (let ticks = 0; timers.size > 0; ticks++) {
      assert.ok(ticks < 310, 'navigation must terminate');
      await fixture.tick();
    }
  };
  t.after(() => page.aboutToDisappear());
  return fixture;
}

test('entry IDs resolve to the first split reply, including optimistic render IDs, once', async t => {
  const f = setup(t, [{ ...entry('hit', 'assistant', 'First.\n\nSecond.'), renderId: 'optimistic' }]);
  f.page.aboutToAppear();
  await f.drain();
  assert.deepEqual(f.measured, ['transcript:host%2Fsession:optimistic', 'transcript:host%2Fsession']);
  assert.deepEqual(f.scrolls, [{ xOffset: 0, yOffset: 224 }]);
  assert.equal(f.page.followReplies, false);
  f.install([entry('hit'), entry('streaming')]);
  assert.equal(f.timers.size, 0);
});

test('work hits expand the group and exact step before measuring the step anchor', async t => {
  const f = setup(t, [entry('first', 'thought'), entry('hit', 'thought')]);
  f.page.aboutToAppear();
  await f.tick();
  assert.deepEqual(f.page.expandedKeys, ['work:first', 'hit']);
  assert.equal(f.scrolls.length, 0);
  await f.drain();
  assert.equal(f.measured[0], 'transcript:host%2Fsession:work%3Afirst:hit');
  assert.equal(f.scrolls.length, 1);
});

test('older hits use sequential history requests and scroll after the target arrives', async t => {
  const f = setup(t, [entry('new')], 200);
  f.respond = () => {
    const items = f.requests.length === 1 ? [entry('middle'), entry('new')] : [entry('hit'), entry('middle'), entry('new')];
    f.install(items, f.requests.length === 1 ? 100 : undefined);
  };
  f.page.aboutToAppear();
  await f.drain();
  assert.deepEqual(f.requests, ['host/session', 'host/session']);
  assert.equal(f.scrolls.length, 1);
});

test('history waits for readiness and an existing page request', async t => {
  const f = setup(t, [], 10);
  f.store.readySession = null;
  f.page.aboutToAppear();
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.store.readySession = f.page.sessionId;
  f.store.pageLoading = true;
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.install([entry('hit')]);
  f.store.pageLoading = false;
  await f.drain();
  assert.equal(f.scrolls.length, 1);
});

test('a cached hit waits for the 64-entry live snapshot and reloads its older page', async t => {
  const cached = Array.from({ length: 148 }, (_, index) => entry(index === 20 ? 'hit' : `message-${index}`));
  const f = setup(t, cached);
  f.store.activeThread.status = 'closed';
  f.store.readySession = null;
  f.page.aboutToAppear();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.scrolls, []);
  assert.deepEqual(f.measured, []);
  assert.equal(f.page.searching, true);

  f.install(cached.slice(-64), 84);
  f.store.activeThread.status = 'closed';
  f.atEnd = true;
  f.page.didScroll(300, ScrollState.Scroll);
  f.page.didScroll(-20, ScrollState.Fling);
  assert.equal(f.page.searching, true);
  assert.equal(f.page.followReplies, false);
  f.store.readySession = f.page.sessionId;
  f.respond = () => f.install(cached);
  await f.drain();
  assert.deepEqual(f.requests, ['host/session']);
  assert.equal(f.store.activeThread.entries.length, 148);
  assert.deepEqual(f.scrolls, [{ xOffset: 0, yOffset: 224 }]);
  assert.equal(f.page.followReplies, false);
});

test('cached hits are usable after an offline or failed open', async t => {
  for (const state of ['offline', 'legacy-offline', 'open-error']) {
    const f = setup(t);
    f.store.readySession = null;
    if (state === 'offline') f.store.activeHost.signal = 'offline';
    if (state === 'legacy-offline') f.store.activeHost = { connection: 'offline' };
    if (state === 'open-error') f.store.threadError = f.page.sessionId;
    f.page.aboutToAppear();
    await f.drain();
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.scrolls, [{ xOffset: 0, yOffset: 224 }]);
  }
});

test('connecting and reconnecting hosts wait even when cached readiness or connection fields are stale', async t => {
  for (const signal of ['connecting', 'reconnecting']) {
    const f = setup(t);
    f.store.activeHost = { signal, connection: 'offline' };
    f.page.aboutToAppear();
    await f.tick();
    await f.tick();
    assert.deepEqual(f.scrolls, []);
    assert.equal(f.page.searching, true);
    f.store.readySession = null;
    f.store.activeHost.signal = 'connected';
    await f.tick();
    assert.deepEqual(f.scrolls, []);
    f.store.readySession = f.page.sessionId;
    await f.drain();
    assert.equal(f.scrolls.length, 1);
  }
});

test('readiness lost between selecting and measuring a row waits for the replacement snapshot', async t => {
  const f = setup(t);
  f.page.aboutToAppear();
  await f.tick();
  assert.equal(f.page.searchRowId, 'hit');
  f.store.readySession = null;
  await f.tick();
  assert.deepEqual(f.scrolls, []);
  assert.equal(f.page.searchRowId, '');
  f.install([entry('new')], 10);
  f.store.readySession = f.page.sessionId;
  f.respond = () => f.install([entry('hit'), entry('new')]);
  await f.drain();
  assert.equal(f.requests.length, 1);
  assert.equal(f.scrolls.length, 1);
});

test('content-driven scroll callbacks keep a pending search active in every scroll state', async t => {
  for (const state of Object.values(ScrollState)) {
    const f = setup(t);
    f.atEnd = true;
    f.page.aboutToAppear();
    await f.tick();
    f.page.didScroll(120, state);
    assert.equal(f.page.searching, true);
    assert.equal(f.page.followReplies, false);
    await f.drain();
    assert.equal(f.scrolls.length, 1);
  }
});

test('unchanged cursors and request failures stop without retrying', async t => {
  for (const failure of [false, true]) {
    const f = setup(t, [], 10);
    f.respond = () => { if (failure) throw new Error('unavailable'); };
    f.page.aboutToAppear();
    await f.drain();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.scrolls, []);
  }
});

test('empty advancing pages stop at the page budget', async t => {
  const f = setup(t, [], 100);
  f.respond = () => f.install([], f.store.activeThread.older - 1);
  f.page.aboutToAppear();
  await f.drain();
  assert.equal(f.requests.length, 20);
  assert.deepEqual(f.scrolls, []);
  f.install([entry('hit')]);
  assert.equal(f.timers.size, 0);
});

test('readiness, in-flight history and missing layout all expire after 30 seconds', async t => {
  for (const state of ['readiness', 'history', 'layout']) {
    const f = setup(t, state === 'layout' ? [entry('hit')] : [], 100);
    if (state === 'readiness') f.store.readySession = null;
    if (state === 'layout') f.layoutReady = false;
    let finish;
    if (state === 'history') f.respond = () => new Promise(resolve => { finish = resolve; });
    f.page.aboutToAppear();
    await f.drain();
    assert.equal(f.page.searching, false);
    assert.deepEqual(f.scrolls, []);
    if (finish) {
      f.install([entry('hit')]);
      finish();
      await Promise.resolve();
      assert.equal(f.timers.size, 0);
    }
  }
});

test('exhausted history, offline hosts and non-rendered entries terminate', async t => {
  for (const state of ['exhausted', 'offline', 'plan']) {
    const f = setup(t, state === 'plan' ? [entry('hit', 'plan')] : [], state === 'exhausted' ? undefined : 10);
    if (state === 'offline') f.store.activeHost.signal = 'offline';
    f.page.aboutToAppear();
    await f.drain();
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.scrolls, []);
  }
});

test('target replacement, clearing, session changes and disappearance invalidate queued work', async t => {
  for (const action of ['replace', 'clear', 'session', 'disappear', 'touch']) {
    const f = setup(t, [entry('hit'), entry('other')]);
    f.page.aboutToAppear();
    const stale = [...f.timers.values()][0].callback;
    if (action === 'replace' || action === 'clear') {
      f.page.searchEntryId = action === 'replace' ? 'other' : '';
      f.page.searchChanged();
    } else if (action === 'session') {
      f.page.sessionId = 'host/other';
      f.store.activeSessionId = f.page.sessionId;
      f.install([entry('other')]);
      f.page.searchEntryId = '';
      f.page.resetScroll();
    } else if (action === 'disappear') f.page.aboutToDisappear();
    else f.page.cancelSearch();
    stale();
    await f.drain();
    assert.deepEqual(f.scrolls, action === 'replace' ? [{ xOffset: 0, yOffset: 224 }] : action === 'session' ? ['bottom'] : []);
    if (action === 'replace') assert.equal(f.measured[0], 'transcript:host%2Fsession:other');
  }
});

test('a search cancels a queued follow-to-bottom scroll', async t => {
  const f = setup(t);
  f.page.searchEntryId = '';
  f.page.aboutToAppear();
  const bottom = [...f.timers.values()][0].callback;
  f.page.searchEntryId = 'hit';
  f.page.searchChanged();
  bottom();
  await f.drain();
  assert.deepEqual(f.scrolls, [{ xOffset: 0, yOffset: 224 }]);
});

test('programmatic arrival at the bottom keeps search focus until the user scrolls there', async t => {
  const f = setup(t);
  f.atEnd = true;
  f.page.aboutToAppear();
  await f.drain();
  f.page.didScroll(200, ScrollState.Idle);
  assert.equal(f.page.followReplies, false);
  f.page.didScroll(10, ScrollState.Scroll);
  assert.equal(f.page.followReplies, true);
  f.atEnd = false;
  f.page.didScroll(-10, ScrollState.Fling);
  assert.equal(f.page.followReplies, false);
});

test('touch cancellation lets user scrolling take over and normal transcript taps preserve following', async t => {
  const f = setup(t);
  f.page.aboutToAppear();
  f.page.cancelSearch(); // The transcript's TouchType.Down handler runs before scrolling.
  f.page.didScroll(-10, ScrollState.Scroll);
  await f.drain();
  assert.deepEqual(f.scrolls, []);
  f.page.followReplies = true;
  f.page.cancelSearch();
  assert.equal(f.page.followReplies, true);
});

test('manual history preserves its anchor and cancels stale restoration on navigation', async t => {
  for (const cancel of [false, true]) {
    const f = setup(t, [entry('new')], 100);
    f.page.searchEntryId = '';
    f.page.contentHeight = 300;
    let finish;
    f.respond = () => new Promise(resolve => { finish = resolve; });
    const loading = f.page.older();
    f.install([entry('old'), entry('new')]);
    f.page.contentHeight = 500;
    if (cancel) f.page.aboutToDisappear();
    finish();
    await loading;
    await f.drain();
    assert.deepEqual(f.scrolls, cancel ? [] : [{ xOffset: 0, yOffset: 240 }]);
  }
});

test('a long user hit expands on mount or target change and remains user-collapsible', () => {
  const methods = componentMethods('../main/ets/components/ThreadEntryView.ets', '  @Builder');
  const EntryView = new Function(methods + '\nreturn ThreadEntryView;')();
  const view = new EntryView();
  view.searchTarget = true;
  view.aboutToAppear();
  assert.equal(view.expanded, true);
  view.searchTarget = false;
  view.revealSearchHit();
  view.expanded = false;
  assert.equal(view.expanded, false);
  view.searchTarget = true;
  view.revealSearchHit();
  assert.equal(view.expanded, true);
});
