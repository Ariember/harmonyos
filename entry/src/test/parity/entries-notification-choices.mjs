import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deferred } from './entries-fixture.mjs';

const { keys } = JSON.parse(readFileSync(new URL('../../../../kettu_kit/src/test/vectors/push-vectors.json', import.meta.url), 'utf8'));

// Host replies use the pinned iOS notifications.get/set contract.
export function notificationChoices(f) {
  const states = new Map();
  const pending = new Map();
  f.replies.set('notifications.get', (_request, hostId) => structuredClone(states.get(hostId)));
  f.replies.set('notifications.set', async (request, hostId) => {
    assert.ok(states.has(hostId), 'Notification choices must be known before changing them');
    assert.deepEqual(Object.keys(request.params), ['choices']);
    assert.deepEqual(Object.keys(request.params.choices), ['muted']);
    assert.ok(Array.isArray(request.params.choices.muted));
    const receipt = pending.get(hostId);
    pending.delete(hostId);
    if (receipt) await receipt.promise;
    const state = states.get(hostId);
    state.choices.muted = [...request.params.choices.muted];
    return structuredClone(state);
  });
  return {
    seed(hostId, muted) {
      if (muted === undefined) { states.delete(hostId); return; }
      states.set(hostId, {
        choices: { permission: true, turnEnded: true, errors: true, routines: false,
          onlyAway: true, details: true, muted: [...muted] },
        target: { apns: false, activityStart: false, activityUpdate: false }, signedIn: true,
        host: { id: keys.hostId, key: keys.hostPublicKey },
      });
    },
    async load(hostId) {
      if (!states.has(hostId)) return;
      const client = f.clients.get(hostId);
      assert.ok(client, 'The source host must be connected');
      await client.call(client.wire.request('notifications.get'));
    },
    state: hostId => structuredClone(states.get(hostId)),
    holdNextSet(hostId) {
      assert.ok(!pending.has(hostId), 'Only one held receipt per host');
      const receipt = deferred();
      pending.set(hostId, receipt);
      return receipt;
    },
  };
}
