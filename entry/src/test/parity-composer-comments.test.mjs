import test from 'node:test';
import assert from 'node:assert/strict';
import { page, composer, render, editor, input, enabled, tick } from './parity/composer-ui-fixture.mjs';
import { setup, readyTile, storageFixture } from './parity/composer-fixture.mjs';

async function reply(f, passage, action = 'Reply') {
  const firstLine = passage.split(/\r?\n/)[0];
  const rendered = f.ui.nodes().find(node => node.args[0] === firstLine);
  assert.ok(rendered, 'The source passage is rendered before selection');
  let selectable = rendered;
  while (selectable && typeof selectable.attrs?.onTextSelectionChange !== 'function') selectable = selectable.parent;
  assert.ok(selectable, 'The source passage must expose its native text-selection callback');
  selectable.attrs.onTextSelectionChange(0, passage.length);
  f.ui.refresh();
  await f.ui.click(action);
}

for (const note of ['   ', '改这里']) for (const cached of [false, true]) {
  test(`C-B01 quote note=${JSON.stringify(note)}, cached=${cached}`, async t => {
    const passage = 'Quoted passage';
    const f = page(t, { entries: [{ id: 'answer', kind: 'agent', markdown: passage }] });
    if (cached) f.store.activeThread.cachedAt = 1800000000000;
    await reply(f, passage);
    input(f.ui, note);
    assert.equal(enabled(f.ui.find('Add')), note.trim().length > 0 && !cached);
    assert.equal(enabled(f.ui.find('Add and send')), note.trim().length > 0 && !cached);
    await f.ui.click('Cancel');
    assert.equal(f.ui.find('Add and send'), undefined);
    assert.equal(f.store.activeDraft.text, ' 你好 ');
    assert.equal(f.calls.length, 0);
  });
}

for (const distance of [50, 51]) {
  test(`C-B01 dragging quote down ${distance} points closes only above the threshold`, async t => {
    const passage = 'Quoted passage';
    const f = page(t, { entries: [{ id: 'answer', kind: 'agent', markdown: passage }] });
    await reply(f, passage);
    const drag = f.ui.nodes().find(node => node.type === 'PanGesture');
    assert.ok(drag, 'The reply box supports its dismissal drag');
    drag.attrs.onActionEnd({ offsetY: distance, offsetX: 0 });
    f.ui.refresh();
    assert.equal(Boolean(f.ui.find('Add and send')), distance <= 50);
    assert.equal(f.calls.length, 0);
  });
}

for (const status of ['ready', 'running']) {
  test(`C-B02 long CRLF quote normalizes, truncates and sends with draft while ${status}`, async t => {
    const passage = 'head\r\n\r\n\r\n' + 'x'.repeat(2100);
    const f = page(t, { status, text: '正文', entries: [{ id: 'answer', kind: 'agent', markdown: passage }] });
    await reply(f, passage);
    input(f.ui, ' 改这里 ');
    await f.ui.click('Add and send');
    await tick();
    assert.deepEqual(f.methods(), ['sessions.queue']);
    const expectedQuote = '> head\n>\n> ' + 'x'.repeat(1994) + '…';
    assert.equal(f.calls[0].params.content[0].text, expectedQuote + '\n\n改这里\n\n正文');
    assert.deepEqual(f.calls[0].params.comments, { count: 1, text: '正文' });
    assert.equal(f.store.activeDraft.text, '');
  });
}

for (const sideChat of [false, true]) for (const command of [false, true]) for (const fails of [false, true]) {
  test(`C-B03 /btw sideChat=${sideChat}, agent command=${command}, RPC fails=${fails}`, async t => {
    const f = composer(t, { text: '/btw 问题', tiles: [readyTile()], session: {
      ...(sideChat ? { sideChat: { route: 'codex', entries: [] } } : {}),
      commands: command ? [{ name: 'btw', description: 'Agent command' }] : [],
    } });
    if (fails) f.fail = () => Error('Host refused');
    await f.ui.click('Send');
    await tick();
    const side = sideChat && !command;
    assert.deepEqual(f.methods(), [side ? 'sessions.sideAsk' : 'sessions.prompt']);
    if (side) assert.deepEqual(f.calls[0].params, { sessionId: 's1', question: '问题' });
    else assert.equal(f.calls[0].params.content[0].text, '/btw 问题');
    assert.equal(f.store.activeTiles.length, side || fails ? 1 : 0);
    assert.equal(f.store.activeDraft.text, fails ? '/btw 问题' : '');
  });
}

