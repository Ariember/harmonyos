import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, card, renderComponent, permission, question, bot, genui, entryId, requestId, sessionId,
  strings, device, visible, change, click, rpc } from './parity/requests-fixture.mjs';
import { request } from './parity/requests-cases.mjs';
import { task, round } from './parity/related-workflow-fixtures.mjs';

const page = f => renderComponent('SessionDetailPage', { store: f.store, sessionId: f.id });

for (const stage of ['form', 'url', 'question', 'plan', 'permission']) {
  for (const answered of [false, true]) {
    test(`D01 routing priority ${stage}, answered=${answered}`, async t => {
      const extra = {};
      if (['form', 'url', 'question', 'plan'].includes(stage)) extra.plan = { markdown: 'Priority plan' };
      if (['form', 'url', 'question'].includes(stage)) extra.questions = [question()];
      if (stage === 'form') extra.elicitation = { kind: 'form', server: 'Priority MCP', message: 'Priority message',
        fields: [{ key: 'name', title: 'Form priority field', type: 'text', required: true }] };
      if (stage === 'url') extra.elicitation = { kind: 'url', server: 'Priority MCP', message: 'Priority message', url: 'https://fixture.example' };
      const f = setup(t, [permission(extra, { ...(answered ? { permissionResult: { kind: 'allow_once', optionId: 'once', name: 'Already answered' } } : {}) })]);
      const ui = await card(f);
      if (answered) {
        for (const label of ['Submit', 'Open fixture.example', 'Approve plan', 'Allow once', 'Deny once']) {
          assert.equal(ui.find(label), undefined, 'An answered request must not retain a submitting action');
        }
        assert.equal(f.calls.length, 0);
      } else {
        visible(ui, { form: 'Form priority field', url: 'Open fixture.example', question: 'Choose a region', plan: 'Priority plan', permission: 'Allow once' }[stage]);
        if (stage === 'form' || stage === 'url') assert.equal(ui.find('Choose a region'), undefined);
        if (stage === 'question') assert.equal(ui.find('Priority plan'), undefined);
      }
    });
  }
}
test('D01 unsupported form field falls through to questions before plan and ordinary permission', async t => {
  const f = setup(t, [permission({ elicitation: { kind: 'form', server: 'MCP', message: '', fields: [{ key: 'future', type: 'future' }] },
    questions: [question()], plan: { markdown: 'Lower priority plan' } })]);
  const ui = await card(f);
  visible(ui, 'Choose a region');
  assert.equal(ui.find('Lower priority plan'), undefined);
});

test('D02 dock pages requests, preserves per-request drafts, removes answered requests and exits reply mode on a new request', async t => {
  const first = permission({ requestId: 'request-a', questions: [question({ question: 'Question A' })] }, { id: 'entry-a' });
  const second = permission({ requestId: 'request-b', questions: [question({ question: 'Question B' })] }, { id: 'entry-b' });
  const f = setup(t, [{ id: 'user', kind: 'user', content: [{ type: 'text', text: 'Start' }] }, first, second]);
  const ui = await page(f);
  visible(ui, 'Request 1 of 2');
  change(ui, 'TextInput', 'Answer A');
  await click(ui, 'Request 1 of 2');
  visible(ui, 'Question B');
  change(ui, 'TextInput', 'Answer B');
  await click(ui, 'Request 2 of 2');
  assert.ok(ui.nodes().some(node => node.type === 'TextInput' && node.args[0].text === 'Answer A'));
  f.patch([{ op: 'entry.update', id: 'entry-a', changes: { permissionResult: { optionId: 'answer', kind: 'allow_once' } } }]);
  ui.refresh();
  assert.equal(ui.find('Request 1 of 2'), undefined);
  visible(ui, 'Question B');
  await click(ui, 'Reply instead');
  f.patch([{ op: 'entry.add', entry: permission({}, { id: 'entry-c', title: 'New permission' }) }]);
  ui.refresh();
  visible(ui, 'Allow once');
  assert.equal(ui.find('Tell codex what to do instead'), undefined);
});

