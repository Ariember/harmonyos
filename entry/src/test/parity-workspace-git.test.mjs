import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeBoundary } from './parity/workspace-native.mjs';
import {
  gitWorkspace, gitStatus, pullRequest, dirty, changes, folder, panel, shown,
  enabled, requested, change, settle, failure,
} from './parity/workspace-fixture.mjs';

for (const operation of ['merge', 'rebase', 'cherry-pick', 'revert']) {
  for (const conflicted of [0, 2]) {
    test(`Y01 ${operation} with ${conflicted} conflicts outranks dirty, ahead and PR state`, async t => {
      const f = gitWorkspace(t, { status: { operation: { kind: operation },
        changes: { ...dirty, conflicted }, upstream: { name: 'origin/feature/parity', ahead: 2, behind: 1 } },
      replies: { 'git.currentPullRequest': pullRequest() } });
      const ui = await panel(f, 'Changes');
      shown(ui, `Copy git ${operation} --continue`);
      if (conflicted) {
        await ui.click('Ask the agent to resolve');
        assert.ok(f.store.activeDraft.text.includes(operation));
        assert.ok(f.store.activeDraft.text.includes('conflict'));
        assert.equal(f.requests('sessions.prompt').length, 0);
      } else {
        await ui.click(`Copy git ${operation} --continue`);
        shown(ui, 'Copied');
      }
      assert.equal(f.requests('git.push').length, 0);
    });
  }
}

for (const [name, status, label, disabled] of [
  ['dirty-diverged', { changes: dirty, upstream: { name: 'origin/feature/parity', ahead: 2, behind: 1 } }, 'Commit…', 'Commit and push'],
  ['clean-diverged', { upstream: { name: 'origin/feature/parity', ahead: 2, behind: 1 } }, 'Ask the agent to rebase', 'Pull 1'],
  ['behind-only', { upstream: { name: 'origin/feature/parity', ahead: 0, behind: 3 } }, 'Pull', null],
]) {
  test(`Y02 ${name} selects the safe next Git action`, async t => {
    const f = gitWorkspace(t, { status, replies: { 'git.pull': { status: gitStatus() } } });
    const ui = await panel(f, 'Changes');
    enabled(ui, label);
    if (disabled) enabled(ui, disabled, false);
    await ui.click(label);
    if (name === 'clean-diverged') {
      assert.ok(f.store.activeDraft.text.includes('rebase'));
      assert.equal(f.requests('git.pull').length, 0);
    }
    if (name === 'behind-only') requested(f, 'git.pull', { projectPath: folder });
  });
}

for (const [name, status, label] of [
  ['non-repository', { repo: null }, 'Not a Git repository'],
  ['detached', { head: { branch: null, oid: 'c1', detached: true } }, 'Detached HEAD'],
  ['unborn', { head: { branch: 'main', oid: null, detached: false } }, 'No commits yet'],
  ['no-branch', { head: { branch: null, oid: null, detached: false } }, 'No commits yet'],
  ['no-remote', { upstream: null, remote: null, push: { kind: 'noRemote' } }, 'Publish this repository to GitHub'],
]) {
  test(`Y03 ${name} shows the applicable repository state`, async t => {
    const f = gitWorkspace(t, { status });
    const ui = await panel(f, 'Changes');
    shown(ui, label);
    assert.equal(f.requests('git.push').length, 0);
  });
}

for (const visibility of ['Private', 'Public']) {
  test(`Y03 publishing a repository carries ${visibility.toLowerCase()} visibility`, async t => {
    const f = gitWorkspace(t, { status: { upstream: null, remote: null, push: { kind: 'noRemote' } }, replies: {
      'git.publish': { status: gitStatus() },
    } });
    const ui = await panel(f, 'Changes');
    await ui.click('Publish…');
    await ui.click(visibility);
    await settle(ui);
    requested(f, 'git.publish', { projectPath: folder, visibility: visibility.toLowerCase() });
  });
}

