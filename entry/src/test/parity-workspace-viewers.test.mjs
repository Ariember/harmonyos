import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeBoundary } from './parity/workspace-native.mjs';
import { workspace, gitWorkspace, panel, shown, requested, settle, failure, pullRequest } from './parity/workspace-fixture.mjs';

function externalLinks(ui) {
  const opened = [];
  for (const node of ui.nodes()) {
    node.instance.getUIContext = () => ({ getHostContext: () => ({
      async openLink(url) { opened.push(url); },
    }) });
  }
  return opened;
}

for (const state of ['not-installed', 'signed-out', 'ready']) {
  test(`Y23 known PR summary survives a refresh failure with gh=${state}`, async t => {
    const f = gitWorkspace(t, { replies: {
      'git.currentPullRequest': pullRequest(),
      'git.pullRequest': failure('unavailable', 'GitHub unavailable'),
      'git.tools': { git: { found: true }, gh: { state } }, 'git.watchReferences': null,
    } });
    const ui = await panel(f, 'Changes');
    await ui.click('Open pull request');
    await settle(ui);
    requested(f, 'git.pullRequest', { url: pullRequest().url });
    shown(ui, 'Repair search', 'Copy reference', 'Open on GitHub');
  });
}

for (const kind of ['pull', 'issues']) {
  for (const gh of ['not-installed', 'signed-out', 'ready']) {
    test(`Y23 ${kind} viewer with gh=${gh} retains reference and explains read failure`, async t => {
      const url = `https://github.com/acme/app/${kind}/7`;
      const method = kind === 'pull' ? 'git.pullRequest' : 'git.issue';
      const native = nativeBoundary();
      const f = workspace(t, { native, entries: [{ id: 'reference', kind: 'agent',
        markdown: `[acme/app#7](${url})` }], replies: {
        [method]: failure('unavailable', 'GitHub unavailable'),
        'git.tools': { git: { found: true }, gh: { state: gh } },
        'git.watchReferences': null,
      } });
      const ui = f.show();
      const opened = externalLinks(ui);
      await ui.click('acme/app#7');
      await settle(ui);
      assert.deepEqual(opened, [], 'GitHub references must open their in-app viewer before any external navigation');
      requested(f, method, { url });
      shown(ui, 'acme/app #7');
      const message = gh === 'ready' ? 'GitHub unavailable' : gh === 'signed-out' ?
        'Sign in to the GitHub CLI on Desktop with gh auth login.' :
        `Install the GitHub CLI (gh) on Desktop to see ${kind === 'pull' ? 'pull requests' : 'issues'} here.`;
      shown(ui, message, 'Retry', 'Open on GitHub');
      await ui.click('Open on GitHub');
      shown(ui, 'Open', 'Cancel');
      assert.deepEqual(opened, []);
      await ui.click('Cancel');
      assert.deepEqual(opened, []);
      await ui.click('Open on GitHub');
      await ui.click('Open');
      await settle(ui);
      assert.deepEqual(opened, [url]);
    });
  }
}

test('Y23 issue opens its linked pull request using the returned URL', async t => {
  const url = 'https://github.com/acme/app/issues/7';
  const linked = 'https://github.com/acme/app/pull/9';
  const native = nativeBoundary();
  const f = workspace(t, { native, entries: [{ id: 'issue', kind: 'agent', markdown: `[acme/app#7](${url})` }], replies: {
    'git.issue': { kind: 'issue', issue: { owner: 'acme', repo: 'app', number: 7, title: 'Broken search', url,
      state: 'completed', comments: 0, labels: [], labelCount: 0, createdAt: 1, closedAt: 2,
      closedBy: { number: 9, url: linked, state: 'merged' } } },
    'git.pullRequest': pullRequest({ number: 9, url: linked }), 'git.watchReferences': null,
  } });
  const ui = f.show();
  const opened = externalLinks(ui);
  await ui.click('acme/app#7');
  await settle(ui);
  assert.deepEqual(opened, [], 'Issue references must open their in-app viewer');
  await ui.click('#9');
  await settle(ui);
  requested(f, 'git.pullRequest', { url: linked });
  shown(ui, 'Repair search', 'Copy reference');
  await ui.click('Copy reference');
  await settle(ui);
  assert.deepEqual(native.clipboard, ['acme/app#9']);
  shown(ui, 'Copied');
});

const reasons = [
  ['not_found', 'The plugin found nothing at this address.'],
  ['disabled', 'The plugin is off.'],
  ['crashed', "The plugin's script stopped."],
  ['timeout', 'The plugin took too long to answer.'],
  ['unavailable', "The plugin couldn't be reached."],
];

for (const [reason, message] of reasons) {
  test(`Y24 supported plugin link ${reason} retries the same plugin and confirms external opening`, async t => {
    const url = 'https://issues.example.test/team/42';
    const f = workspace(t, { entries: [{ id: 'plugin-link', kind: 'agent', markdown: `[Issue 42](${url})` }], replies: {
      'plugins.refs': { plugins: [
        { pluginId: 'issues', name: 'issues', title: 'Issue Tracker', mentions: [],
          links: [{ id: 'issue', patterns: ['https://issues.example.test/team/*'] }] },
        { pluginId: 'other', name: 'other', title: 'Other tracker', mentions: [],
          links: [{ id: 'issue', patterns: ['https://other.example.test/*'] }] },
      ] },
      'plugins.linkCard': { ok: false, error: { code: reason } },
    } });
    const ui = f.show();
    const opened = externalLinks(ui);
    await ui.click('Issue 42');
    await settle(ui);
    assert.deepEqual(opened, [], 'Supported plugin links must resolve their card before external navigation');
    requested(f, 'plugins.linkCard', { pluginId: 'issues', link: 'issue', url });
    shown(ui, 'Issue Tracker', "Can't read this link", message);
    await ui.click('Retry');
    await settle(ui);
    assert.equal(f.requests('plugins.linkCard').length, 2);
    assert.ok(f.requests('plugins.linkCard').every(request => request.params.pluginId === 'issues'));
    await ui.click('Open');
    shown(ui, 'Open', 'Cancel');
    assert.deepEqual(opened, []);
    await ui.click('Cancel');
    assert.deepEqual(opened, []);
    await ui.click('Open');
    await ui.click('Open');
    await settle(ui);
    assert.deepEqual(opened, [url]);
  });
}

for (const kind of ['pull', 'issues']) {
  test(`Y23 ${kind} viewer copies its exact reference from the native clipboard action`, async t => {
    const native = nativeBoundary();
    const url = `https://github.com/acme/app/${kind}/7`;
    const method = kind === 'pull' ? 'git.pullRequest' : 'git.issue';
    const f = workspace(t, { native, entries: [{ id: 'reference', kind: 'agent', markdown: `[acme/app#7](${url})` }],
      replies: { [method]: kind === 'pull' ? pullRequest() : { kind: 'issue', issue: {
        owner: 'acme', repo: 'app', number: 7, title: 'Broken search', url, state: 'open',
        comments: 0, labels: [], labelCount: 0, createdAt: 1,
      } }, 'git.watchReferences': null } });
    const ui = f.show();
    const opened = externalLinks(ui);
    await ui.click('acme/app#7');
    await settle(ui);
    assert.deepEqual(opened, []);
    await ui.click('Copy reference');
    await settle(ui);
    assert.deepEqual(native.clipboard, ['acme/app#7']);
  });
}
