import test from 'node:test';
import assert from 'node:assert/strict';
import { composerControls, waitingPermission } from '../../../kettu_kit/src/main/ets/index.ts';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { setup, readyTile, record, permission, tick } from './parity/composer-fixture.mjs';

for (const status of ['ready', 'failed', 'closed', 'running', 'awaiting_permission']) {
  const id = ['running', 'awaiting_permission'].includes(status) ? 'C-S02' : 'C-S01';
  test(`${id} ${status} sends trimmed content exactly once`, async t => {
    const f = setup(t, { status });
    f.store.setDraft(f.id, ' 你好 ');
    assert.equal(await f.store.sendMessage(f.id, f.store.activeDraft.text), true);
    assert.deepEqual(f.methods(), [id === 'C-S02' ? 'sessions.queue' : 'sessions.prompt']);
    assert.deepEqual(f.calls[0].params, { sessionId: 's1', content: [{ type: 'text', text: '你好' }] });
    assert.equal(f.store.activeDraft.text, '');
    const controls = composerControls(status, false, true, true, true, [], false, false);
    assert.equal(controls.separateStop, id === 'C-S02');
  });
}

test('C-S05 sendNow without an acknowledged queue item stops after queue', async t => {
  const f = setup(t, { status: 'running' });
  f.respond = () => ({});
  assert.equal(await f.store.sendMessage(f.id, '你好', 'now'), true);
  assert.deepEqual(f.methods(), ['sessions.queue']);
});

for (const status of ['ready', 'running']) {
  for (const state of ['none', 'uploading', 'failed', 'ready']) {
    test(`C-S06 whitespace with ${state} attachments while ${status}`, async t => {
      const f = setup(t, { status });
      const tiles = state === 'none' ? [] : state === 'ready' ? [readyTile()]
        : [{ key: 'upload', name: 'notes.txt', ...(state === 'failed' ? { error: 'upload_failed' } : {}) }];
      f.setTiles(tiles);
      f.store.setDraft(f.id, ' \n ');
      const controls = composerControls(status, false, tiles.length > 0,
        f.store.canSend(f.id) && attachmentsReady(tiles), true, [], false, false);
      assert.equal(controls.action, status === 'running' ? state === 'ready' ? 'queue' : 'stop' : 'send');
      assert.equal(await f.store.sendMessage(f.id, ' \n '), state === 'ready');
      assert.equal(f.calls.length, state === 'ready' ? 1 : 0);
      if (state === 'ready') assert.deepEqual(f.calls[0].params.content,
        [{ type: 'ref', ref: { kind: 'attachment', attachment: record } }]);
    });
  }
}

for (const fails of [false, true]) {
  test(`C-S07 Stop ${fails ? 'failure' : 'success'} preserves draft`, async t => {
    const f = setup(t, { status: 'running' });
    f.store.setDraft(f.id, 'Keep this');
    if (fails) f.fail = () => Error('cancel refused');
    await f.store.sessionAction(f.id, 'cancel');
    assert.deepEqual(f.methods(), ['sessions.cancel']);
    assert.deepEqual(f.calls[0].params, { sessionId: 's1' });
    assert.equal(f.store.activeDraft.text, 'Keep this');
    assert.equal(f.store.sessionIssue, fails ? 'action' : '');
  });
}

for (const echoed of [false, true]) {
  test(`C-S08 ${echoed ? 'safety regression for acknowledged echo' : 'iOS parity for rejected prompt'} preserves new text`, async t => {
    const f = setup(t);
    const pending = Promise.withResolvers();
    f.respond = () => pending.promise;
    f.store.setDraft(f.id, ' 你好 ');
    f.setTiles([readyTile()]);
    const sending = f.store.sendMessage(f.id, ' 你好 ');
    f.store.setDraft(f.id, '新稿');
    if (echoed) {
      f.wire.receive({ type: 'event', event: { type: 'session.patches', batch: {
        sessionId: 's1', seq: 1, patches: [{ op: 'entry.add', entry: {
          id: 'echo', kind: 'user', device: { id: 'phone' }, content: [{ type: 'text', text: '你好' },
            { type: 'ref', ref: { kind: 'attachment', attachment: record } }],
        } }],
      } } });
    }
    pending.reject(Error('Host rejected prompt'));
    assert.equal(await sending, false);
    assert.equal(f.store.activeDraft.text, echoed ? '新稿' : ' 你好 \n新稿');
    assert.equal(f.store.activeTiles.length, echoed ? 0 : 1);
    assert.equal(f.store.activeThread.entries.some(entry => entry.id.startsWith('optimistic:')), false);
    assert.equal(f.store.sessionIssue, 'send');
  });
}

