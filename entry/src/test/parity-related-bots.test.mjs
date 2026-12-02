import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { authorizedBotTargets, isBotSessionDetachEligible } from '../../../kettu_kit/src/main/ets/model/BotModels.ts';
import { bot, request, targets, storeFixture, renderRelated, visible, click, respond, snapshot } from './parity/related-fixtures.mjs';

for (const input of ['  Ship the release  ', 'Review my pending work']) {
  for (const rejected of [false, true]) {
    test(`B01 first message ${JSON.stringify(input)} ${rejected ? 'restores draft on rejection' : 'opens returned main session'}`, async () => {
      const sent = [];
      const { store, calls } = storeFixture({ async sendBotMain(...args) {
        sent.push(args);
        if (rejected) throw new Error('Host refused the message');
        return { sessionId: 'main-new' };
      } });
      const ui = await renderRelated('BotChatPage', { store, botId: 'b1' });
      await ui.instance.sendFirstMessage(input);
      assert.deepEqual(sent, [['h1', 'b1', input.trim()]]);
      assert.equal(ui.instance.sendingFirst, false);
      if (rejected) {
        assert.equal(ui.instance.firstDraft, input);
        assert.equal(ui.instance.sendError, 'Host refused the message');
        assert.deepEqual(calls, []);
      } else {
        assert.equal(ui.instance.firstDraft, '');
        assert.equal(ui.instance.activeSessionId, 'main-new');
        assert.deepEqual(calls, [['openSession', 'h1/main-new']]);
      }
    });
  }
}

for (const [title, agentId, model, worktree] of [
  ['', '', '', false], ['Named task', 'codex', '', true], ['', 'codex', 'model-a', true],
]) {
  test(`B02 dispatch ${agentId || 'Bot default'} ${model || 'default model'} worktree=${worktree} title=${title || 'derived'}`, async () => {
    const sent = [];
    const done = [];
    const { store } = storeFixture({ async dispatchBot(...args) { sent.push(args); return request({ status: 'queued' }); } });
    const ui = await renderRelated('BotQuickDispatchSheet', { store, bot: bot(), onDispatched: r => done.push(r.id), onClose: () => done.push('close') });
    Object.assign(ui.instance, { taskTitle: title, taskPrompt: '  Fix login\nWith tests  ', customAgentId: agentId, customModel: model, useWorktree: worktree });
    assert.equal(ui.instance.canSubmit(), true);
    await ui.instance.submit();
    const wire = new LiveSessions('h1', 'Desk');
    const rpc = wire.dispatchBot(sent[0][1]);
    assert.equal(sent[0][0], 'h1');
    assert.deepEqual(rpc.params, {
      botId: 'b1', targetHostId: null, projectPath: '/app', title: title || 'Fix login',
      prompt: 'Fix login\nWith tests', worktree,
      ...(agentId ? { agentId, model: model || null } : {}),
    });
    assert.deepEqual(done, ['r1', 'close']);
  });
}

for (const blocker of ['paused', 'quota', 'home offline', 'empty prompt']) {
  test(`B02 dispatch is disabled for ${blocker}`, async () => {
    const current = bot({ paused: blocker === 'paused', todayCount: blocker === 'quota' ? bot().limits.maxDaily : 0 });
    const { store } = storeFixture({ bots: [current], ...(blocker === 'home offline' ? { isHostConnected: () => false } : {}) });
    const ui = await renderRelated('BotQuickDispatchSheet', { store, bot: current });
    ui.instance.taskPrompt = blocker === 'empty prompt' ? '  ' : 'Ship app';
    assert.equal(ui.instance.canSubmit(), false);
  });
}

