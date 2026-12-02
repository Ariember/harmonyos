import test from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentDraft } from '../main/ets/state/AttachmentDraft.ts';
import { cachePhase, resolveCacheExpiry, resolvePromptCacheSnapshot } from '../main/ets/state/PromptCacheModel.ts';
import { usageLimitsWindows, usageLimitsHolding } from '../main/ets/state/UsageLimitsModel.ts';
import { setup, storageFixture, pickerFixture, readyTile, record, tick } from './parity/composer-fixture.mjs';

const T = 1800000000000;
const MiB = 1024 * 1024;

for (const size of [20 * MiB - 1, 20 * MiB, 20 * MiB + 1]) {
  test(`C-A02 file size ${size} preserves upload failure and blocks sending`, async t => {
    const f = setup(t);
    const picker = pickerFixture({ bytes: Buffer.alloc(size, 65) });
    f.respond = () => record;
    const box = f.store.attachmentBox(f.id, f.hostId);
    await box.add({ key: 'file', name: 'data.bin' }, () => picker.prepare('file://docs/data.bin'));
    assert.equal(box.ready, size <= 20 * MiB);
    assert.equal(box.items.length, 1);
    if (size > 20 * MiB) {
      assert.ok(box.items[0].error);
      assert.equal(await f.store.sendMessage(f.id, 'hello'), false);
      assert.equal(f.calls.length, 0);
    } else {
      assert.deepEqual(box.records(), [record]);
      assert.deepEqual(f.methods(), ['attachments.add']);
    }
  });
}

for (const width of [2000, 2001]) for (const size of [3932160, 3932161]) {
  for (const format of ['JPEG', 'PNG', 'HEIC']) {
    test(`C-A03 ${format} edge=${width} bytes=${size}`, async () => {
      const mime = { JPEG: 'image/jpeg', PNG: 'image/png', HEIC: 'image/heic' }[format];
      const original = Buffer.alloc(size, 65);
      const f = pickerFixture({ width, height: 100, mime, bytes: original });
      const prepared = await f.prepare('file://docs/photo.' + { JPEG: 'jpg', PNG: 'png', HEIC: 'heic' }[format]);
      const preserved = format !== 'HEIC' && width <= 2000 && size <= 3932160;
      if (preserved) assert.deepEqual(prepared.bytes, new Uint8Array(original));
      else {
        assert.ok(prepared.bytes.byteLength < size);
        assert.ok(['image/jpeg', 'image/png'].includes(prepared.mimeType));
        assert.ok(f.pixels.some(pixel => pixel.size.width <= 2000 && pixel.size.height <= 2000));
      }
      f.assertReleased();
    });
  }
}

test('C-A03 image re-encoding failure remains visible on its tile', async t => {
  const f = setup(t);
  const picker = pickerFixture({ width: 2001, decodeError: Error('Cannot decode image') });
  const box = f.store.attachmentBox(f.id, f.hostId);
  await box.add({ key: 'image', name: 'photo.heic' }, () => picker.prepare('file://docs/photo.heic'));
  assert.equal(box.items[0].error, 'Cannot decode image');
  assert.equal(box.ready, false);
  assert.equal(await f.store.sendMessage(f.id, 'hello'), false);
});

test('C-A05 removed in-flight upload cannot resurrect and releases the returned record', async t => {
  const f = setup(t);
  const pending = Promise.withResolvers();
  f.respond = request => request.method === 'attachments.add' ? pending.promise : null;
  assert.equal(f.store.attachPaste(f.id, f.hostId, 'long text', 'en'), true);
  await tick();
  const key = f.store.activeTiles[0].key;
  f.store.removeAttachment(f.id, key);
  pending.resolve(record);
  await tick();
  assert.deepEqual(f.methods(), ['attachments.add', 'attachments.remove']);
  assert.deepEqual(f.calls[1].params, { id: record.id });
  assert.deepEqual(f.store.activeTiles, []);
});