for (const failedMethod of ['sessions.queue', 'sessions.sendNow']) {
  test(`C-S09 ${failedMethod} failure respects host acceptance`, async t => {
    const f = setup(t, { status: 'running' });
    f.store.setDraft(f.id, '你好');
    f.setTiles([readyTile()]);
    f.respond = request => {
      if (request.method === 'sessions.queue') {
        f.patch({ queue: [{ id: 'q1', content: request.params.content }] });
        return { itemId: 'q1' };
      }
      return null;
    };
    f.fail = request => request.method === failedMethod ? Error('refused') : null;
    assert.equal(await f.store.sendMessage(f.id, '你好', 'now'), false);
    const accepted = failedMethod === 'sessions.sendNow';
    assert.equal(f.store.activeDraft.text, accepted ? '' : '你好');
    assert.equal(f.store.activeTiles.length, accepted ? 0 : 1);
    assert.deepEqual(f.methods(), accepted ? ['sessions.queue', 'sessions.sendNow'] : ['sessions.queue']);
    assert.equal(f.store.activeThread.entries.length, 0);
    assert.deepEqual(f.store.activeThread.queuedMessages.map(item => item.id), accepted ? ['q1'] : []);
    assert.equal(f.store.sessionIssue, 'send');
  });
}

for (const kinds of [['reject_always', 'reject_once'], ['reject_once', 'reject_always']]) {
  test(`C-S10 deny preference with ${kinds.join(',')}`, async t => {
    const f = setup(t, { status: 'awaiting_permission', entries: [permission({ kinds })] });
    assert.equal(waitingPermission(f.store.activeThread.entries), true);
    assert.equal(await f.store.sendMessage(f.id, '你好', 'deny'), true);
    assert.equal(f.calls[0].params.optionId, 'reject_once');
    assert.equal(f.calls[0].params.requestId, 'p1');
  });
}

for (const note of [false, true]) {
  for (const count of [0, 1]) {
    test(`${note ? 'C-S12' : 'C-S11'} denial note=${note} attachments=${count}`, async t => {
      const f = setup(t, { status: 'awaiting_permission', entries: [permission({ note })] });
      if (count) f.setTiles([readyTile()]);
      f.store.setDraft(f.id, ' 你好 ');
      assert.equal(await f.store.sendMessage(f.id, ' 你好 ', 'deny'), true);
      const noteOnly = note;
      assert.deepEqual(f.methods(), noteOnly ? ['permissions.respond']
        : ['permissions.respond', 'sessions.queue', 'sessions.sendNow']);
      assert.equal(f.calls[0].params.note, noteOnly ? '你好' : undefined);
      if (count && !note) assert.deepEqual(f.calls[1].params.content[1], { type: 'ref', ref: { kind: 'attachment', attachment: record } });
      assert.equal(f.store.activeDraft.text, '');
    });
  }
}

test('C-S12 safety regression keeps an attachment recoverable unless the host received it', async t => {
  const f = setup(t, { status: 'awaiting_permission', entries: [permission({ note: true })] });
  f.setTiles([readyTile()]);
  f.store.setDraft(f.id, '你好');
  await f.store.sendMessage(f.id, '你好', 'deny');
  const delivered = f.calls.some(call => call.params.content?.some(part => part.ref?.attachment?.id === record.id));
  assert.ok(delivered || f.store.activeTiles.some(tile => tile.record?.id === record.id),
    'An attachment omitted from the permission note remains recoverable');
});

for (const danger of [false, true]) {
  test(`C-S13 no reject-kind option, danger=${danger}`, async t => {
    const entry = { id: 'p', kind: 'tool', permission: { requestId: 'p1', options: [
      { id: 'custom', kind: 'custom', name: 'Custom', ...(danger ? { tone: 'danger' } : {}) },
    ] } };
    const f = setup(t, { status: 'awaiting_permission', entries: [entry] });
    f.store.setDraft(f.id, '你好');
    await f.store.sendMessage(f.id, '你好', 'deny');
    assert.deepEqual(f.methods(), [], 'Without an iOS reject kind, deny returns before making an RPC');
    assert.equal(f.store.activeDraft.text, '你好');
  });
}

test('C-S14 reconnecting permission reply attempts the permission response and recovers failure', async t => {
  const f = setup(t, { status: 'awaiting_permission', signal: 'reconnecting', entries: [permission()] });
  const controls = composerControls('awaiting_permission', true, true, f.store.canSend(f.id), false, [], false, false);
  f.fail = () => Error('offline');
  f.store.setDraft(f.id, '你好');
  await f.store.sendMessage(f.id, '你好', controls.action === 'deny' ? 'deny' : 'send');
  assert.deepEqual(f.methods(), ['permissions.respond']);
  assert.equal(f.store.activeDraft.text, '你好');
});

