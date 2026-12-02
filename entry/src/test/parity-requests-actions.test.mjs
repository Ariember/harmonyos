import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, card, renderComponent, bot, genui, permission, entryId, sessionId, device, visible, click, rpc } from './parity/requests-fixture.mjs';
import { request } from './parity/requests-cases.mjs';
import { workflow, task } from './parity/related-workflow-fixtures.mjs';

const deviceResults = { session: 'Allowed for this session', always: 'Always allowed', deny: 'Denied', timeout: 'Not answered in time' };
const choices = {
  device: [['session', 'Allow'], ['always', 'Always allow'], ['deny', 'Deny']],
  project: [['use', 'Use'], ['all', 'Use all'], ['skip', 'Don’t use']],
  hooks: [['use', 'Run'], ['all', 'Always run'], ['skip', "Don't run"]],
  settings: [['change', 'Change'], ['keep', "Don't change"]],
  surface: [['allow', 'Allow for this session'], ['deny', "Don't allow"]],
  origin: [['session', 'Allow'], ['project', 'Always allow'], ['deny', 'Deny']],
  app: [['session', 'Allow'], ['always', 'Always allow'], ['deny', 'Deny']],
};

for (const [id, name, method, subject] of [
  ['A01', 'device', 'devices.answerAccess', 'Fixture tablet'],
  ['A02', 'project', 'sessions.answerProjectMcp', 'Fixture MCP'],
  ['A03', 'hooks', 'sessions.answerProjectHooks', 'SessionStart'],
  ['A05', 'settings', 'settings.answerChange', 'Color mode'],
  ['A06', 'surface', 'surfaces.answerAccess', 'Build output'],
  ['A07', 'origin', 'browser.answerOrigin', 'https://fixture.example'],
  ['A08', 'app', 'computer.answerApp', 'Fixture Editor'],
]) {
  for (const [decision, label] of choices[name]) {
    test(`${id} ${name} pending ${decision} answers the exact entry and session`, async t => {
      const f = setup(t, [request(name)]);
      const ui = await card(f);
      visible(ui, subject);
      await click(ui, label);
      rpc(f, method, { sessionId, entryId, decision });
    });
  }
}

for (const decision of [undefined, 'session', 'always', 'deny', 'timeout']) {
  for (const revoked of [false, true]) {
    test(`A01 device decision=${decision ?? 'pending'}, revoked=${revoked}`, async t => {
      const ui = await card(setup(t, [request('device', { decision, revoked, device })]));
      visible(ui, 'Fixture tablet');
      if (decision === undefined) visible(ui, 'Allow');
      else {
        visible(ui, revoked ? 'taken back' : deviceResults[decision]);
        visible(ui, device.name);
        assert.equal(ui.find('Allow'), undefined);
        assert.equal(!!ui.find('Revoke'), !revoked && decision === 'session');
      }
    });
  }
}
test('A01 revoke allowed device uses the device ID', async t => {
  const f = setup(t, [request('device', { decision: 'session' })]);
  const ui = await card(f);
  await click(ui, 'Revoke');
  rpc(f, 'devices.revokeAccess', { sessionId, deviceId: 'device-1' });
});
for (const situation of ['expired', 'answered elsewhere']) {
  test(`A01 ${situation} removes authorization before a late click`, async t => {
    const f = setup(t, [request('device', situation === 'expired' ? { expiresAt: 1 } : {})]);
    if (situation === 'answered elsewhere') f.patch([{ op: 'entry.update', id: entryId, changes: { decision: 'deny', device } }]);
    const ui = await card(f);
    visible(ui, situation === 'expired' ? 'Not answered in time' : 'Denied');
    assert.equal(ui.find('Allow'), undefined);
    assert.equal(f.calls.length, 0);
  });
}