for (const outcome of ['exists', 'missing', 'failure']) {
  test(`C-A06 restored attachment confirmation ${outcome}`, async t => {
    const storage = storageFixture(new Map([['h1/s1', JSON.stringify({
      text: '', held: [], attachments: [record], attachmentHost: 'h1',
    })]]));
    const f = setup(t, { storage });
    const pending = Promise.withResolvers();
    f.respond = () => pending.promise;
    f.store.restoreAttachments(f.id, f.hostId);
    const readyBeforeConfirmation = f.store.attachmentBox(f.id, f.hostId).ready;
    assert.equal(f.store.activeTiles[0].record.id, record.id);
    assert.deepEqual(f.methods(), ['attachments.held']);
    if (outcome === 'failure') pending.reject(Error('offline'));
    else pending.resolve(outcome === 'exists' ? [record.id] : []);
    await tick();
    assert.deepEqual(f.calls[0].params, { ids: [record.id] });
    assert.equal(f.store.activeTiles[0].error, outcome === 'missing' ? 'attachment_expired' : undefined);
    if (outcome === 'failure') {
      assert.equal(f.store.activeTiles[0].record.id, record.id);
      assert.equal(f.store.attachmentBox(f.id, f.hostId).ready, true,
        'iOS keeps a restored host record ready when confirmation fails');
    }
    if (outcome === 'missing') assert.equal(await f.store.sendMessage(f.id, ''), false);
    if (outcome === 'exists') assert.equal(f.store.attachmentBox(f.id, f.hostId).ready, true);
    assert.equal(readyBeforeConfirmation, true, 'iOS restored records are ready while confirmation is pending');
  });
}

test('C-D01 host-qualified drafts survive restart independently and empty drafts are deleted', async t => {
  const storage = storageFixture();
  const f = setup(t, { storage });
  for (const [id, text] of [['h1/s1', 'A'], ['h2/s1', 'B']]) {
    f.store.setDraft(id, text);
    assert.equal(await f.store.persistDraft(id), true);
  }
  const restarted = setup(t, { storage: storageFixture(new Map(storage.saved)) });
  assert.equal(restarted.store.loadDraft('h1/s1').text, 'A');
  assert.equal(restarted.store.loadDraft('h2/s1').text, 'B');
  restarted.store.setDraft('h1/s1', '');
  await restarted.store.persistDraft('h1/s1');
  assert.equal(restarted.storage.saved.has('h1/s1'), false);
  assert.equal(restarted.storage.readDraft('h2/s1').text, 'B');
});

for (const [kind, value] of [
  ['legacy without held', '{"text":"old"}'],
  ['invalid JSON', '{'],
  ['unknown version', '{"version":99,"drafts":{"h1/s1":{"text":"old"}}}'],
]) {
  test(`C-D02 ${kind} restores legacy text or rejects unreadable data`, t => {
    const f = setup(t, { storage: storageFixture(new Map([['h1/s1', value]])) });
    assert.deepEqual(f.store.loadDraft(f.id), { text: kind === 'legacy without held' ? 'old' : '', held: [] });
    assert.equal(f.store.sessionIssue, kind === 'legacy without held' ? '' : 'draft');
  });
}

for (const state of ['uploading', 'failed', 'ready']) {
  test(`C-D04 only host-backed ${state} attachments survive restart`, async t => {
    const f = setup(t);
    const tile = state === 'ready' ? readyTile()
      : { key: 'pending', name: 'pending.txt', ...(state === 'failed' ? { error: 'offline' } : {}) };
    f.setTiles([tile]);
    await f.store.persistDraft(f.id);
    const restarted = setup(t, { storage: storageFixture(new Map(f.storage.saved)) });
    restarted.store.connections.clear();
    restarted.store.restoreAttachments(restarted.id, restarted.hostId);
    assert.deepEqual(restarted.store.activeTiles.map(tile => tile.record), state === 'ready' ? [record] : []);
  });
}