for (const outcome of ['success', 'unknown_method', 'failure']) {
  test(`C-B04 side question ${outcome} clears input and quote before the request`, async t => {
    const passage = 'Quoted passage';
    const f = page(t, { entries: [{ id: 'answer', kind: 'agent', markdown: passage }],
      session: { sideChat: { route: 'codex', entries: [] } } });
    await reply(f, passage, 'Side chat');
    assert.ok(f.ui.find('Remove the passage'));
    input(f.ui, 'Question');
    const pending = Promise.withResolvers();
    f.respond = () => pending.promise;
    await f.ui.click('Ask');
    assert.equal(editor(f.ui).args[0].text, '');
    assert.equal(f.ui.find('Remove the passage'), undefined);
    if (outcome === 'success') pending.resolve(null);
    else pending.reject(Error(outcome === 'failure' ? 'Side question refused' : outcome));
    await tick();
    f.ui.refresh();
    assert.deepEqual(f.methods(), ['sessions.sideAsk']);
    assert.deepEqual(f.calls[0].params, { sessionId: 's1', question: 'Question', quote: passage });
    assert.equal(editor(f.ui).args[0].text, '');
    assert.equal(f.ui.texts().includes('Side question refused'), outcome === 'failure');
    assert.equal(f.ui.texts().includes('unknown_method'), false);
  });
}

test('C-B05 quoting a multiline side answer appends Markdown to existing draft and closes side chat', async t => {
  const f = page(t, { text: '旧稿', session: { sideChat: { route: 'codex', entries: [{
    id: 'side1', question: 'Question', answer: 'First\n\nThird', status: 'answered',
    agentId: 'codex', route: 'codex', steps: [], askedAt: 1, answeredAt: 2,
  }] } } });
  await f.ui.click('Side chat');
  await f.ui.click('Quote in composer');
  assert.equal(f.store.activeDraft.text, '旧稿\n\n> First\n>\n> Third\n\n');
  assert.equal(f.ui.find('Ask'), undefined);
  assert.equal(f.calls.length, 0);
});

for (const remove of ['none', 'one', 'all']) {
  test(`C-Z04 two independent comments, remove=${remove} before send`, async t => {
    const f = page(t, { text: '正文', entries: [{ id: 'answer1', kind: 'agent', markdown: 'First passage' },
      { id: 'answer2', kind: 'agent', markdown: 'Second passage' }] });
    for (const [passage, note] of [['First passage', 'First note'], ['Second passage', 'Second note']]) {
      await reply(f, passage);
      input(f.ui, note);
      await f.ui.click('Add');
      assert.equal(f.store.activeDraft.text, '正文');
    }
    assert.ok(f.ui.find('2 comments · sent with your message below'));
    assert.ok(f.ui.find('First note'));
    assert.ok(f.ui.find('Second note'));
    if (remove === 'one') await f.ui.click('Remove comment 1');
    if (remove === 'all') await f.ui.click('Remove all');
    await f.ui.click('Send');
    await tick();
    const request = f.calls.at(-1);
    assert.equal(request.params.content[0].text, remove === 'all' ? '正文'
      : (remove === 'none' ? '> First passage\n\nFirst note\n\n' : '') + '> Second passage\n\nSecond note\n\n正文');
    assert.deepEqual(request.params.comments, remove === 'all' ? undefined : { count: remove === 'none' ? 2 : 1, text: '正文' });
  });
}

test('C-D03 restart retains text and completed attachments while discarding pending comments and agent selection', async t => {
  const f = page(t, { text: '正文', tiles: [readyTile()], entries: [{ id: 'answer', kind: 'agent', markdown: 'Quoted passage' }] });
  await reply(f, 'Quoted passage');
  input(f.ui, '未发批注');
  await f.ui.click('Add');
  await f.ui.click('Model');
  await f.ui.click('Switch agent');
  await f.ui.click('Claude');
  await f.ui.click('Summarize first');
  await f.store.persistDraft(f.id);
  const restarted = setup(t, { storage: storageFixture(new Map(f.storage.saved)) });
  assert.equal(restarted.store.loadDraft(restarted.id).text, '正文');
  restarted.store.connections.clear();
  restarted.store.restoreAttachments(restarted.id, restarted.hostId);
  assert.deepEqual(restarted.store.activeTiles.map(tile => tile.record), [readyTile().record]);
  const ui = render('SessionDetailPage', { store: restarted.store, sessionId: restarted.id });
  assert.equal(ui.find('未发批注'), undefined);
  assert.equal(ui.find('Summarize first'), undefined);
});

test('C-S08 rejected commented prompt restores comments and attachments ahead of newly typed text', async t => {
  const f = page(t, { text: ' 你好 ', tiles: [readyTile()],
    entries: [{ id: 'answer', kind: 'agent', markdown: 'Quoted passage' }] });
  await reply(f, 'Quoted passage');
  input(f.ui, '改这里');
  await f.ui.click('Add');
  const pending = Promise.withResolvers();
  f.respond = () => pending.promise;
  await f.ui.click('Send');
  input(f.ui, '新稿');
  pending.reject(Error('queue refused'));
  await tick();
  f.ui.refresh();
  assert.deepEqual(f.methods(), ['sessions.queue']);
  assert.equal(f.store.activeDraft.text, ' 你好 \n新稿');
  assert.deepEqual(f.store.activeTiles.map(tile => tile.record), [readyTile().record]);
  assert.ok(f.ui.find('改这里'));
  assert.equal(f.store.activeThread.entries.some(entry => entry.id.startsWith('optimistic:')), false);
});