for (const notice of [false, true]) {
  for (const files of [undefined, ['.claude/settings.json']]) {
    for (const mixed of [false, true]) {
      test(`A02 notice=${notice}, whole-settings=${!!files}, mixed=${mixed}`, async t => {
        const items = mixed ? [{ kind: 'hook', target: 'node hooks/start.mjs' }, { kind: 'env', target: 'FIXTURE_ENV' },
          { kind: 'provider', target: 'https://models.example' }] : [];
        const f = setup(t, [request('project', { notice, files, items })], { status: 'running', permissionCount: 0, attention: 'none' });
        const ui = await card(f);
        visible(ui, 'Fixture MCP');
        for (const item of items) visible(ui, item.target);
        if (files) visible(ui, files[0]);
        if (notice) { assert.equal(ui.find('Use'), undefined); assert.equal(f.calls.length, 0); }
        else { await click(ui, 'Use'); rpc(f, 'sessions.answerProjectMcp', { sessionId, entryId, decision: 'use' }); }
      });
    }
  }
}
for (const [decision, label] of [['use', 'Used'], ['all', 'used'], ['skip', 'Not used'], ['timeout', 'Not answered']]) {
  test(`A02 project MCP result ${decision}`, async t => {
    const ui = await card(setup(t, [request('project', { decision, device })]));
    visible(ui, label);
    visible(ui, device.name);
    assert.equal(ui.find('Use'), undefined);
  });
}
for (const count of [0, 1, 3]) {
  for (const decision of [undefined, 'skip', 'timeout']) {
    test(`A03 ${count} hooks, decision=${decision ?? 'pending'}`, async t => {
      const hooks = Array.from({ length: count }, (_, index) => ({ event: `Event${index}`, target: `node hook${index}.mjs` }));
      const ui = await card(setup(t, [request('hooks', { hooks, decision })]));
      for (const hook of hooks) {
        visible(ui, hook.event);
        if (decision === undefined) visible(ui, hook.target);
      }
      visible(ui, decision === undefined ? 'Run' : decision === 'skip' ? 'Not run' : 'Not answered');
      if (decision) assert.equal(ui.find('Run'), undefined);
    });
  }
}

for (const action of ['add', 'switch']) {
  for (const [decision, label] of [['confirm', action === 'add' ? 'Add' : 'Turn on'], ['decline', 'Don’t']]) {
    test(`A04 ${action} ${decision} uses market.answerMcpChange`, async t => {
      const f = setup(t, [request('mcp', { action, items: action === 'switch' ? [{ serverId: 'mcp-1', title: 'Fixture MCP', target: { kind: 'server' }, from: false, to: true }] : [] })]);
      const ui = await card(f);
      visible(ui, 'Fixture MCP');
      await click(ui, label);
      rpc(f, 'market.answerMcpChange', { sessionId, entryId, decision });
    });
  }
}
for (const [kind, label] of [['connected', 'Connected, 3 tools'], ['needs-sign-in', 'Needs sign-in'], ['project-only', 'Only works in a project folder'], ['error', 'Fixture check failed']]) {
  test(`A04 added MCP check ${kind} has its actual result`, async t => {
    const ui = await card(setup(t, [request('mcp', { outcome: { kind: 'done', check: { state: kind, tools: 3, reason: 'Fixture check failed' } } })]));
    visible(ui, label);
    assert.equal(ui.find('Add'), undefined);
  });
}
for (const [id, name, outcomeKind, method] of [['A04', 'mcp', 'done', 'market.undoMcpChange'], ['A05', 'settings', 'changed', 'settings.undoChange']]) {
  for (const undone of [false, true]) {
    for (const stale of [false, true]) {
      test(`${id} undo state undone=${undone}, stale=${stale}`, async t => {
        const f = setup(t, [request(name, { action: 'switch', restore: [{ serverId: 'mcp-1' }],
          outcome: { kind: outcomeKind, undone, stale } })]);
        const ui = await card(f);
        if (undone || stale) assert.equal(ui.find('Undo'), undefined);
        else { await click(ui, 'Undo'); rpc(f, method, { sessionId, entryId }); }
      });
    }
  }
}
for (const asked of [false, true]) {
  for (const kind of ['changed', 'declined', 'expired', 'ended', 'failed']) {
    test(`A05 asked=${asked}, outcome=${kind}, preserves setting values and warnings`, async t => {
      const f = setup(t, [request('settings', { asked, outcome: { kind, message: 'Fixture setting refused' } })]);
      const ui = await card(f);
      visible(ui, 'Color mode');
      if (kind === 'changed') { visible(ui, 'Light'); visible(ui, 'Dark'); }
      else visible(ui, { declined: "Didn't change", expired: 'no answer in time', ended: 'the turn ended first', failed: 'Fixture setting refused' }[kind]);
      assert.equal(ui.find('Change'), undefined);
    });
  }
}
test('A05 pending settings displays warning and a conflicting undo stays failed', async t => {
  const f = setup(t, [request('settings')]);
  visible(await card(f), 'Changes every window');
  f.patch([{ op: 'entry.update', id: entryId, changes: { outcome: { kind: 'changed' } } }]);
  f.reply = async () => { throw Object.assign(new Error('Setting changed elsewhere'), { code: 'conflict' }); };
  const ui = await card(f);
  await click(ui, 'Undo');
  visible(ui, 'Setting changed elsewhere');
  assert.equal(f.entry().outcome?.undone, undefined);
});