test('C-D05 changing new-session host releases the old attachment and excludes it from creation', async t => {
  const f = setup(t);
  f.setTiles([readyTile()], 'new-session');
  f.store.setDraft('new-session', 'hello');
  f.store.hosts.push({ id: 'h2', connection: 'direct', signal: 'connected' });
  const second = setup(t, { hostId: 'h2' });
  second.respond = () => ({ id: 'new', agentId: 'codex', status: 'ready', updatedAt: 1 });
  f.store.clients.set('h2', second.store.clients.get('h2'));
  assert.equal(await f.store.createSession('h2', 'codex', null, {}, 'hello'), 'h2/new');
  await tick();
  assert.deepEqual(f.methods(), ['attachments.remove']);
  assert.equal(f.calls[0].params.id, record.id);
  assert.deepEqual(second.calls[0].params.prompt, [{ type: 'text', text: 'hello' }]);
  assert.equal(f.store.newTiles.length, 0);
});

for (const failure of ['initialize', 'flush']) {
  test(`C-D06 Harmony durability safety regression for ${failure} failure restores text and attachments`, async t => {
    const storage = storageFixture();
    const f = setup(t, { signal: 'reconnecting', storage });
    f.store.setDraft(f.id, '你好');
    f.setTiles([readyTile()]);
    if (failure === 'initialize') {
      storage.unavailable = true;
      storage.initializeDrafts({});
    } else storage.failFlush = true;
    assert.equal(await f.store.sendMessage(f.id, '你好'), false);
    assert.equal(f.store.activeDraft.text, '你好');
    assert.deepEqual(f.store.activeTiles.map(tile => tile.record), [record]);
    assert.deepEqual(f.store.activeDraft.held, []);
    assert.equal(f.store.sessionIssue, 'draft');
    assert.equal(f.calls.length, 0);
  });
}

for (const ttl of [300000, 3600000]) {
  const window = ttl === 300000 ? 60000 : 300000;
  for (const [offset, phase] of [[window + 1, 'warm'], [window, 'ending'], [1, 'ending'], [0, 'expired']]) {
    test(`C-K01 ttl=${ttl}, expiry minus ${offset}ms is ${phase}`, () => {
      const expiry = resolveCacheExpiry('codex', { lastRequestAt: T - ttl, ttl }, null, null);
      assert.equal(expiry.expiresAt, T);
      assert.equal(cachePhase(expiry, T - offset), phase);
    });
  }
}

test('C-K03 documented provider/model yields an estimated expiry', () => {
  const snapshot = resolvePromptCacheSnapshot({ usage: { used: 100, size: 1000, cache: { lastRequestAt: T - 300000 } } },
    { agentId: 'opencode', model: 'anthropic/claude-sonnet-4' }, null);
  assert.equal(snapshot.expiry.estimate, true);
  assert.equal(snapshot.expiry.expiresAt, T);
  assert.equal(cachePhase(snapshot.expiry, T), 'expired');
});

for (const [output, totals, expected, source] of [
  [1, undefined, 70, 'lastRequest'],
  [undefined, { input: 50, cacheRead: 50, output: 5 }, 50, 'sessionTotals'],
  [undefined, undefined, undefined, undefined],
]) {
  test(`C-K04 output=${output} totals=${Boolean(totals)} resolves hit=${expected}`, () => {
    const snapshot = resolvePromptCacheSnapshot({
      lastRequest: { at: T, input: 20, cacheRead: 70, cacheWrite: 10, output }, usage: { tokens: totals },
    }, { agentId: 'codex' }, null);
    assert.equal(snapshot.hit?.percent, expected);
    assert.equal(snapshot.hit?.source, source);
  });
}

test('C-K05 cacheDrop alone cannot create cache metrics', () => {
  const drop = { at: T, reason: 'expired', missedTokens: 70000 };
  const snapshot = resolvePromptCacheSnapshot({ cacheDrop: drop }, { agentId: 'codex' }, null);
  assert.equal(snapshot.hasAnyData, false);
  assert.equal(snapshot.expiry, null);
  assert.equal(snapshot.hit, null);
  assert.equal(snapshot.drop, drop);
});