for (const ordinary of [true, false]) {
  test(`C-Q01 skips internal, approval and completion queue items, ordinary=${ordinary}`, t => {
    const f = setup(t, { status: 'running', session: { queue: [
      { id: 'q1', kettu: true, content: [{ type: 'text', text: 'internal' }] },
      { id: 'q2', approval: true, content: [{ type: 'text', text: 'approval' }] },
      { id: 'q3', from: { sessionId: 'child', ended: true }, content: [{ type: 'text', text: 'done' }] },
      ...(ordinary ? [{ id: 'q4', content: [{ type: 'text', text: 'ordinary' }] }] : []),
    ] } });
    const control = composerControls('running', false, false, true, true, f.store.activeThread.queuedMessages, false, false);
    assert.equal(control.action, ordinary ? 'sendQueued' : 'stop');
    assert.equal(control.item?.id, ordinary ? 'q4' : undefined);
    assert.equal(control.separateStop, ordinary);
  });
}

for (const blocker of ['paused', 'permission', 'upload']) {
  test(`C-Q02 ${blocker} prevents automatic queue promotion`, () => {
    const controls = composerControls('running', blocker === 'permission', blocker === 'upload',
      blocker !== 'upload', true, [{ id: 'q1', text: 'queued', sendable: true }], blocker === 'paused', false);
    assert.equal(controls.action, 'stop');
    assert.equal(controls.item, undefined);
  });
}

for (const kind of ['terminal', 'device']) {
  test(`C-Q03 ${kind}-only queue item can be promoted without text`, t => {
    const f = setup(t, { status: 'running', session: { queue: [{ id: 'q1', content: [
      { type: 'ref', ref: { kind, [kind === 'terminal' ? 'terminalId' : 'deviceId']: 'ref1', name: 'Reference' } },
    ] }] } });
    const controls = composerControls('running', false, false, true, true, f.store.activeThread.queuedMessages, false, false);
    assert.equal(controls.action, 'sendQueued');
    assert.equal(controls.item.id, 'q1');
  });
}

test('C-Q04 serializes sendNow and permits retry after a rejection', async t => {
  const f = setup(t, { status: 'running', session: { queue: ['q1', 'q2'].map(id => ({
    id, content: [{ type: 'text', text: id }],
  })) } });
  const pending = Promise.withResolvers();
  f.respond = () => pending.promise;
  const first = f.store.queueAction(f.id, { id: 'q1' }, 'sendNow');
  await f.store.queueAction(f.id, { id: 'q2' }, 'sendNow');
  assert.deepEqual(f.calls.map(c => c.params.itemId), ['q1']);
  assert.equal(f.store.queuedSend, 'q1');
  pending.reject(Error('refused'));
  await first;
  assert.equal(f.store.queuedSend, '');
  assert.deepEqual(f.store.activeThread.queuedMessages.map(item => item.id), ['q1', 'q2']);
  f.respond = () => null;
  await f.store.queueAction(f.id, { id: 'q1' }, 'sendNow');
  assert.deepEqual(f.calls.map(c => c.params.itemId), ['q1', 'q1']);
});

for (const kind of ['text', 'text+attachment', 'attachment']) for (const fails of [false, true]) {
  for (const check of ['iOS action', 'safety regression for content recovery']) {
    test(`C-Q05 ${check} for edit ${kind}, unqueue fails=${fails}`, async t => {
      const content = kind === 'attachment' ? [] : [{ type: 'text', text: '历史稿' }];
      if (kind !== 'text') content.push({ type: 'ref', ref: { kind: 'attachment', attachment: record } });
      const f = setup(t, { session: { queue: [{ id: 'q1', content }] } });
      f.store.setDraft(f.id, '旧稿');
      const item = f.store.activeThread.queuedMessages[0];
      if (fails) f.fail = () => Error('unqueue rejected');
      else f.respond = request => {
        if (request.method === 'sessions.unqueue') f.patch({ queue: [] });
        return null;
      };
      await f.store.queueAction(f.id, item, 'edit');
      if (check === 'safety regression for content recovery') {
        assert.ok(f.store.activeDraft.text.includes('旧稿'));
        if (kind !== 'attachment') assert.ok(f.store.activeDraft.text.includes('历史稿') ||
          f.store.activeThread.queuedMessages.some(row => row.text.includes('历史稿')));
        if (kind !== 'text') assert.ok(f.store.activeTiles.some(tile => tile.record?.id === record.id) ||
          f.store.activeThread.queuedMessages.some(row => row.attachments?.some(attachment => attachment.id === record.id)),
        'The host removes an acknowledged unqueue item, so its attachments need another recoverable owner');
        return;
      }
      assert.deepEqual(f.methods(), ['sessions.unqueue']);
      assert.deepEqual(f.calls[0].params, { sessionId: 's1', itemId: 'q1' });
      if (!fails && kind !== 'attachment') assert.equal(f.store.activeDraft.text, '历史稿\n旧稿');
      // Failed unqueue retains the authoritative item without requiring duplicate draft text.
      if (fails) {
        assert.equal(f.store.activeThread.queuedMessages[0].id, 'q1');
        assert.equal(f.store.sessionIssue, 'action');
      }
    });
  }
}