for (const [name, status, label] of [
  ['unpublished-with-commits', { upstream: null, commits: [{ oid: 'c1', subject: 'Repair', authoredAt: 1, pushed: false }],
    push: { ...gitStatus().push, setUpstream: true } }, 'Publish branch'],
  ['unpublished-without-commits', { upstream: null, push: { ...gitStatus().push, setUpstream: true } }, 'All up to date'],
  ['two-ahead', { upstream: { name: 'origin/feature/parity', ahead: 2, behind: 0 } }, 'Push 2 commits'],
]) {
  test(`Y04 ${name} exposes the correct action and waits before PR creation`, async t => {
    const f = gitWorkspace(t, { status });
    const ui = await panel(f, 'Changes');
    shown(ui, label);
    assert.equal(f.requests('git.createPullRequest').length, 0);
  });
}

test('Y04 push to the default branch waits for explicit confirmation', async t => {
  const f = gitWorkspace(t, { status: {
    head: { branch: 'main', oid: 'c2', detached: false }, push: { ...gitStatus().push, branch: 'main' },
    upstream: { name: 'origin/main', ahead: 2, behind: 0 },
  }, replies: { 'git.push': { status: gitStatus() } } });
  const ui = await panel(f, 'Changes');
  await ui.click('Push 2 commits');
  assert.equal(f.requests('git.push').length, 0);
  shown(ui, "This is the repository's default branch. The commits go straight to it on the remote.");
  await ui.click('Push');
  requested(f, 'git.push', { projectPath: folder, remote: 'origin', branch: 'main' });
});

test('Y09 branch held by another worktree cannot be selected', async t => {
  const f = gitWorkspace(t, { replies: { 'git.branches': {
    branches: [
      { name: 'feature/parity', oid: 'c2', current: true, worktree: folder },
      { name: 'occupied', oid: 'c3', current: false, worktree: '/repo/other-wt' },
    ], remoteBranches: [], remotes: [gitStatus().remote],
  } } });
  const ui = await panel(f, 'Changes');
  await ui.click('feature/parity');
  await settle(ui);
  requested(f, 'git.branches', { projectPath: folder });
  shown(ui, 'occupied is checked out in /repo/other-wt');
  enabled(ui, 'occupied', false);
  await ui.click('occupied');
  assert.equal(f.requests('git.switchBranch').length, 0);
});

test('Y09 offline cached changes remain readable while remote writes are disabled', async t => {
  const f = gitWorkspace(t, { status: { changes: dirty, upstream: { name: 'origin/feature/parity', ahead: 2, behind: 0 } } });
  const ui = await panel(f, 'Changes');
  shown(ui, 'one.ts');
  f.store.hosts[0] = { ...f.store.hosts[0], connection: 'offline', signal: 'offline' };
  f.store.syncSelection();
  await settle(ui);
  shown(ui, 'one.ts');
  enabled(ui, 'Fetch', false);
  enabled(ui, 'Commit and push', false);
  await ui.click('Commit and push');
  assert.equal(f.requests('git.push').length, 0);
});

test('Y08 a pending commit disables discard until the operation finishes', async t => {
  let finish;
  const committing = new Promise(resolve => { finish = resolve; });
  t.after(() => finish?.({ status: gitStatus() }));
  const f = gitWorkspace(t, { status: { changes: dirty }, replies: {
    'git.commitMessage': 'Fix', 'git.commitChanges': () => committing,
  } });
  const ui = await panel(f, 'Changes');
  await ui.click('Commit…');
  await change(ui, 'Summary', 'Fix');
  const pending = ui.click('Commit');
  ui.refresh();
  enabled(ui, 'Discard…', false);
  assert.equal(f.requests('git.discardChanges').length, 0);
  finish({ status: gitStatus() });
  await pending;
});