for (const status of ['waiting_host', 'failed', 'running']) {
  test(`B03 offline remote dispatch preserves ${status} receipt and retry target`, async () => {
    const sent = [];
    const done = [];
    const receipt = request({ status, targetHostId: 'h2', error: status === 'failed' ? 'Remote denied' : undefined });
    const { store } = storeFixture({
      async dispatchBot(...args) { sent.push(args); return receipt; },
      async retryBotRequest(...args) { sent.push(args); return request({ status: 'running', targetHostId: 'h2' }); },
    });
    const ui = await renderRelated('BotQuickDispatchSheet', { store, bot: bot(), onDispatched: r => done.push(r.id), onClose: () => done.push('close') });
    Object.assign(ui.instance, { selectedHostKey: 'h2', selectedProjectPath: '/docs', taskPrompt: 'Update docs' });
    assert.equal(ui.instance.canSubmit(), true);
    await ui.instance.submit();
    assert.equal(sent[0][1].targetHostId, 'h2');
    if (status === 'waiting_host') {
      assert.equal(ui.instance.queuedOfflineRequest.id, 'r1');
      assert.deepEqual(done, []);
      await ui.instance.retryRequest(receipt);
      assert.deepEqual(sent[1], ['h1', 'r1']);
      assert.deepEqual(done, ['r1', 'close']);
    } else if (status === 'failed') {
      assert.equal(ui.instance.failedRequest.id, 'r1');
      assert.equal(ui.instance.errorMessage, 'Remote denied');
      assert.deepEqual(done, []);
    } else assert.deepEqual(done, ['r1', 'close']);
  });
}

for (const knownHost of [true, false]) {
  test(`B04 live dispatch update merges metadata and ${knownHost ? 'opens exact remote session' : 'prevents unknown-host navigation'}`, async () => {
    const { wire, thread } = snapshot([{ id: 'dispatch', kind: 'bot_dispatch', timestamp: 1,
      requestId: 'r1', botId: 'b1', title: 'Ship app', projectPath: '/app', projectName: 'Old',
      targetHostName: 'Desk', status: 'queued', agentId: 'codex' }]);
    const live = wire.receive({ type: 'event', event: { type: 'bot.request', request: request({
      targetHostId: 'h2', targetHostName: 'Remote', projectName: 'Docs', branch: 'fix/docs',
      summary: 'Docs updated', error: 'Review required', sessionId: 'remote-work', status: 'waiting_user',
    }) } }).botRequest;
    const opened = [];
    const { store } = storeFixture({ botRequests: [live], hosts: knownHost ? [{ id: 'h1', name: 'Desk' }, { id: 'h2', name: 'Remote' }] : [{ id: 'h1', name: 'Desk' }] });
    const ui = await renderRelated('BotDispatchCard', { store, entry: thread.entries[0].botDispatch, onOpenSession: id => opened.push(id) });
    visible(ui, 'Remote'); visible(ui, 'Docs'); visible(ui, 'fix/docs'); visible(ui, 'Docs updated'); visible(ui, 'Review required');
    assert.equal(ui.instance.canOpenSession(), knownHost);
    if (knownHost) { await click(ui, 'Open session'); assert.deepEqual(opened, ['h2/remote-work']); }
    else assert.equal(ui.find('Open session'), undefined);
  });
}

for (const [status, label] of [['waiting_host', 'Dispatch now'], ['failed', 'Retry']]) {
  test(`B05 ${status} ${label} updates the original request`, async () => {
    const calls = [];
    const { store } = storeFixture({ botRequests: [request({ status })], async retryBotRequest(...args) {
      calls.push(args); this.botRequests = [request({ status: 'running' })]; return this.botRequests[0];
    } });
    const ui = await renderRelated('BotDispatchCard', { store, entry: { ...request({ status }), requestId: 'r1', agentId: 'codex' } });
    await click(ui, label);
    assert.deepEqual(calls, [['h1', 'r1']]);
    assert.equal(ui.instance.status(), 'running');
  });
}

