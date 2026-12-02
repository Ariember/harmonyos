import test from 'node:test';
import assert from 'node:assert/strict';
import { authentication } from './parity/requests-auth-fixture.mjs';
import { setup, permission, card, renderComponent, visible, click, requestId, sessionId, rpc } from './parity/requests-fixture.mjs';

for (const [code, outcome] of [[12500003, 'canceled'], [12500001, 'failed'], [12500000, 'success']]) {
  test(`D07 native authentication ${outcome} preserves lock until successful and settles one attempt`, async t => {
    const auth = authentication(t, code);
    assert.equal(auth.securityLock.snapshot().locked, true);
    assert.equal(await auth.securityLock.unlock('Allow the agent request'), outcome);
    assert.equal(auth.securityLock.snapshot().locked, outcome !== 'success');
    assert.equal(auth.securityLock.snapshot().authenticating, false);
    assert.equal(auth.calls.length, 1);
    assert.equal(auth.calls[0].params.challenge.length, 16);
  });

  test(`D07 request authorization ${outcome} requires the approval-authentication preference and sends only on success`, async t => {
    const f = setup(t, [permission()]);
    const auth = authentication(t, code);
    const settings = await renderComponent('SecuritySettings', { store: f.store, security: auth.securityLock.snapshot() });
    // LockView.swift exposes this independently of the app-opening lock.
    visible(settings, 'Require it to allow a request');
    const label = settings.find('Require it to allow a request');
    let row = label.parent;
    while (row && !row.children.some(node => node.type === 'Toggle')) row = row.parent;
    assert.ok(row, 'The approval-authentication preference needs an editable toggle');
    row.children.find(node => node.type === 'Toggle').attrs.onChange(true);
    const ui = await card(f);
    await click(ui, 'Allow once');
    assert.equal(auth.calls.length, 1, 'Approval must invoke authentication');
    assert.equal(f.calls.filter(call => call.method === 'permissions.respond').length, outcome === 'success' ? 1 : 0);
  });
}

test('D07 rejecting a request uses its original action without authenticating', async t => {
  const auth = authentication(t, 12500001);
  const f = setup(t, [permission()]);
  const ui = await card(f);
  await click(ui, 'Deny once');
  assert.equal(auth.calls.length, 0);
  rpc(f, 'permissions.respond', { sessionId, requestId, optionId: 'deny' });
});