for (const [state, pr, label] of [
  ['failed-checks', pullRequest({ checks: { state: 'failing', passed: 1, failed: 1, pending: 0,
    runs: [{ name: 'lint', outcome: 'failed', startedAt: 1, completedAt: 2 }] } }), 'Ask the agent to fix'],
  ['mergeable', pullRequest(), 'Merge on GitHub'],
  ['draft', pullRequest({ state: 'draft' }), 'The pull request is a draft'],
  ['conflict', pullRequest({ mergeable: 'conflicting' }), 'Conflicts with main'],
  ['checks', pullRequest({ checks: { state: 'pending', passed: 0, failed: 0, pending: 1, runs: [] } }), 'Waiting for checks'],
  ['review', pullRequest({ review: 'review_required' }), 'Waiting for a review'],
  ['merged', pullRequest({ state: 'merged', mergedAt: 3 }), 'Switch to main'],
  ['closed', pullRequest({ state: 'closed', closedAt: 3 }), 'Open on GitHub'],
]) {
  test(`Y05 synchronized branch with ${state} PR exposes its action or waiting reason`, async t => {
    const f = gitWorkspace(t, { replies: { 'git.currentPullRequest': pr } });
    const ui = await panel(f, 'Changes');
    shown(ui, label);
    if (state === 'failed-checks') {
      await ui.click(label);
      assert.ok(f.store.activeDraft.text.includes('lint'));
      assert.ok(f.store.activeDraft.text.includes(pr.url));
      assert.equal(f.requests('sessions.prompt').length, 0);
    }
    if (['draft', 'conflict', 'checks', 'review'].includes(state)) assert.equal(ui.find('Merge on GitHub'), undefined);
  });
}

for (const mode of ['gh-missing', 'default-branch', 'pr-read-error']) {
  test(`Y06 ${mode} preserves useful Git state`, async t => {
    const f = gitWorkspace(t, { status: mode === 'default-branch' ? {
      head: { branch: 'main', oid: 'c1', detached: false }, push: { ...gitStatus().push, branch: 'main' },
    } : {}, replies: {
      'git.currentPullRequest': mode === 'pr-read-error' ? failure('unavailable', 'PR unavailable') : null,
      ...(mode === 'gh-missing' ? { 'git.tools': { git: { found: true }, gh: { state: 'not-installed' } } } : {}),
    } });
    const ui = await panel(f, 'Changes');
    if (mode === 'gh-missing') {
      await ui.click('Open on GitHub');
      shown(ui, 'https://github.com/acme/app/compare/main...feature%2Fparity?expand=1', 'Open', 'Cancel');
    } else if (mode === 'default-branch') shown(ui, 'All up to date');
    else shown(ui, 'one.ts', 'two.ts', 'PR unavailable');
  });
}

for (const action of ['Commit', 'Commit and push', 'Commit and publish branch']) {
  for (const remoteFailure of [false, true]) {
    test(`Y07 ${action} selected files with remote ${remoteFailure ? 'failure' : 'success'}`, async t => {
      const f = gitWorkspace(t, { status: { changes: dirty,
        ...(action.includes('publish') ? { upstream: null, push: { ...gitStatus().push, setUpstream: true } } : {}),
      }, replies: {
        'git.commitMessage': 'Repair selected file',
        'git.commitChanges': { status: gitStatus({ commits: [{ oid: 'new-commit', subject: 'Repair selected file', authoredAt: 3, pushed: false }] }) },
        'git.push': remoteFailure ? failure('unavailable', 'Push rejected') : { status: gitStatus() },
        'git.publishBranch': remoteFailure ? failure('unavailable', 'Publish rejected') : { status: gitStatus() },
      } });
      const ui = await panel(f, 'Changes');
      await ui.click('Select all files');
      await ui.click('Include one.ts in the commit');
      await ui.click('Commit…');
      await settle(ui);
      requested(f, 'git.commitMessage', { projectPath: folder, paths: ['src/one.ts'] });
      await change(ui, 'Summary', 'Repair selected file');
      await ui.click(action);
      await settle(ui);
      requested(f, 'git.commitChanges', { projectPath: folder, paths: ['src/one.ts'], message: 'Repair selected file' });
      if (action === 'Commit') assert.equal(f.requests('git.push').length, 0);
      else if (remoteFailure) shown(ui, action.includes('publish') ? 'Publish rejected' : 'Push rejected');
      if (action !== 'Commit') {
        const method = action.includes('publish') ? 'git.publishBranch' : 'git.push';
        requested(f, method, { projectPath: folder, remote: 'origin' });
        const writes = f.calls.filter(call => ['git.commitChanges', method].includes(call.method));
        assert.deepEqual(writes.map(call => call.method), ['git.commitChanges', method]);
      }
      shown(ui, 'Repair selected file');
    });
  }
}

