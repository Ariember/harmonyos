import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { fixture, screen, visible, absent, click, change, settle, agent, human, rawSession } from './parity/entries-fixture.mjs';
import { seedTask, taskSession } from './parity/entries-records.mjs';

async function detail(t, options = {}) {
  const f = fixture(t, options);
  const routes = [];
  const ui = await screen(t, 'SessionDetailPage', { store: f.store, sessionId: f.id,
    onOpenSession: id => routes.push(id), onOpenBot: (host, bot) => routes.push([host, bot]),
    onBack: () => routes.push('back') });
  return { ...f, ui, routes };
}
async function menu(t, options = {}) {
  const f = await detail(t, options);
  await click(f.ui, 'Search repair');
  return f;
}

for (const dismiss of ['title', 'outside']) test(`M01 title menu shows agent/model/tokens and dismisses by ${dismiss}`, async t => {
  const f = await menu(t, { session: { model: 'gpt-5', tokensUsed: 1234 } });
  visible(f.ui, 'Codex');
  assert.ok(f.ui.texts().some(text => text.includes('gpt-5')));
  assert.ok(f.ui.texts().some(text => text.includes('1,234') || text.includes('1234')));
  assert.ok(f.ui.nodes().some(node => ['Scroll', 'List'].includes(node.type)), 'menu must scroll');
  if (dismiss === 'title') await click(f.ui, 'Search repair');
  else {
    const outside = f.ui.nodes().find(node => node.attrs.onClick && node.attrs.backgroundColor === f.ui.instance.palette.scrim);
    assert.ok(outside, 'outside dismissal target');
    await f.ui.click(outside);
  }
  absent(f.ui, 'Rename…');
  assert.deepEqual(f.calls, []);
});

test('M02 child navigates to same-host parent and hides independent management', async t => {
  const f = await menu(t, { session: { parentId: 'parent' } });
  f.store.sessions.push({ ...f.store.activeSummary, id: 'H/parent', title: 'Parent' });
  f.ui.refresh();
  absent(f.ui, 'Pin'); absent(f.ui, 'Archive'); absent(f.ui, 'Remove worktree…');
  await click(f.ui, 'Back to Parent');
  assert.deepEqual(f.routes, ['H/parent']);
});

test('M03 subagent title identifies owner and composer is read-only', async t => {
  const f = await detail(t, { session: { origin: 'subagent', parentId: 'parent', status: 'running' } });
  visible(f.ui, 'Subagent');
  assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0);
  await click(f.ui, 'Search repair');
  absent(f.ui, 'Rename…'); absent(f.ui, 'Archive');
});

for (const entry of ['title', 'breadcrumb']) for (const existingTask of [false, true]) {
  test(`M04 task step ${entry} returns to task-1 with existingTask=${existingTask}`, async t => {
    const f = fixture(t, { session: taskSession() });
    seedTask(f, 'H');
    const ui = await screen(t, 'Index', { store: f.store, viewportWidth: 390 });
    if (existingTask) {
      // Establish the previous screen through its actual task entry.
      f.store.closeSession(); ui.refresh();
      await click(ui, 'Review task'); await click(ui, 'Review step');
    } else {
      ui.instance.openStandaloneSession(f.id); await settle(); ui.refresh();
    }
    visible(ui, 'Review step'); visible(ui, 'task/review');
    if (entry === 'title') {
      await click(ui, 'Review step');
      absent(ui, 'Pin'); absent(ui, 'Archive'); absent(ui, 'Delete…');
      await click(ui, 'Open Review task');
    } else await click(ui, 'Back to Review task');
    visible(ui, 'Review task');
    const taskReads = f.rpc('tasks.get');
    assert.ok(taskReads.length > 0, 'the destination task is loaded');
    assert.ok(taskReads.every(call => call.hostId === 'H' && call.params.taskId === 'task-1'));
    if (existingTask) {
      await click(ui, 'Back');
      assert.equal(ui.instance.overlayRoute, 'none', 'returning to the existing task must pop the step');
      absent(ui, 'Back to Review task');
    }
  });
}