for (const component of ['BotDispatchCard', 'BotWorkbenchSheet']) {
  for (const status of ['running', 'waiting_host']) {
    test(`B06 ${component} exposes cancellation for ${status}`, async () => {
      const calls = [];
      const { store } = storeFixture({ botRequests: [request({ status })], async cancelBotRequest(...args) { calls.push(args); return request({ status: 'cancelled' }); } });
      const ui = await renderRelated(component, { store, bot: bot(), entry: { ...request({ status }), requestId: 'r1', agentId: 'codex' } });
      if (component === 'BotDispatchCard') {
        ui.longPress('Ship app');
      }
      await click(ui, component === 'BotWorkbenchSheet' && status === 'waiting_host' ? 'Cancel' : 'Cancel request');
      assert.deepEqual(calls, [['h1', 'r1']]);
    });
  }
}

for (const [targetHostId, origin, archivedAt, expected] of [
  [null, 'bot_work', undefined, true], ['h1', 'bot_work', undefined, true],
  ['h2', 'bot_work', undefined, false], [null, 'bot_main', undefined, false], [null, undefined, 10, false],
]) {
  test(`B07 detach eligibility target=${targetHostId} origin=${origin} archived=${archivedAt}`, () => {
    assert.equal(isBotSessionDetachEligible('work1', targetHostId, 'h1', origin ? { origin } : undefined, archivedAt), expected);
  });
}

for (const component of ['BotDispatchCard', 'BotWorkbenchSheet']) {
  test(`B07 ${component} successful detach reports success and removes management affordance`, async () => {
    const calls = [];
    const { store } = storeFixture({ botRequests: [request()], async detachBotSession(...args) { calls.push(args); return true; } });
    const ui = await renderRelated(component, { store, bot: bot(), entry: { ...request(), requestId: 'r1', agentId: 'codex' } });
    if (component === 'BotDispatchCard') {
      await ui.instance.performDetach('work1');
      assert.equal(ui.instance.detachedLocally, true);
      assert.equal(ui.instance.canDetach(), false);
    } else {
      await ui.instance.performDetach(request());
      assert.ok(ui.instance.detachedSessionIds.includes('work1'));
    }
    assert.deepEqual(calls, [['h1', 'work1']]);
    assert.equal(ui.toasts.length, 1);
  });
}

for (const kind of ['permission', 'bot_change', 'question']) {
  for (const approve of (kind === 'question' ? [null] : [true, false])) {
    test(`B08 ${kind} ${approve === null ? 'open session' : approve ? 'approve' : 'decline'} routes to the selected work session`, async () => {
      const ask = { kind, hostId: 'h1', sessionId: 'work1', requestId: 'ask1', entryId: 'ask1', title: 'Run tests',
        summary: 'Run npm test', ...(kind === 'question' ? {} : { approveOptionId: 'allow', declineOptionId: 'deny', approveLabel: 'Allow', declineLabel: 'Deny' }) };
      const calls = [];
      const items = [{ id: 'r1', hostId: 'h1', botId: 'b1', fullSessionId: 'h1/work1', targetHostId: 'h1', hostName: 'Desk', projectName: 'App', title: 'Run tests', sourceKind: 'app' }];
      const { store } = storeFixture({ botPendingAsks: { 'h1/work1': ask }, async answerPendingBotAsk(...args) { calls.push(args); } });
      const ui = await renderRelated('BotWorkApprovalDock', { store, items, onOpenSession: id => calls.push(['open', id]) });
      if (kind === 'question') {
        await click(ui, 'Open session');
        assert.deepEqual(calls, [['open', 'h1/work1']]);
      } else {
        await click(ui, approve ? 'Allow' : 'Decline');
        assert.deepEqual(calls, [[ask, approve]]);
        assert.equal(ui.instance.busy, false);
      }
    });
  }
}

