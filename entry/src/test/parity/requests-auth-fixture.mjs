import { arkModule } from './arkui.mjs';

export function authentication(t, resultCode) {
  const calls = [];
  const storage = new Map();
  const prefs = new Map([['lockEnabled', true]]);
  const userAuth = {
    AuthTrustLevel: { ATL1: 1, ATL2: 2 },
    UserAuthType: { FACE: 2, FINGERPRINT: 1, PIN: 0 },
    getAvailableStatus() {},
    getUserAuthInstance(params, widget) {
      calls.push({ params, widget });
      let listener;
      return {
        on(_event, callback) { listener = callback; },
        off() {},
        start() { queueMicrotask(() => listener.onResult({ result: resultCode })); },
        cancel() { listener.onResult({ result: 12500003 }); },
      };
    },
  };
  const { securityLock } = arkModule('state/SecurityLockStore.ets', {
    userAuth,
    preferences: { getPreferencesSync: () => ({
      getSync: (key, fallback) => prefs.get(key) ?? fallback,
      putSync: (key, value) => prefs.set(key, value), flush: async () => {},
    }) },
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) },
    cryptoFramework: { createRandom: () => ({ generateRandomSync: () => ({ data: new Uint8Array(16).fill(7) }) }) },
    hilog: { info() {}, warn() {} },
  });
  securityLock.initialize({});
  // Keep components' imported singleton while binding its production methods to the native fixture.
  const shared = arkModule('state/SecurityLockStore.ets').securityLock;
  const previous = { ...shared };
  const prototype = Object.getPrototypeOf(shared);
  Object.assign(shared, securityLock);
  Object.setPrototypeOf(shared, Object.getPrototypeOf(securityLock));
  t.after(() => {
    Object.assign(shared, previous);
    Object.setPrototypeOf(shared, prototype);
  });
  return { securityLock: shared, calls, storage };
}