for (const context of ['ordinary', 'subagent', 'inline question', 'genui']) {
  test(`D03 ${context} renders exactly its intended answering entrance`, async t => {
    const raw = context === 'genui' ? genui([{ type: 'text', content: 'Inline UI' }]) :
      context === 'inline question' ? permission({ answeredInlineInSession: true, questions: [question()] }) : permission();
    const f = setup(t, [raw], context === 'subagent' ? { origin: 'subagent', parentSessionId: 'parent' } : {});
    const ui = await page(f);
    const label = context === 'genui' ? 'Apply' : context === 'inline question' ? 'Skip' : 'Allow once';
    const actions = ui.nodes().filter(node => node.type === 'Button' && node.args[0] === label);
    assert.equal(actions.length, 1, 'Only one answer control should be reachable');
    let ancestor = actions[0].parent;
    const ancestors = [];
    while (ancestor?.type) { ancestors.push(ancestor.type); ancestor = ancestor.parent; }
    assert.equal(ancestors.includes('ThreadEntryView'), context !== 'ordinary');
    await click(ui, label);
    if (context === 'genui') assert.equal(f.calls[0].method, 'genui.submit');
    else assert.equal(f.calls[0].method, 'permissions.respond');
  });
}
test('D03 permission rejection preserves a note through the ordinary answer path', async t => {
  const f = setup(t, [permission()]);
  const ui = await page(f);
  change(ui, 'TextArea', 'Use a read-only command');
  await click(ui, 'Deny once');
  rpc(f, 'permissions.respond', { sessionId, requestId, optionId: 'deny', note: 'Use a read-only command' });
});
test('D04 calm project MCP remains actionable while the session keeps running outside Needs you', async t => {
  const f = setup(t, [request('project')], { status: 'running', attention: 'none', permissionCount: 0 });
  assert.equal(f.store.sessions[0].phase, 'running');
  assert.equal(f.store.sessions[0].pendingRequestCount, 0);
  const overview = await renderComponent('OverviewPage', { store: f.store });
  assert.equal(overview.instance.collectItems()[0].bucket, 'running');
  const ui = await card(f);
  await click(ui, 'Use');
  rpc(f, 'sessions.answerProjectMcp', { sessionId, entryId, decision: 'use' });
  assert.equal(f.wire.thread(sessionId).status, 'running');
});