for (const [percent, level] of [[69, 'ok'], [70, 'warn'], [89, 'warn'], [90, 'bad'], [99.5, 'bad']]) {
  test(`C-L01 ${percent}% has ${level} severity and rounded reached state`, () => {
    const [window] = usageLimitsWindows([{ window: 'five_hour', label: 'Session', usedPercent: percent,
      state: 'ok', resetsAt: T + 1 }], T);
    assert.equal(window.level, level);
    assert.equal(window.percent, Math.round(percent));
    assert.equal(window.reached, percent === 99.5);
  });
}

for (const reset of [T - 1, T, T + 1, null]) {
  test(`C-L02 reached window reset=${reset}`, () => {
    const [window] = usageLimitsWindows([{ window: 'five_hour', label: 'Session', usedPercent: 100,
      state: 'reached', resetsAt: reset }], T);
    assert.equal(window.percent, reset !== null && reset <= T ? 0 : 100);
    assert.equal(window.reached, reset === T + 1 || reset === null);
    assert.equal(window.level, reset !== null && reset <= T ? 'ok' : 'bad');
  });
}

for (const model of ['opus', 'sonnet', 'unknown']) {
  test(`C-L03 ${model} model filters identified foreign limits and retains unknown scope`, () => {
    const windows = ['seven_day_opus', 'seven_day_sonnet', 'five_hour', 'seven_day_future'].map(window => ({ window, label: window }));
    const filtered = usageLimitsHolding(windows, { value: model, choices: [
      { value: 'opus', name: 'Claude Opus' }, { value: 'sonnet', name: 'Claude Sonnet' },
    ] });
    assert.deepEqual(filtered.map(item => item.window), model === 'unknown' ? windows.map(item => item.window)
      : ['seven_day_' + model, 'five_hour', 'seven_day_future']);
  });
}

for (const idleOnly of [false, true]) for (const running of [false, true]) {
  for (const category of ['model', 'mode']) {
    test(`C-L06 ${category} idleOnly=${idleOnly}, running=${running} enforces store update`, async t => {
      const f = setup(t, { status: running ? 'running' : 'ready', session: { config: [{
        id: category, category, type: 'select', value: 'A', idleOnly,
        choices: [{ value: 'A', name: 'A' }, { value: 'B', name: 'B' }],
      }] } });
      f.fail = () => Error('avoid delayed override cleanup');
      await f.store.setConfig(f.id, category, 'B');
      assert.deepEqual(f.methods(), idleOnly && running ? [] : ['sessions.setConfigOption']);
      if (f.calls.length) assert.deepEqual(f.calls[0].params, { sessionId: 's1', optionId: category, value: 'B' });
    });
  }
}

for (const newer of [false, true]) {
  test(`C-L08 failed configuration rollback preserves newer selection=${newer}`, async t => {
    const f = setup(t, { session: { config: [{ id: 'model', category: 'model', type: 'select', value: 'A',
      choices: ['A', 'B', 'C'].map(value => ({ value, name: value })) }] } });
    const replies = [];
    f.respond = () => { const reply = Promise.withResolvers(); replies.push(reply); return reply.promise; };
    const first = f.store.setConfig(f.id, 'model', 'B');
    assert.equal(f.store.activeThread.config[0].value, 'B');
    const second = newer ? f.store.setConfig(f.id, 'model', 'C') : null;
    replies[0].reject(Error('B rejected'));
    await first;
    assert.equal(f.store.activeThread.config[0].value, newer ? 'C' : 'A');
    if (second) {
      replies[1].reject(Error('C rejected'));
      await second;
      assert.equal(f.store.activeThread.config[0].value, 'A');
    }
  });
}

test('C-L08 successful configuration holds its override for three seconds awaiting a patch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t, { session: { config: [{ id: 'model', category: 'model', type: 'select', value: 'A',
    choices: ['A', 'B'].map(value => ({ value, name: value })) }] } });
  await f.store.setConfig(f.id, 'model', 'B');
  t.mock.timers.tick(2999);
  assert.equal(f.store.activeThread.config[0].value, 'B');
  t.mock.timers.tick(1);
  assert.equal(f.store.activeThread.config[0].value, 'A');
});