for (const botExists of [false, true]) for (const refused of [false, true]) {
  test(`M05 Bot work session botExists=${botExists} refused=${refused}`, async t => {
    const f = await detail(t, { session: { origin: 'bot_work', bot: { botId: 'bot-1', role: 'work', requestId: 'work-1' } } });
    if (botExists) f.store.bots.push({ id: 'bot-1', hostId: 'H', name: 'Helper' });
    f.replies.set('bots.detachSession', () => {
      if (refused) throw new Error('Host refused');
      return {};
    });
    await click(f.ui, 'Search repair');
    if (botExists) visible(f.ui, 'Open Bot chat'); else absent(f.ui, 'Open Bot chat');
    await click(f.ui, 'Move to regular session');
    assert.equal(f.calls.filter(call => call.params?.sessionId === 'S').length, 1);
    if (refused) assert.ok(f.ui.texts().some(text => text.includes('refused')));
  });
}
test('M05 Bot main chat exposes its own management menu', async t => {
  const f = fixture(t);
  f.store.bots = [parseBotView({ id: 'bot-1', name: 'Helper', handle: 'helper', agentId: 'codex',
    mainSessionId: 'S', paused: false, avatar: { kind: 'preset', preset: 'fox', palette: 'amber' } }, 'H')];
  const ui = await screen(t, 'BotChatPage', { store: f.store, hostId: 'H', botId: 'bot-1' });
  await click(ui, 'More');
  visible(ui, 'Pause'); visible(ui, 'Reset chat');
});

for (const finish of ['onSubmit', 'onBlur']) for (const [input, expected, count] of [
  ['  修复搜索  ', '修复搜索', 1], ['   ', null, 1], ['Search repair', 'Search repair', 0],
]) test(`M06 rename ${finish} ${JSON.stringify(input)}`, async t => {
  const f = await menu(t);
  await click(f.ui, 'Rename…');
  change(f.ui, 'TextInput', input);
  const inputNode = f.ui.nodes().find(node => node.type === 'TextInput');
  assert.equal(typeof inputNode.attrs[finish], 'function');
  inputNode.attrs[finish]();
  await settle(); f.ui.refresh();
  const calls = f.rpc('sessions.rename');
  assert.equal(calls.length, count);
  if (count) assert.deepEqual(calls[0].params, { sessionId: 'S', title: expected });
});

for (const pinnedAt of [undefined, 10]) test(`M07 pin toggle pinnedAt=${pinnedAt}`, async t => {
  const f = await menu(t, { session: { pinnedAt } });
  await click(f.ui, pinnedAt === undefined ? 'Pin' : 'Unpin');
  assert.equal(f.rpc('sessions.pin').length, 1);
  assert.deepEqual(f.rpc('sessions.pin')[0].params, { sessionId: 'S', pinned: pinnedAt === undefined });
});

for (const capability of [true, false, undefined]) for (const refused of [false, true]) {
  test(`M08 Fork capability=${capability} refused=${refused}`, async t => {
    const f = await detail(t, { thread: { capabilities: { forkSession: capability } } });
    f.replies.set('sessions.fork', () => { if (refused) throw new Error('Fork refused'); return { id: 'forked', agentId: 'codex', status: 'ready' }; });
    await click(f.ui, 'Search repair');
    if (capability === false) { absent(f.ui, 'Fork'); assert.equal(f.calls.length, 0); return; }
    await click(f.ui, 'Fork');
    assert.equal(f.rpc('sessions.fork').length, 1);
    assert.equal(f.rpc('sessions.fork')[0].params.sessionId, 'S');
    assert.deepEqual(f.routes, refused ? [] : ['H/forked']);
  });
}

test('M09 New sub-session carries source host and parent', async t => {
  const f = await menu(t);
  await click(f.ui, 'New sub-session');
  const form = f.ui.nodes().find(node => node.type.includes('SubSession'));
  assert.ok(form, 'new sub-session form');
  assert.equal(form.args[0].hostId, 'H');
  assert.equal(form.args[0].parentId, 'S');
});