for (const path of ['new.txt', 'src/one.ts']) {
  for (const confirm of [false, true]) {
    test(`Y08 ${confirm ? 'confirm' : 'cancel'} discard ${path}`, async t => {
      const f = gitWorkspace(t, { status: { changes: dirty }, replies: { 'git.discardChanges': { status: gitStatus() } } });
      const ui = await panel(f, 'Changes');
      await ui.click('Select all files');
      await ui.click(`Include ${path.split('/').at(-1)} in the commit`);
      await ui.click('Discard…');
      assert.equal(f.requests('git.discardChanges').length, 0);
      await ui.click(confirm ? 'Discard' : 'Cancel');
      await settle(ui);
      if (confirm) requested(f, 'git.discardChanges', { projectPath: folder, paths: [path] });
      else assert.equal(f.requests('git.discardChanges').length, 0);
    });
  }
}

for (const blocked of ['offline', 'operation']) {
  test(`Y08 ${blocked} disables destructive batch actions`, async t => {
    const f = gitWorkspace(t, { status: { changes: dirty, operation: blocked === 'operation' ? { kind: 'rebase' } : null } });
    const ui = await panel(f, 'Changes');
    if (blocked === 'offline') {
      f.store.hosts[0] = { ...f.store.hosts[0], connection: 'offline', signal: 'offline' };
      f.store.syncSelection();
      await settle(ui);
    }
    enabled(ui, 'Discard…', false);
    await ui.click('Discard…');
    assert.equal(f.requests('git.discardChanges').length, 0);
  });
}

for (const [label, method] of [['Fetch', 'git.fetch'], ['Pull', 'git.pull'], ['Push 2 commits', 'git.push']]) {
  test(`Y09 ${label} targets the session worktree`, async t => {
    const f = gitWorkspace(t, { status: { upstream: { name: 'origin/feature/parity', ahead: method === 'git.push' ? 2 : 0,
      behind: method === 'git.pull' ? 3 : 0 } }, replies: { [method]: { status: gitStatus() } } });
    const ui = await panel(f, 'Changes');
    await ui.click(label);
    await settle(ui);
    requested(f, method, { projectPath: folder });
  });
}

for (const create of [false, true]) {
  test(`Y09 ${create ? 'creating' : 'switching'} branch uses the worktree`, async t => {
    const f = gitWorkspace(t, { replies: { 'git.switchBranch': { status: gitStatus() },
      'git.branches': { branches: [{ name: 'feature/parity', current: true }, { name: 'main', current: false }],
        remoteBranches: [], remotes: [gitStatus().remote] },
    } });
    const ui = await panel(f, 'Changes');
    await ui.click('feature/parity');
    if (create) {
      await ui.click('New branch from here…');
      await change(ui, 'Name', 'feature/new');
      await ui.click('Create branch');
    } else await ui.click('main');
    await settle(ui);
    requested(f, 'git.switchBranch', { projectPath: folder, branch: create ? 'feature/new' : 'main', create });
  });
}