for (const surface of ['terminal', 'browser']) {
  for (const readOnly of [false, true]) {
    for (const decision of [undefined, 'allow', 'deny', 'timeout']) {
      for (const revoked of [false, true]) {
        test(`A06 ${surface}, readOnly=${readOnly}, ${decision ?? 'pending'}, revoked=${revoked}`, async t => {
          const ui = await card(setup(t, [request('surface', { surface, readOnly, decision, revoked })]));
          visible(ui, 'Build output');
          if (decision === undefined) {
            visible(ui, readOnly ? 'read' : 'use');
            if (surface === 'terminal') visible(ui, 'Agent build');
          } else {
            visible(ui, revoked ? 'taken back' : decision === 'allow' ? 'Allowed for this session' : decision === 'deny' ? 'Denied' : 'Not answered in time');
            assert.equal(ui.find('Allow for this session'), undefined);
          }
        });
      }
    }
  }
}
for (const [id, name, wider, subject] of [['A07', 'origin', 'project', 'fixture.example'], ['A08', 'app', 'always', 'Fixture Editor']]) {
  for (const decision of ['session', wider, 'deny', 'timeout']) {
    test(`${id} ${decision} result and answering device`, async t => {
      const ui = await card(setup(t, [request(name, { decision, device })]));
      visible(ui, subject);
      visible(ui, decision === 'project' ? 'Always allowed for this project' : deviceResults[decision]);
      visible(ui, device.name);
      assert.equal(ui.find('Allow'), undefined);
    });
  }
}
for (const count of [0, 1, 2, 3]) {
  test(`A09 setup progress with ${count} completed steps`, async t => {
    const raw = request('setup');
    raw.done = raw.steps.slice(0, count);
    if (count === 3) raw.outcome = 'ready';
    const f = setup(t, [raw]);
    const ui = await card(f);
    if (count === 3) { visible(ui, 'Computer use set up'); assert.equal(ui.find('Not now'), undefined); }
    else {
      for (const label of ['Turn on computer use', 'Allow Accessibility', 'Allow Screen Recording']) visible(ui, label);
      visible(ui, `Step ${count + 1} of 3`);
      await click(ui, 'Not now');
      rpc(f, 'computer.declineSetup', { sessionId, entryId });
      f.patch([{ op: 'entry.update', id: entryId, changes: { outcome: 'declined' } }]);
      visible(await card(f), 'Computer use not set up');
    }
  });
}
for (const [decision, label, status, result] of [['remember', 'Remember', 'accepted', 'Saved to global memory'], ['skip', "Don't remember", 'declined', 'Not remembered']]) {
  test(`A10 global memory proposed to ${status} closes the answer entrance`, async t => {
    const f = setup(t, [request('memory')]);
    const ui = await card(f);
    visible(ui, 'Test preference');
    await click(ui, label);
    rpc(f, 'sessions.answerMemory', { sessionId, entryId, decision });
    f.patch([{ op: 'entry.update', id: entryId, changes: { status } }]);
    const settled = await card(f);
    visible(settled, result);
    assert.equal(settled.find('Remember'), undefined);
  });
}
for (const [action, label] of [['remember', 'Remembered'], ['update', 'Updated memory'], ['forget', 'Forgot']]) {
  for (const result of ['success', 'conflict', 'not_found']) {
    test(`A11 project memory ${action}, undo ${result}`, async t => {
      const f = setup(t, [request('memory', { layer: 'project', action, status: 'written', undo: 'host-undo-token' })]);
      const ui = await card(f);
      visible(ui, label);
      f.reply = async () => {
        if (result !== 'success') throw Object.assign(new Error(`Memory ${result}`), { code: result });
        f.patch([{ op: 'entry.update', id: entryId, changes: { status: 'undone', undo: null } }]);
      };
      await click(ui, 'Undo');
      rpc(f, 'sessions.undoMemory', { sessionId, entryId });
      if (result === 'success') { const settled = await card(f); visible(settled, 'Undid'); assert.equal(settled.find('Undo'), undefined); }
      else { visible(ui, `Memory ${result}`); assert.equal(f.entry().status, 'written'); }
    });
  }
}
for (const surface of ['browser', 'device', 'terminal', 'computer']) {
  for (const step of ['sign_in', 'code', 'check', 'other']) {
    for (const outcome of ['done', 'skipped', 'ended']) {
      test(`A12 ${surface}/${step} result ${outcome}`, async t => {
        const f = setup(t, [request('control', { surface, step })]);
        const ui = await card(f);
        visible(ui, 'Authenticate the test account');
        if (outcome !== 'ended') {
          await click(ui, outcome === 'done' ? 'Done' : 'Skip');
          rpc(f, 'control.answerAsk', { sessionId, entryId, outcome });
        }
        f.patch([{ op: 'entry.update', id: entryId, changes: { outcome } }]);
        const settled = await card(f);
        visible(settled, outcome === 'done' ? { sign_in: 'Signed in', code: 'Entered the code', check: 'Passed the check', other: 'Did the step' }[step]
          : outcome === 'skipped' ? 'Skipped' : 'The turn ended first');
        assert.equal(settled.find('Done'), undefined);
      });
    }
  }
}