for (const attention of ['unread', 'read', 'needs_you']) test(`M10 attention=${attention}`, async t => {
  const f = await menu(t, { session: { attention } });
  await click(f.ui, attention === 'unread' ? 'Mark as read' : 'Mark as unread');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].params.sessionId, 'S');
  assert.equal(f.calls[0].method, 'sessions.markUnread');
  assert.equal(f.calls[0].params.unread, attention !== 'unread');
});

for (const muted of [undefined, false, true]) test(`M11 notification choice muted=${muted}`, async t => {
  const f = await menu(t, { session: { muted } });
  if (muted === undefined) { absent(f.ui, 'Mute'); absent(f.ui, 'Unmute'); return; }
  await click(f.ui, muted ? 'Unmute' : 'Mute');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].hostId, 'H'); assert.equal(f.calls[0].params.sessionId, 'S');
});

const pr = number => ({ number, url: `https://github.com/KettuAI/harmonyos/pull/${number}`, owner: 'KettuAI', repo: 'harmonyos', state: 'open' });
for (const [name, session, labels] of [
  ['empty', { prs: [] }, []], ['one', { prs: [pr(1)] }, ['Open pull request #1']],
  ['many', { prs: [pr(1), pr(2)] }, ['Pull requests']],
  ['legacy', { pr: pr(3) }, ['Open pull request #3']],
  ['invalid legacy', { pr: { number: 4, url: 'https://example.com/pull/4' } }, []],
]) test(`M12 PR ${name}`, async t => {
  const f = await menu(t, { session });
  if (!labels.length) { absent(f.ui, 'Pull requests'); absent(f.ui, 'Open pull request #4'); return; }
  await click(f.ui, labels[0]);
  if (name === 'many') { visible(f.ui, '#1'); visible(f.ui, '#2'); await click(f.ui, 'Back'); visible(f.ui, 'Copy session ID'); }
  else assert.ok(f.ui.texts().some(text => text.includes(`pull/${name === 'legacy' ? 3 : 1}`)), 'PR target is exposed');
});

for (const status of ['running', 'awaiting_permission', 'ready', 'closed']) {
  test(`M13 Stop ${status}`, async t => {
    const f = await detail(t, { session: { status } });
    await click(f.ui, 'More');
    if (['running', 'awaiting_permission'].includes(status)) {
      await click(f.ui, 'Stop');
      assert.deepEqual(f.rpc('sessions.cancel').map(call => call.params), [{ sessionId: 'S' }]);
    } else { absent(f.ui, 'Stop'); assert.equal(f.calls.length, 0); }
  });
}

for (const [name, options, available] of [
  ['failed', { session: { status: 'failed' } }, true],
  ['session error', { session: { error: 'Failure' } }, true],
  ['last notice', { entries: [{ id: 'error', kind: 'notice', severity: 'error', title: 'Failure' }] }, true],
  ['successful', {}, false], ['running', { session: { status: 'running', error: 'Failure' } }, false],
  ['offline', { signal: 'offline', session: { status: 'failed' } }, false],
]) test(`M14 Retry ${name}`, async t => {
  const f = await detail(t, options);
  await click(f.ui, 'More');
  visible(f.ui, 'Reload');
  if (available) {
    await click(f.ui, 'Retry turn');
    assert.deepEqual(f.rpc('sessions.retry').map(call => call.params), [{ sessionId: 'S' }]);
    assert.equal(f.rpc('sessions.open').length, 0);
  } else absent(f.ui, 'Retry turn');
});

test('M15 copy raw session ID and report copying', async t => {
  const f = await menu(t);
  await click(f.ui, 'Copy session ID');
  assert.ok(f.ui.texts().some(text => text.includes('Copied')));
  assert.equal(f.calls.length, 0, 'copying is local');
});

for (const [folder, directory] of [
  ['/repo', 'cd /repo'], ['/my repo', "cd '/my repo'"], ["/sam's repo", "cd '/sam'\\''s repo'"],
  ['C:\\my repo', 'pushd "C:\\my repo"'], ['\\\\server\\share', 'pushd \\\\server\\share'],
]) for (const agentId of ['claude-code', 'codex']) test(`M16 resume ${agentId} ${folder}`, async t => {
  const f = await menu(t, { session: { agentId, folder, acpSessionId: 'acp-1' } });
  await click(f.ui, 'Copy resume command');
  assert.ok(f.ui.texts().some(text => text.includes('Copied')),
    `clipboard device probe must read ${directory} && ${agentId === 'codex' ? 'codex resume' : 'claude --resume'} acp-1`);
});
for (const [agentId, acpSessionId] of [['codex~team', 'acp'], ['other', 'acp'], ['codex', undefined]]) {
  test(`M16 unavailable resume ${agentId} id=${acpSessionId}`, async t => {
    const f = await menu(t, { session: { agentId, acpSessionId } });
    absent(f.ui, 'Copy resume command');
  });
}