test('B08 multiple approvals cycle independently and can return to messaging the Bot', async () => {
  const { store } = storeFixture();
  const items = [1, 2].map(i => ({ id: `r${i}`, hostId: 'h1', botId: 'b1', fullSessionId: `h1/work${i}`, hostName: 'Desk', projectName: 'App', title: `Work ${i}`, sourceKind: 'app' }));
  let replies = 0;
  const ui = await renderRelated('BotWorkApprovalDock', { store, items, onReplyInstead: () => replies++ });
  ui.instance.step(1); assert.equal(ui.instance.current().fullSessionId, 'h1/work2');
  ui.instance.step(1); assert.equal(ui.instance.current().fullSessionId, 'h1/work1');
  await click(ui, 'Message Bot'); assert.equal(replies, 1);
});

for (const [status, text] of [['sent', 'Sent'], ['completed', 'Completed'], ['failed', 'Failed']]) {
  test(`B09 handoff ${status} renders summary and opens the correct Bot`, async () => {
    const { thread } = snapshot([{ id: 'handoff', kind: 'bot_handoff', timestamp: 1, botId: 'b1',
      botName: 'Atlas', botHandle: 'atlas', prompt: 'Ship app', summary: 'Release prepared', status }]);
    const calls = [];
    const { store } = storeFixture();
    const ui = await renderRelated('BotHandoffRow', { store, entry: thread.entries[0].botHandoff, onOpenBot: (...args) => calls.push(args) });
    visible(ui, text); visible(ui, 'Release prepared');
    await click(ui, 'Atlas'); assert.deepEqual(calls, [['h1', 'b1']]);
  });
}

for (const action of ['create', 'update', 'delete', 'role_edit']) {
  for (const decision of ['confirm', 'decline']) {
    test(`B10 ${action} ${decision} preserves entry identity and keepSessions`, async () => {
      const sent = [];
      const { store } = storeFixture({ async answerBotChange(...args) { sent.push(args); } });
      const ui = await renderRelated('BotChangeCard', { store, fullSessionId: 'h1/s1', entry: {
        id: 'change1', action, bot: bot({ keepSessions: false }), sessions: 2,
      } });
      await click(ui, decision === 'decline' ? "Don't" : { create: 'Create', update: 'Update', delete: 'Delete', role_edit: 'Save role' }[action]);
      assert.deepEqual(sent, [['h1/s1', 'change1', decision, false]]);
      assert.equal(ui.instance.busy, '');
    });
  }
  for (const kind of ['done', 'failed', 'expired', 'declined']) {
    test(`B10 ${action} ${kind} settles the confirmation card`, async () => {
      const { store } = storeFixture();
      const ui = await renderRelated('BotChangeCard', { store, fullSessionId: 'h1/s1', entry: {
        id: 'change1', action, bot: bot(), outcome: { kind, message: 'Host rejected change' },
      } });
      assert.ok(ui.texts().some(text => text.length > 0));
      assert.equal(ui.nodes().filter(n => n.type === 'Button').length, 0);
      if (kind === 'failed') visible(ui, 'Host rejected change');
      else if (kind === 'expired') visible(ui, 'expired');
      else if (kind === 'declined') visible(ui, 'Declined');
      else visible(ui, { create: 'Created', update: 'Updated', delete: 'Deleted', role_edit: 'Updated' }[action]);
    });
  }
}

for (const mode of ['authorizedHosts', 'targets']) {
  test(`B11 ${mode} limits dispatch to authorized host/project pairs`, () => {
    const current = bot(mode === 'authorizedHosts'
      ? { authorizedHosts: [{ hostId: 'h2', projectMode: 'selected_projects', projects: [{ path: '/docs', name: 'Docs' }] }] }
      : { targets: [{ hostId: 'h2', projectPath: '/docs', projectName: 'Docs' }] });
    assert.deepEqual(authorizedBotTargets(current, targets, 'h1').map(t => [t.hostId, t.projects.map(p => p.path)]), [['h2', ['/docs']]]);
  });
}