for (const host of ['legacy snapshot', 'requests endpoint']) {
  test(`D05 Needs you ${host} answer rejection restores the request and cause`, async t => {
    const raw = permission();
    const f = setup(t, [raw], { permissionCount: 1,
      ...(host === 'requests endpoint' ? { turnStartedAt: 1 } : {}) });
    f.reply = async req => {
      if (req.method === 'permissions.respond') throw new Error('Approval refused by host');
      if (req.method === 'sessions.requests' && host === 'legacy snapshot') throw Object.assign(new Error('Old host'), { code: 'unknown_method' });
      if (req.method === 'sessions.snapshot') return { session: { id: sessionId, title: 'Request parity', agentId: 'codex', status: 'awaiting_permission', updatedAt: 1 }, entries: [raw], seq: 0 };
      return { entries: [raw], askedAt: { [entryId]: 1 }, suggestions: [] };
    };
    const ui = await renderComponent('OverviewPage', { store: f.store });
    visible(ui, strings.ovNeedsYou);
    const reads = f.calls.filter(call => ['sessions.snapshot', 'sessions.requests'].includes(call.method));
    assert.ok(reads.some(call => call.method === (host === 'legacy snapshot' ? 'sessions.snapshot' : 'sessions.requests')),
      'Needs you must read the request using the host-supported endpoint');
    await click(ui, 'Allow once');
    visible(ui, 'Approval refused by host');
    visible(ui, 'Allow once');
  });
}
for (const target of ['task review', 'subagent']) {
  test(`D05 Needs you navigates to the real ${target} target`, async t => {
    const opened = [];
    const f = setup(t, [permission()], { permissionCount: 1,
      origin: target === 'subagent' ? 'subagent' : 'task', parentSessionId: 'parent', taskId: 'task-1' });
    if (target === 'task review') {
      const reviewing = task({ id: 'task-1', needsYou: true, at: 1,
        needs: [{ kind: 'review', stepId: 'build', roundId: 'round1' }],
        rounds: [round({ state: 'reviewing', document: { artifactId: 'review-document', version: 1, title: 'Build review' } })] });
      f.reply = async req => req.method === 'tasks.get' ? reviewing : null;
      const update = f.wire.receive({ type: 'event', event: { type: 'task.changed', task: reviewing } });
      assert.ok(update, 'A task.changed event must deliver the task waiting for review to Home');
      f.store.receiveUpdate('host', update);
    }
    const ui = await renderComponent('OverviewPage', { store: f.store, onOpenSession: id => opened.push(id) });
    if (target === 'task review') {
      await click(ui, 'Review Build');
      const taskRead = f.calls.find(call => call.method === 'tasks.get');
      assert.ok(taskRead, 'A task review entrance must load the waiting task');
      assert.equal(taskRead.params.taskId, 'task-1');
      const preview = ui.nodes().find(node => node.type === 'ArtifactPreview');
      assert.ok(preview, 'Review must open the document handed in by the waiting round');
      assert.equal(preview.args[0].art.id, 'review-document');
      assert.equal(preview.args[0].art.hostId, 'host');
    } else {
      await click(ui, 'Request parity');
      assert.deepEqual(opened, [f.id]);
    }
  });
}
for (const kind of ['permission', 'question', 'bot']) {
  for (const failure of ['already_answered', 'not_found', 'transport']) {
    test(`D06 ${kind} concurrent answer or ${failure} retains the correct result/draft`, async t => {
      const raw = kind === 'question' ? permission({ questions: [question()] }) : kind === 'bot' ? bot() : permission();
      const f = setup(t, [raw]);
      const ui = await page(f);
      if (kind === 'question') change(ui, 'TextInput', 'Keep my answer');
      f.reply = async () => { throw Object.assign(new Error(`Host ${failure}`), {
        code: failure === 'transport' ? 'disconnected' : 'not_found', reason: failure === 'already_answered' ? failure : undefined,
      }); };
      const label = kind === 'question' ? 'Submit' : kind === 'bot' ? 'Create' : 'Allow once';
      await click(ui, label);
      if (failure === 'transport') {
        visible(ui, 'Host transport');
        visible(ui, label);
        if (kind === 'question') assert.ok(ui.nodes().some(node => node.type === 'TextInput' && node.args[0].text === 'Keep my answer'));
      } else {
        assert.equal(f.store.sessionIssue, '', 'An already-answered response is reconciled without a generic action failure');
        f.patch([{ op: 'entry.update', id: entryId, changes: kind === 'bot' ? { outcome: { kind: 'declined' }, device } :
          { permissionResult: { optionId: 'deny', kind: 'reject_once', name: 'Denied elsewhere', device } } }]);
        ui.refresh();
        visible(ui, kind === 'bot' ? 'Declined Bot change' : 'Denied elsewhere');
        assert.equal(ui.find(label), undefined);
      }
    });
  }
}
for (const kind of ['permission', 'bot']) {
  for (const state of ['offline', 'expired', 'answered']) {
    test(`D07 ${kind} ${state} prevents repeat authorization`, async t => {
      const raw = kind === 'bot' ? bot() : permission();
      if (state === 'expired') {
        if (kind === 'bot') raw.expiresAt = 1;
        else raw.permissionResult = 'cancelled';
      }
      if (state === 'answered') {
        if (kind === 'bot') raw.outcome = { kind: 'done', botId: 'bot-1' };
        else raw.permissionResult = { kind: 'allow_once', optionId: 'once', name: 'Allowed' };
      }
      const f = setup(t, [raw]);
      const ui = await card(f, { online: state !== 'offline' });
      const label = kind === 'bot' ? 'Create' : 'Allow once';
      const node = ui.find(label);
      if (node) await click(ui, label);
      assert.equal(f.calls.length, 0);
    });
  }
}
test('D08 future Bot outcome is settled and leaves later conversation readable', async t => {
  const f = setup(t, [bot('create', { outcome: { kind: 'future_outcome_v2' } }),
    { id: 'later', kind: 'agent', markdown: 'Continue reading here' }]);
  const ui = await page(f);
  visible(ui, 'Continue reading here');
  assert.equal(Boolean(ui.find('Create')), false, 'Unknown settled outcomes must not restore an approval action');
  assert.equal(Boolean(ui.find("Don't")), false);
});
test('A13 D09 report editing keeps draft content and send failure creates no sent receipt', async t => {
  const f = setup(t, [request('report')]);
  f.reply = async req => {
    if (req.method === 'settings.get') return { cloud: { enabled: true } };
    throw new Error('Fixture report could not be sent');
  };
  const ui = await page(f);
  await click(ui, 'Edit…');
  visible(ui, 'Fixture connection problem');
  visible(ui, 'The test host refused a request');
  change(ui, 'TextArea', 'Edited reproduction steps');
  await click(ui, 'Pack the logs');
  visible(ui, 'Fixture report could not be sent');
  assert.equal(f.calls.filter(call => call.method === 'sessions.answerReport').length, 0);
  assert.equal(ui.texts().some(text => text.includes('Sent · report')), false);
});