for (const action of ['archive', 'undo', 'restore']) test(`M17 ${action} updates list and read-only detail`, async t => {
  const f = await detail(t, { session: { archivedAt: action === 'restore' ? 100 : undefined } });
  if (action === 'restore') {
    assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0);
    await click(f.ui, 'Restore');
  } else {
    await click(f.ui, 'Search repair'); await click(f.ui, 'Archive');
    if (action === 'undo') await click(f.ui, 'Undo');
  }
  assert.equal(f.calls.at(-1).params.sessionId, 'S');
  assert.equal(f.calls.at(-1).method, action === 'archive' ? 'sessions.archive' : 'sessions.unarchive');
});

for (const outcome of ['cancel', 'confirm', 'refused']) test(`M18 delete ${outcome}`, async t => {
  const f = await menu(t);
  f.replies.set('sessions.delete', () => { if (outcome === 'refused') throw new Error('Delete refused'); return null; });
  await click(f.ui, 'Delete…');
  assert.equal(f.rpc('sessions.delete').length, 0);
  await click(f.ui, outcome === 'cancel' ? 'Cancel' : 'Delete');
  assert.equal(f.rpc('sessions.delete').length, outcome === 'cancel' ? 0 : 1);
  assert.deepEqual(f.routes, outcome === 'confirm' ? ['back'] : []);
  if (outcome === 'refused') assert.ok(f.ui.texts().some(text => text.includes('refused')));
});