test('B11 project mention inserts into the active draft and first-message draft', async () => {
  for (const mainSessionId of [undefined, 'main1']) {
    const { store, calls } = storeFixture({ bots: [bot({ mainSessionId })], activeDraft: { text: 'Review' } });
    const ui = await renderRelated('BotChatPage', { store, botId: 'b1' }, { shallow: true });
    ui.instance.firstDraft = 'Review';
    ui.instance.insertProjectMention('App');
    if (mainSessionId) assert.ok(calls.some(c => c[0] === 'setDraft' && c[1] === 'h1/main1' && c[2] === 'Review @App '));
    else assert.equal(ui.instance.firstDraft, 'Review @App ');
  }
});

for (const [operation, method, args, params] of [
  ['pause', 'setBotPaused', ['b1', true], { botId: 'b1', paused: true }],
  ['resume', 'setBotPaused', ['b1', false], { botId: 'b1', paused: false }],
  ['archive', 'archiveDoneBotRequests', ['b1'], { botId: 'b1' }],
  ['reset', 'resetBotMain', ['b1'], { botId: 'b1' }],
  ['delete keeping history', 'deleteBot', ['b1', true], { botId: 'b1', keepSessions: true }],
  ['delete history', 'deleteBot', ['b1', false], { botId: 'b1', keepSessions: false }],
]) {
  test(`B12 management ${operation} sends exact Bot identity and choice`, () => {
    const wire = new LiveSessions('h1', 'Desk');
    const rpc = wire[method](...args);
    assert.deepEqual(rpc.params, params);
    assert.equal(rpc.method, { setBotPaused: 'bots.setPaused', archiveDoneBotRequests: 'bots.archiveDone', resetBotMain: 'bots.resetMain', deleteBot: 'bots.delete' }[method]);
    const receipt = method === 'archiveDoneBotRequests' ? { archived: 2 } : method === 'deleteBot' ? {} : bot({ paused: params.paused ?? false, mainSessionId: 'new-main' });
    const update = respond(wire, rpc, receipt);
    if (method === 'archiveDoneBotRequests') assert.equal(update.botArchivedCount, 2);
    else if (method === 'deleteBot') assert.equal(update.botRemovedId, 'b1');
    else {
      assert.equal(update.botChanged.id, 'b1');
      assert.equal(update.botChanged.hostId, 'h1');
      if (method === 'resetBotMain') assert.equal(update.botChanged.mainSessionId, 'new-main');
      else assert.equal(update.botChanged.paused, params.paused);
    }
  });
}

for (const label of ['Codex', 'Codex · Model A', 'High']) {
  test(`B13 first-message configuration exposes ${label}`, async () => {
    const { store } = storeFixture();
    const ui = await renderRelated('BotChatPage', { store, botId: 'b1' });
    await click(ui, 'Codex');
    assert.ok(ui.find(label === 'Codex' ? '✓ Codex' : label), `First-message configuration must offer ${label}`);
  });
}

test('B13 first send waits for the selected model to finish saving', async () => {
  let save;
  const sent = [];
  const { store } = storeFixture({
    updateBot: () => new Promise(resolve => { save = resolve; }),
    async sendBotMain(...args) { sent.push(args); return { sessionId: 'main1' }; },
  });
  const ui = await renderRelated('BotChatPage', { store, botId: 'b1' });
  await click(ui, 'Codex');
  await click(ui, 'Codex · Model A');
  const sending = ui.instance.sendFirstMessage('Ship app');
  await Promise.resolve();
  const beforeSave = [...sent];
  save(bot({ model: 'model-a' }));
  await sending;
  assert.deepEqual(beforeSave, [], 'The first message must use the saved configuration');
  assert.equal(sent.length, 1);
});