for (const cloud of [false, true]) {
  for (const outcome of ['sent', 'saved', 'skipped']) {
    test(`A13 D09 cloud=${cloud}, report outcome=${outcome} retains the actual report receipt`, async t => {
      const f = setup(t, [request('report', { outcome: { kind: outcome, ...(outcome === 'sent' ? { reportId: 'report-42' } : {}) } })]);
      f.reply = async req => req.method === 'settings.get' ? { cloud: { enabled: cloud } } : null;
      const ui = await card(f);
      visible(ui, outcome === 'sent' ? 'Sent · report report-42' : outcome === 'saved' ? 'Saved locally' : 'Not sent');
      assert.equal(ui.find('Send to Kettu'), undefined);
    });
  }
}
for (const cloud of [false, true]) {
  test(`A13 D09 cloud=${cloud}, pending report shows details and allows skip`, async t => {
    const f = setup(t, [request('report')]);
    f.reply = async req => req.method === 'settings.get' ? { cloud: { enabled: cloud } } : null;
    const ui = await card(f);
    visible(ui, 'Fixture connection problem');
    visible(ui, 'The test host refused a request');
    visible(ui, 'fixture_error');
    visible(ui, cloud ? 'Send to Kettu' : 'Save locally');
    await click(ui, "Don't send");
    rpc(f, 'sessions.answerReport', { sessionId, entryId, outcome: { kind: 'skipped' } });
  });
}

for (const kind of ['publishing', 'published', 'held', 'failed', 'later', 'expired', 'ended', 'interrupted']) {
  for (const version of ['new listing', 'new version', 'unlist']) {
    test(`A14 ${version}, outcome=${kind}`, async t => {
      const raw = request('publish', { action: version === 'unlist' ? 'unlist' : 'publish',
        listingId: version === 'new listing' ? undefined : 'listing-1',
        previous: version === 'new version' ? '0.9.0' : undefined,
        outcome: { kind, handle: 'fixture-author', version: '1.0.0', message: 'Fixture publish refused', problems: [] } });
      const ui = await card(setup(t, [raw]));
      visible(ui, { publishing: 'Publishing', published: 'Published', held: 'waiting for review', failed: 'Fixture publish refused',
        later: 'Not published', expired: 'No answer in time', ended: 'The turn ended first', interrupted: 'Kettu stopped before' }[kind]);
      assert.equal(ui.find('Publish'), undefined);
    });
  }
}
for (const action of ['publish', 'unlist']) {
  for (const decision of ['confirm', 'later']) {
    test(`A14 ${action} ${decision} targets its own entry`, async t => {
      const f = setup(t, [request('publish', { action, listingId: 'listing-1', previous: '0.9.0' })]);
      const ui = await card(f);
      visible(ui, 'Fixture workflow');
      await click(ui, decision === 'later' ? 'Not now' : action === 'publish' ? 'Publish 1.0.0' : 'Unlist');
      assert.equal(f.calls.filter(call => call.method === 'market.answerPublish').length, 1);
      assert.equal(f.calls.at(-1).params.sessionId, sessionId);
      assert.equal(f.calls.at(-1).params.entryId, entryId);
      assert.equal(f.calls.at(-1).params.decision, decision);
    });
  }
}

const botLabels = { create: 'Create', update: 'Update', delete: 'Delete', role_edit: 'Save role' };
for (const action of Object.keys(botLabels)) {
  for (const kind of ['done', 'declined', 'expired', 'ended', 'failed']) {
    test(`A15 bot ${action}/${kind} is settled and names its answer device`, async t => {
      const ui = await card(setup(t, [bot(action, { outcome: { kind, botId: 'bot-1', message: 'Fixture bot refused' }, device })]));
      visible(ui, device.name);
      const result = kind === 'done' ? { create: 'Created Bot', update: 'Updated Bot', delete: 'Deleted Bot', role_edit: 'Updated role for' }[action]
        : kind === 'failed' ? 'Fixture bot refused' : kind === 'expired' ? 'Bot change expired' : 'Declined Bot change for';
      visible(ui, result);
      assert.equal(ui.find(botLabels[action]), undefined);
    });
  }
  for (const keepSessions of [false, true]) {
    for (const decision of ['confirm', 'decline']) {
      test(`A15 bot ${action}/${decision}, keepSessions=${keepSessions}`, async t => {
        const raw = bot(action, { sessions: 3 });
        raw.bot.keepSessions = keepSessions;
        const f = setup(t, [raw]);
        const ui = await card(f);
        if (action === 'delete') visible(ui, `${keepSessions ? 'Keeps' : 'Deletes'} 3 historical sessions`);
        await click(ui, decision === 'confirm' ? botLabels[action] : "Don't");
        rpc(f, 'bots.answerChange', { sessionId, entryId, decision, keepSessions });
      });
    }
  }
}