async function removal(t, inspection) {
  const f = await menu(t, { session: { worktree: { state: 'ready', path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123' } } });
  f.replies.set('worktrees.inspect', () => {
    if (inspection instanceof Error) throw inspection;
    if (inspection instanceof Promise) return inspection;
    return { exists: true, branchExists: true, head: 'abc123', uncommitted: 0, unpushed: 0, merged: true, others: [], ...inspection };
  });
  f.replies.set('git.changes', () => Array.from({ length: 10 }, (_, i) => ({ path: `file-${i}.txt`, status: 'modified', added: 1, removed: 0 })));
  await click(f.ui, 'Remove worktree…');
  return f;
}
for (const outcome of ['loading', 'failed', 'cancel']) test(`M19 worktree inspect ${outcome}`, async t => {
  const f = await removal(t, outcome === 'loading' ? new Promise(() => {}) : outcome === 'failed' ? new HostCallError('internal', 'Inspect refused') : {});
  assert.equal(f.rpc('worktrees.inspect').length, 1);
  assert.equal(f.rpc('worktrees.remove').length, 0);
  if (outcome === 'cancel') { await click(f.ui, 'Keep'); assert.equal(f.store.activeSessionId, f.id); }
  if (outcome === 'failed') visible(f.ui, 'Check again');
});
for (const [name, inspection, label] of [
  ['merged', { uncommitted: 0, merged: true, branch: 'kettu/fix' }, 'Remove worktree and branch'],
  ['unmerged', { uncommitted: 0, merged: false }, 'Remove worktree, keep branch'],
  ['uncommitted', { uncommitted: 10, merged: false }, 'Remove worktree'],
  ['unpushed', { uncommitted: 0, merged: false, unpushed: 3 }, 'Remove worktree'],
]) test(`M20 removal inspection ${name}`, async t => {
  const f = await removal(t, { ...inspection, others: [] });
  visible(f.ui, label);
  if (name === 'uncommitted') {
    assert.ok(f.ui.texts().some(text => text.includes('10 uncommitted')));
    for (let i = 0; i < 8; i++) visible(f.ui, `file-${i}.txt`);
    absent(f.ui, 'file-8.txt'); absent(f.ui, 'file-9.txt'); visible(f.ui, 'and 2 more');
  }
  if (name === 'unpushed') assert.ok(f.ui.texts().some(text => text.includes('3')));
});
for (const consent of [false, true, 'reinspect']) test(`M21 other-session stop consent ${consent}`, async t => {
  const f = await removal(t, { others: ['other'], uncommitted: 0, merged: false });
  const label = 'Remove worktree, keep branch';
  if (consent) await click(f.ui, 'Stop it and remove the worktree anyway');
  if (consent === 'reinspect') await click(f.ui, 'Check again');
  await click(f.ui, label);
  assert.equal(f.rpc('worktrees.remove').length, consent === true ? 1 : 0);
});
for (const outcome of ['conflict', 'failed', 'kept', 'gone']) test(`M22 removal result ${outcome}`, async t => {
  const f = await removal(t, { others: [], uncommitted: 0, merged: true });
  f.replies.set('worktrees.remove', () => {
    if (['conflict', 'failed'].includes(outcome)) throw new HostCallError(outcome === 'conflict' ? 'conflict' : 'internal', outcome);
    return rawSession({ worktree: { path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123', state: outcome === 'gone' ? 'gone' : 'removed' } });
  });
  await click(f.ui, 'Remove worktree and branch');
  assert.deepEqual(f.rpc('worktrees.remove')[0].params, { sessionId: 'S', branch: 'delete', expected: {
    exists: true, branchExists: true, head: 'abc123', uncommitted: 0, unpushed: 0, merged: true,
  } });
  visible(f.ui, outcome === 'conflict' ? 'Check again' : outcome === 'failed' ? 'failed' : outcome === 'kept' ?
    "Removed the worktree. Kept the branch kettu/fix, since Git couldn't confirm it was merged." : 'Removed the worktree and the branch kettu/fix');
  assert.ok(f.store.getThread(f.id), 'conversation history remains available');
});

for (const state of ['creating', 'setup', 'setup-failed']) test(`M23 initial message waiting during ${state}`, async t => {
  const f = await detail(t, { session: { worktree: { state } }, entries: [human('first', 'Implement')] });
  visible(f.ui, state === 'creating' ? 'Creating the worktree…' : state === 'setup' ? 'Preparing the worktree…' : "Couldn't prepare the worktree");
  visible(f.ui, 'Implement');
  if (state === 'creating') absent(f.ui, 'Show output'); else visible(f.ui, 'Show output');
});
for (const failure of [{ stage: 'copy', message: 'Copy refused', exitCode: null },
  { stage: 'setup', message: 'Interrupted', exitCode: null }, { stage: 'setup', message: 'Setup failed', exitCode: 17 }]) {
  for (const action of ['Show output', 'Retry', 'Skip and continue']) test(`M24 setup failure ${JSON.stringify(failure)} ${action}`, async t => {
    const f = await detail(t, { session: { worktree: { path: '/wt', branch: 'kettu/fix', base: 'main', baseOid: 'abc123',
      state: 'setup-failed', failure } }, entries: [human('first', 'Implement')] });
    f.replies.set('worktrees.setupLog', () => ({ log: 'Setup output' }));
    await click(f.ui, action);
    const method = action === 'Retry' ? 'worktrees.retrySetup' : action === 'Skip and continue' ? 'worktrees.skipSetup' : 'worktrees.setupLog';
    assert.deepEqual(f.rpc(method).map(call => [call.hostId, call.params]), [['H', { sessionId: 'S' }]]);
    if (action === 'Show output') visible(f.ui, 'Setup output');
  });
}
for (const state of ['missing', 'removed', 'gone']) test(`M25 worktree ${state} retains history and appropriate next action`, async t => {
  const f = await detail(t, { session: { worktree: { state } }, entries: [agent('history', 'Earlier result')] });
  visible(f.ui, 'Earlier result');
  if (state === 'gone') { visible(f.ui, 'Archive'); assert.equal(f.ui.nodes().filter(node => node.type === 'TextArea').length, 0); }
  else assert.ok(f.ui.texts().some(text => text.includes('next message') && text.includes('branch')));
});