for (const status of ['ready', 'running']) for (const action of ['sendNow', 'resumeQueue']) {
  test(`C-Q06 paused queue ${status} ${action}`, async t => {
    const f = setup(t, { status, session: { queuePaused: true } });
    if (action === 'sendNow') await f.store.queueAction(f.id, { id: 'q1' }, action);
    else await f.store.sessionAction(f.id, action);
    assert.deepEqual(f.methods(), ['sessions.' + action]);
    assert.equal(f.calls[0].params.sessionId, 's1');
  });
}

for (const gate of ['ready', 'background', 'not-live']) {
  test(`C-Q07 iOS reconnect replay remains ordered with ${gate}`, async t => {
    const f = setup(t, { signal: 'reconnecting' });
    for (const text of ['A', 'B']) assert.equal(await f.store.sendMessage(f.id, text), true);
    assert.deepEqual(f.methods(), []);
    f.store.hosts[0].signal = 'connected';
    f.store.foreground = gate !== 'background';
    if (gate === 'not-live') f.store.readySession = '';
    await f.store.flushHeld(f.id);
    assert.deepEqual(f.methods(), ['sessions.queue', 'sessions.queue']);
    assert.deepEqual(f.calls.map(c => c.params.content[0].text), ['A', 'B']);
    assert.deepEqual(f.storage.readDraft(f.id).held.map(item => item.text), []);
  });
}

test('C-Q08 failed replay of A still attempts B and keeps both messages recoverable', async t => {
  const f = setup(t, { signal: 'reconnecting' });
  for (const text of ['A', 'B']) await f.store.sendMessage(f.id, text);
  f.store.hosts[0].signal = 'connected';
  f.fail = () => {
    f.store.hosts[0].signal = 'offline';
    return Error('offline');
  };
  await f.store.flushHeld(f.id);
  assert.deepEqual(f.calls.map(call => call.params.content[0].text), ['A', 'B']);
  const draft = f.store.loadDraft(f.id);
  for (const text of ['A', 'B']) assert.ok(draft.text.includes(text) || draft.held.some(item => item.text === text));
});

test('C-Q09 accepted delivery with failed persistence requires confirmation after restart', async t => {
  const f = setup(t, { signal: 'reconnecting' });
  await f.store.sendMessage(f.id, 'A');
  f.store.hosts[0].signal = 'connected';
  const durable = new Map(f.storage.saved);
  const realWrite = f.storage.saved.set.bind(f.storage.saved);
  f.storage.saved.set = (id, value) => {
    if (!f.storage.failFlush) durable.set(id, value);
    return realWrite(id, value);
  };
  f.respond = () => { f.storage.failFlush = true; return { itemId: 'q1' }; };
  await f.store.flushHeld(f.id);
  assert.equal(f.calls.length, 1);
  const { storageFixture } = await import('./parity/composer-fixture.mjs');
  const restored = setup(t, { storage: storageFixture(durable) });
  assert.equal(restored.store.loadDraft(restored.id).text, 'A');
  assert.equal(restored.store.loadDraft(restored.id).held.length, 0);
  assert.equal(restored.store.sessionIssue, 'delivery');
  await restored.store.flushHeld(restored.id);
  assert.equal(restored.calls.length, 0);
});

test('C-Q10 failed held removal is restored and can be retried', async t => {
  const f = setup(t, { signal: 'reconnecting' });
  await f.store.sendMessage(f.id, 'A');
  const item = f.store.activeDraft.held[0];
  f.storage.failFlush = true;
  await f.store.removeHeld(f.id, item.id);
  assert.equal(f.store.activeDraft.held[0].id, item.id);
  assert.equal(f.store.sessionIssue, 'draft');
  f.storage.failFlush = false;
  await f.store.removeHeld(f.id, item.id);
  assert.deepEqual(f.store.activeDraft.held, []);
});

test('C-L04 exhausted limit still submits and restores a host-rejected prompt', async t => {
  const f = setup(t);
  f.store.usageLimitHosts = [{ id: 'h1', agents: [{ id: 'codex', limits: [{ state: 'reached', usedPercent: 100 }] }] }];
  f.store.setDraft(f.id, '你好');
  f.fail = () => Error('out_of_credit');
  assert.equal(f.store.canSend(f.id), true);
  assert.equal(await f.store.sendMessage(f.id, '你好'), false);
  assert.deepEqual(f.methods(), ['sessions.prompt']);
  assert.equal(f.store.activeDraft.text, '你好');
  assert.equal(f.store.sessionIssue, 'send');
});