test('B01 starter suggestion uses the visible production suggestion text', async () => {
  const sent = [];
  const { store } = storeFixture({ async sendBotMain(...args) { sent.push(args); return { sessionId: 'main1' }; } });
  const ui = await renderRelated('BotChatPage', { store, botId: 'b1' }, { shallow: true });
  await click(ui, 'Summarize active work across Desk');
  assert.deepEqual(sent, [['h1', 'b1', 'Summarize active work across Desk']]);
  assert.equal(ui.instance.activeSessionId, 'main1');
});

for (const mode of ['authorizedHosts', 'targets']) {
  test(`B11 save selected remote project preserves ${mode} compatibility`, async () => {
    const sent = [];
    let closed = 0;
    const current = bot(mode === 'authorizedHosts' ? { authorizedHosts: [] } : {});
    const { store } = storeFixture({ bots: [current], async updateBot(...args) { sent.push(args); return current; } });
    const ui = await renderRelated('BotProjectsSheet', { store, bot: current, onClose: () => closed++ });
    Object.assign(ui.instance, { anyProject: false, selectedKeys: ['h2::/docs'] });
    await ui.instance.save();
    assert.equal(sent.length, 1); assert.deepEqual(sent[0].slice(0, 2), ['h1', 'b1']);
    if (mode === 'targets') assert.deepEqual(sent[0][2], { targets: [{ hostId: 'h2', projectPath: '/docs', projectName: 'Docs' }] });
    else assert.deepEqual(sent[0][2], { authorizedHosts: [
      { hostId: 'h2', hostName: 'Remote', projectMode: 'all_projects', projects: [] },
    ] });
    assert.equal(closed, 1); assert.equal(ui.instance.saving, false);
  });
}

for (const keepSessions of [true, false]) {
  test(`B12 confirmed delete keepSessions=${keepSessions} closes and returns to the Bot list`, async () => {
    const calls = [];
    const { store } = storeFixture({ async deleteBot(...args) { calls.push(args); } });
    const ui = await renderRelated('BotWorkbenchSheet', { store, bot: bot(), onClose: () => calls.push('close'), onDeleted: () => calls.push('deleted') });
    await ui.instance.performDelete(keepSessions);
    assert.deepEqual(calls, [['h1', 'b1', keepSessions], 'close', 'deleted']);
    assert.equal(ui.instance.maintenanceBusy, false);
  });
}

test('B12 reset hands the new main-session receipt back to chat', async () => {
  const received = [];
  const updated = bot({ mainSessionId: 'new-main' });
  const { store } = storeFixture({ async resetBotMain(hostId, botId) { assert.equal(hostId, 'h1'); assert.equal(botId, 'b1'); return updated; } });
  const ui = await renderRelated('BotWorkbenchSheet', { store, bot: bot(), onResetMain: value => received.push(value), onClose: () => received.push('close') });
  await ui.instance.performResetMain();
  assert.deepEqual(received, [updated, 'close']); assert.equal(ui.instance.maintenanceBusy, false);
});

test('B12 archived completed requests leave the visible work list', async () => {
  const { store } = storeFixture({ botRequests: [request({ status: 'delivered' })] });
  const ui = await renderRelated('BotWorkbenchSheet', { store, bot: bot() });
  assert.deepEqual(ui.instance.completedRequests().map(r => r.id), ['r1']);
  store.botRequests = [request({ status: 'delivered', archivedAt: 100 })]; ui.refresh();
  assert.deepEqual(ui.instance.completedRequests(), []); assert.equal(ui.find('Ship app'), undefined);
});

for (const [action, port] of [['reset', 'resetBotMain'], ['delete', 'deleteBot'], ['archive', 'archiveDoneBotRequests']]) {
  test(`B15 workbench ${action} host rejection stays visible without reporting success`, async () => {
    const closed = [];
    const current = bot({ mainSessionId: 'old-main' });
    const { store } = storeFixture({ bots: [current], async [port]() { throw new Error('Host policy denied'); } });
    const ui = await renderRelated('BotWorkbenchSheet', { store, bot: current,
      onClose: () => closed.push('close'), onDeleted: () => closed.push('deleted'), onResetMain: () => closed.push('reset') });
    await ui.instance[{ reset: 'performResetMain', delete: 'performDelete', archive: 'archiveDone' }[action]](false);
    assert.deepEqual(closed, []); assert.equal(store.bots[0].mainSessionId, 'old-main');
    assert.equal(ui.instance.maintenanceBusy, false); assert.equal(ui.instance.archivingDone, false);
    visible(ui, 'Host policy denied');
  });
}