for (const stage of ['push', 'create']) {
  test(`Y10 PR ${stage} failure preserves completed work and prevents later writes`, async t => {
    let pushed = false;
    const f = gitWorkspace(t, { status: { upstream: { name: 'origin/feature/parity', ahead: 2, behind: 0 } }, replies: {
      'git.pullRequestDraft': { title: 'Repair search', body: 'Fix filtering' },
      'git.push': () => {
        if (stage === 'push') return failure('unavailable', 'Push rejected');
        pushed = true;
        return { status: gitStatus() };
      },
      'git.createPullRequest': () => {
        assert.equal(pushed, true, 'PR creation must follow a successful push');
        return failure('unavailable', 'PR creation rejected');
      },
    } });
    const ui = await panel(f, 'Changes');
    await ui.click('Create pull request…');
    await change(ui, 'Title', 'Repair search');
    await ui.click('Create pull request');
    await settle(ui);
    assert.equal(f.requests('git.createPullRequest').length, stage === 'push' ? 0 : 1);
    assert.equal(pushed, stage === 'create');
    shown(ui, stage === 'push' ? 'Push rejected' : 'PR creation rejected');
    if (stage === 'create') {
      assert.equal(ui.find('Push 2 commits'), undefined, 'The successful push remains reflected after PR failure');
      assert.deepEqual(f.calls.filter(call => ['git.push', 'git.createPullRequest'].includes(call.method))
        .map(call => call.method), ['git.push', 'git.createPullRequest']);
    }
  });
}

for (const [name, diff, expected] of [
  ['old-too-large', { oldSize: 1_048_577, newSize: 12, tooLarge: true }, 'One side of this change is over 1 MB, so it is only described here.'],
  ['new-too-large', { oldSize: 12, newSize: 1_048_577, tooLarge: true }, 'One side of this change is over 1 MB, so it is only described here.'],
  ['binary', { binary: true }, "A binary file's change is not shown."],
]) {
  test(`Y11 ${name} diff reports why its contents cannot be shown`, async t => {
    const f = gitWorkspace(t, { replies: { 'git.fileDiff': {
      path: 'src/one.ts', oldText: null, newText: null, binary: false, tooLarge: false, ...diff,
    } } });
    const ui = await panel(f, 'Changes');
    await ui.click('one.ts');
    await settle(ui);
    requested(f, 'git.fileDiff', { projectPath: folder, path: 'src/one.ts' });
    shown(ui, expected);
  });
}

test('Y11 commit diff asks the host for that commit against its first parent', async t => {
  const f = gitWorkspace(t, { status: { commits: [{ oid: 'merge-c3', subject: 'Merge feature', authoredAt: 3, pushed: true }] }, replies: {
    'git.commit': { oid: 'merge-c3', subject: 'Merge feature', body: '', authorName: 'Developer',
      authorEmail: 'dev@example.test', authoredAt: 3, files: changes },
    'git.fileDiff': { path: 'src/one.ts', oldText: 'parent one', newText: 'merged', binary: false, tooLarge: false },
  } });
  const ui = await panel(f, 'Changes');
  await ui.click('Merge feature');
  await settle(ui);
  await ui.click('one.ts');
  await settle(ui);
  requested(f, 'git.commit', { projectPath: folder, oid: 'merge-c3' });
  requested(f, 'git.fileDiff', { projectPath: folder, path: 'src/one.ts', ref: 'merge-c3' });
  shown(ui, 'parent one', 'merged');
});

for (const operation of ['merge', 'rebase', 'cherry-pick', 'revert']) {
  test(`Y01 resolved ${operation} copies its exact continue command`, async t => {
    const native = nativeBoundary();
    const f = gitWorkspace(t, { native, status: { operation: { kind: operation }, changes: { ...dirty, conflicted: 0 } } });
    const ui = await panel(f, 'Changes');
    await ui.click(`Copy git ${operation} --continue`);
    await settle(ui);
    assert.deepEqual(native.clipboard, [`git ${operation} --continue`]);
  });
}