for (const edited of [false, true]) {
  for (const outcome of ['sent', 'upload failure']) {
    test(`A13 D09 report edited=${edited}, ${outcome} packs the correct context and settles only after upload`, async t => {
      const raw = request('report');
      const f = setup(t, [raw]);
      const packed = { ok: true, ref: 'report-bundle-1', zip: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==',
        files: [{ path: 'host.log', size: 22 }], size: 22 };
      f.reply = async req => {
        if (req.method === 'settings.get') return { cloud: { enabled: true } };
        if (req.method === 'host.report') return packed;
        if (req.method === 'host.submitReport') {
          assert.equal(f.calls.filter(call => call.method === 'sessions.answerReport').length, 0,
            'A report cannot be recorded as sent before upload succeeds');
          if (outcome === 'upload failure') throw new Error('Fixture upload refused');
          return { ok: true, id: 'report-42', version: '0.1.0', system: 'fixture' };
        }
        if (req.method === 'sessions.answerReport') {
          f.patch([{ op: 'entry.update', id: entryId, changes: { outcome: req.params.outcome } }]);
        }
        return null;
      };
      const ui = edited ? await page(f) : await card(f);
      const description = edited ? 'Edited reproduction steps' : `${raw.title}\n\n${raw.details}`;
      if (edited) {
        await click(ui, 'Edit…');
        change(ui, 'TextArea', description);
        await click(ui, 'Pack the logs');
        visible(ui, 'host.log');
      }
      await click(ui, 'Send to Kettu');
      rpc(f, 'host.report', { request: { description, range: { kind: 'hour' }, extras: [],
        context: { sessionId, agentId: 'codex', error: raw.error } } });
      rpc(f, 'host.submitReport', { ref: packed.ref });
      if (outcome === 'sent') {
        rpc(f, 'sessions.answerReport', { sessionId, entryId, outcome: { kind: 'sent', reportId: 'report-42' } });
        visible(await card(f), 'Sent · report report-42');
      } else {
        visible(ui, 'Fixture upload refused');
        assert.equal(f.calls.filter(call => call.method === 'sessions.answerReport').length, 0);
        assert.equal(f.entry().outcome, undefined);
      }
    });
  }
}