test('B15 rejected quick dispatch keeps the instruction and exposes the reason for retry', async () => {
  let closed = 0;
  const { store } = storeFixture({ async dispatchBot() { throw new Error('Host policy denied'); } });
  const ui = await renderRelated('BotQuickDispatchSheet', { store, bot: bot(), onClose: () => closed++ });
  ui.instance.taskPrompt = 'Ship app'; await ui.instance.submit();
  assert.equal(ui.instance.taskPrompt, 'Ship app'); assert.equal(ui.instance.errorMessage, 'Host policy denied');
  assert.equal(closed, 0); assert.equal(ui.instance.canSubmit(), true);
});

for (const label of ['Open Bot chat', 'Move to regular session']) {
  test(`B14 Bot work-session title menu offers ${label}`, async () => {
    const ui = await renderRelated('SessionHeader', { session: { id: 'h1/work1', hostId: 'h1', hostName: 'Desk', title: 'Ship app',
      origin: 'bot_work', bot: { botId: 'b1', role: 'work', requestId: 'r1' } } });
    await click(ui, 'More');
    assert.ok(ui.find(label), `Bot work session must expose ${label}`);
  });
}

for (const [action, port] of [['retry', 'retryBotRequest'], ['cancel', 'cancelBotRequest'], ['detach', 'detachBotSession']]) {
  test(`B15 dispatch card ${action} rejection preserves ownership and displays the host reason`, async () => {
    const current = request({ status: 'failed' });
    const { store } = storeFixture({ botRequests: [current], async [port]() { throw new Error('Permission denied by host'); } });
    const ui = await renderRelated('BotDispatchCard', { store, entry: { ...current, requestId: 'r1', agentId: 'codex' } });
    await ui.instance[{ retry: 'performRetry', cancel: 'performCancel', detach: 'performDetach' }[action]]('work1');
    assert.equal(ui.instance.actionError, 'Permission denied by host');
    assert.equal(ui.instance.detachedLocally, false);
    assert.equal(ui.instance.busyAction, '');
    assert.equal(store.botRequests[0], current);
  });
}

for (const action of ['Pause Bot', 'Archive completed work']) {
  test(`B15 ${action} rejection remains visible and retryable`, async () => {
    const { store } = storeFixture({
      async setBotPaused() { throw new Error('Host policy denied'); },
      async archiveDoneBotRequests() { throw new Error('Host policy denied'); },
    });
    const ui = await renderRelated('BotChatPage', { store, botId: 'b1' });
    const menu = ui.nodes().find(n => n.attrs.bindMenu?.name === 'BotMoreMenu');
    assert.ok(menu, 'Bot chat more menu');
    ui.click(menu);
    await click(ui, action);
    visible(ui, 'Host policy denied');
    assert.equal(store.bots[0].paused, false);
    assert.ok(ui.find(action));
  });
}

test('B15 rejected Bot change preserves the pending request and displays an actionable error', async () => {
  const { store } = storeFixture({ async answerBotChange() { throw new Error('Host policy denied'); } });
  const entry = { id: 'change1', action: 'update', bot: bot() };
  const ui = await renderRelated('BotChangeCard', { store, fullSessionId: 'h1/s1', entry });
  await ui.instance.submit('confirm');
  assert.equal(entry.outcome, undefined);
  assert.equal(ui.instance.busy, '');
  visible(ui, 'Host policy denied');
});