test('Y07 selecting one file opens its own diff and preserves the selected commit paths', async t => {
  const f = gitWorkspace(t, { status: { changes: dirty }, replies: {
    'git.fileDiff': params => ({ path: params.path, oldText: 'old selected text', newText: 'new selected text', binary: false, tooLarge: false }),
    'git.commitMessage': 'Only one', 'git.commitChanges': { status: gitStatus() },
  } });
  const ui = await panel(f, 'Changes');
  await ui.click('Select all files');
  await ui.click('Include one.ts in the commit');
  await ui.click('one.ts');
  await settle(ui);
  requested(f, 'git.fileDiff', { projectPath: folder, path: 'src/one.ts' });
  shown(ui, 'old selected text', 'new selected text');
  await ui.click('Back');
  await ui.click('Commit…');
  await settle(ui);
  requested(f, 'git.commitMessage', { projectPath: folder, paths: ['src/one.ts'] });
  await change(ui, 'Summary', 'Only one');
  await ui.click('Commit');
  await settle(ui);
  requested(f, 'git.commitChanges', { projectPath: folder, paths: ['src/one.ts'], message: 'Only one' });
});

test('Y09 cached Git header displays when it was read after going offline', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const f = gitWorkspace(t);
  const ui = await panel(f, 'Changes');
  t.mock.timers.tick(120_000);
  f.store.hosts[0] = { ...f.store.hosts[0], connection: 'offline', signal: 'offline' };
  f.store.syncSelection();
  await settle(ui);
  assert.ok(ui.texts().some(text => text.includes('read') && text.includes('2 min')),
    'The cached repository must display its last successful read age');
  for (const label of ['Fetch', 'Pull', 'Push']) {
    const control = ui.find(label);
    if (control) enabled(ui, label, false);
  }
  assert.equal(f.requests('git.fetch').length, 0);
  assert.equal(f.requests('git.pull').length, 0);
  assert.equal(f.requests('git.push').length, 0);
});

test('Y10 a pending push gates PR creation until the successful receipt', async t => {
  let finish;
  const push = new Promise(resolve => { finish = resolve; });
  t.after(() => finish?.({ status: gitStatus() }));
  const f = gitWorkspace(t, { status: { upstream: { name: 'origin/feature/parity', ahead: 2, behind: 0 } }, replies: {
    'git.pullRequestDraft': { title: 'Repair search', body: 'Fix filtering' },
    'git.push': () => push, 'git.createPullRequest': pullRequest(),
  } });
  const ui = await panel(f, 'Changes');
  await ui.click('Create pull request…');
  await settle(ui);
  await change(ui, 'Title', 'Repair search');
  const pending = ui.click('Create pull request');
  await settle(ui);
  requested(f, 'git.push', { projectPath: folder, remote: 'origin', branch: 'feature/parity' });
  assert.equal(f.requests('git.createPullRequest').length, 0);
  finish({ status: gitStatus() });
  await pending;
  await settle(ui);
  requested(f, 'git.createPullRequest', { projectPath: folder, title: 'Repair search', base: 'main' });
  assert.deepEqual(f.calls.filter(call => ['git.push', 'git.createPullRequest'].includes(call.method)).map(call => call.method),
    ['git.push', 'git.createPullRequest']);
});

for (const state of ['not-installed', 'signed-out']) {
  test(`Y03 publishing with gh ${state} explains the unavailable capability without a write`, async t => {
    const f = gitWorkspace(t, { status: { upstream: null, remote: null, push: { kind: 'noRemote' } },
      replies: { 'git.tools': { git: { found: true }, gh: { state } } } });
    const ui = await panel(f, 'Changes');
    assert.equal(f.requests('git.publish').length, 0);
    const publish = ui.find('Publish…');
    if (publish) enabled(ui, 'Publish…', false);
    assert.ok(ui.texts().some(text => text.includes(state === 'not-installed' ? 'Install' : 'Sign in')));
  });
}