test('A13 D09 cloud-disabled local save packs the bundle without an upload or premature receipt', async t => {
  const raw = request('report');
  const f = setup(t, [raw]);
  f.reply = async req => req.method === 'settings.get' ? { cloud: { enabled: false } } :
    { ok: true, ref: 'report-bundle-1', zip: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', files: [], size: 22 };
  const ui = await card(f);
  await click(ui, 'Save locally');
  rpc(f, 'host.report', { request: { description: `${raw.title}\n\n${raw.details}`, range: { kind: 'hour' }, extras: [],
    context: { sessionId, agentId: 'codex', error: raw.error } } });
  assert.equal(f.calls.filter(call => ['host.submitReport', 'sessions.answerReport'].includes(call.method)).length, 0);
});

for (const [visibility, label] of [['public', 'Everyone'], ['private', 'Only me'], ['unlisted', 'Unlisted']]) {
  test(`D10 publish visibility ${visibility} and file preview preserve wire values`, async t => {
    const f = setup(t, [request('publish', { visibility,
      ...(visibility === 'unlisted' ? { action: 'unlist', listingId: 'listing-1', publisher: undefined } : {}) })]);
    const ui = await card(f);
    visible(ui, 'Fixture workflow');
    visible(ui, label);
    if (visibility !== 'unlisted') {
      visible(ui, '1.0.0');
      await click(ui, 'View files');
      visible(ui, 'workflow.md');
    }
    await click(ui, visibility === 'unlisted' ? 'Unlist' : 'Publish');
    rpc(f, 'market.answerPublish', { sessionId, entryId, decision: 'confirm',
      ...(visibility === 'unlisted' ? {} : { visibility, handle: 'fixture-author' }) });
  });
}
for (const [handle, valid] of [['', false], ['a', true], ['a'.repeat(32), true], ['a'.repeat(33), false],
  ['a-b9', true], ['-bad', false], ['bad-', false], ['bad_name', false], ['BadName', true]]) {
  test(`D10 publisher name ${JSON.stringify(handle)} validates length, alphabet and endpoints`, async t => {
    const f = setup(t, [request('publish')]);
    const ui = await card(f);
    change(ui, 'TextInput', handle);
    await click(ui, 'Publish');
    if (valid) rpc(f, 'market.answerPublish', { sessionId, entryId, decision: 'confirm', visibility: 'private', handle: handle.toLowerCase() });
    else {
      assert.equal(f.calls.filter(call => call.method === 'market.answerPublish').length, 0);
      visible(ui, '1 to 32');
    }
  });
}
test('D10 new version sends edited release notes and preserves preview files', async t => {
  const f = setup(t, [request('publish', { listingId: 'listing-1', previous: '0.9.0', publisher: undefined })]);
  const ui = await card(f);
  visible(ui, '0.9.0');
  change(ui, 'TextArea', 'Improved fixture coverage');
  await click(ui, 'Publish 1.0.0');
  rpc(f, 'market.answerPublish', { sessionId, entryId, decision: 'confirm', notes: 'Improved fixture coverage' });
});
for (const [kind, label] of [['published', 'Published'], ['held', 'waiting for review'], ['unlisted', 'Unlisted'], ['failed', 'workflow.md has an invalid step']]) {
  test(`D10 host publish/unlist receipt ${kind} displays its actual outcome`, async t => {
    const ui = await card(setup(t, [request('publish', { action: kind === 'unlisted' ? 'unlist' : 'publish',
      outcome: { kind, handle: 'fixture-author', version: '1.0.0', message: 'Publish refused',
        problems: [{ path: 'workflow.md', message: 'workflow.md has an invalid step' }] } })]));
    visible(ui, label);
    assert.equal(ui.find('Publish'), undefined);
  });
}