for (const legacy of [false, true]) {
  test(`A16 workflow suggestion ${legacy ? 'rawInput compatibility' : 'host suggestion'} can start and open returned task`, async t => {
    const raw = permission({}, { permission: undefined, title: 'suggest_workflow', status: 'completed',
      rawInput: JSON.stringify({ workflow_id: 'release', task: 'Run fixture tests', pace: 'thorough' }),
      structured: legacy ? undefined : { suggestion: { id: 'wfs-abcdefghijkl' } },
      content: [{ type: 'text', text: legacy ? 'Workflow test-workflow' : 'wfs-abcdefghijkl' }] });
    const f = setup(t, [raw]);
    const suggestion = { id: 'wfs-abcdefghijkl', sessionId, purpose: 'start', source: { kind: 'library', workflowId: 'release' },
      workflow, hash: 'fixture-approved-version', approves: false, task: 'Run fixture tests', pace: 'thorough', agentId: 'codex',
      tools: [], facts: { runs: 0, worktree: true }, answer: { kind: 'waiting' }, createdAt: 1 };
    f.reply = async req => {
      if (req.method === 'workflows.suggestions') return [suggestion];
      if (req.method === 'workflows.answerSuggestion') return { ...suggestion, answer: { kind: 'started', taskId: 'task-1', items: [] } };
      if (req.method === 'tasks.start' || req.method === 'tasks.get') return task({ id: 'task-1', title: 'Run fixture tests' });
      return [{ id: 'release', name: workflow.name, workflow }];
    };
    if (!legacy) {
      const update = f.wire.receive({ type: 'event', event: { type: 'workflows.suggestion', suggestion } });
      assert.ok(update, 'A workflows.suggestion event must deliver the host suggestion to the session');
      f.store.receiveUpdate('host', update);
    }
    const ui = await renderComponent('SessionDetailPage', { store: f.store, sessionId: f.id });
    ui.instance.expandedKeys = f.store.conversation.map(row => row.id);
    ui.refresh();
    visible(ui, 'Run fixture tests');
    await click(ui, 'Start');
    const started = f.calls.filter(call => call.method === (legacy ? 'tasks.start' : 'workflows.answerSuggestion'));
    assert.equal(started.length, 1);
    if (legacy) {
      assert.equal(started[0].params.fromSession, sessionId);
      assert.equal(started[0].params.workflowId, 'release');
      visible(ui, 'Open');
    } else {
      assert.equal(started[0].params.id, suggestion.id);
      assert.equal(started[0].params.answer, 'start');
      visible(ui, 'Open task');
    }
    await click(ui, legacy ? 'Open' : 'Open task');
    rpc(f, 'tasks.get', { taskId: 'task-1' });
  });
}
for (const outcome of ['submitted', 'dismissed']) {
  test(`A17 blocking GenUI waiting to ${outcome} updates card and pending count`, async t => {
    const f = setup(t, [genui([{ type: 'text', content: 'Choose a deployment' }])], { permissionCount: 1 });
    const ui = await card(f);
    visible(ui, 'Choose a deployment');
    assert.equal(f.store.sessions[0].pendingRequestCount, 1);
    await click(ui, outcome === 'submitted' ? 'Apply' : 'Dismiss');
    if (outcome === 'submitted') {
      rpc(f, 'genui.submit', { sessionId, entryId, action: 'apply', label: 'Apply', state: genui([]).state });
    } else rpc(f, 'genui.dismiss', { sessionId, entryId });
    f.patch([{ op: 'entry.update', id: entryId, changes: { status: outcome } },
      { op: 'session.update', changes: { permissionCount: 0, attention: 'none', status: 'running' } }]);
    visible(await card(f), outcome === 'submitted' ? 'Submitted' : 'Dismissed');
    assert.equal(f.store.sessions[0].pendingRequestCount, 0);
    assert.equal(f.store.sessions[0].phase, 'running');
  });
}
