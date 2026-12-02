import { readFileSync } from 'node:fs';
import { arkModule, render } from './arkui.mjs';
import { settle } from './entries-fixture.mjs';

export function visibleUsageHost(index) {
  const root = render('Index', {}, { view: index, shallow: true });
  const page = root.nodes().find(node => /^Usage(?:TabView|Page|View)$/.test(node.type));
  if (!page) return undefined;
  const props = page.args[0];
  return props.hostId ?? props.store?.selectedHostId ?? null;
}

// Native lifecycle dependencies stay at the platform boundary. StorageLink/Watch
// delivery uses the declarations on the real root component, not a test router.
export async function abilityFixture(t, store, services = {}) {
  const storage = new Map();
  const initialized = [];
  const bindingSource = readFileSync(new URL('../../main/ets/pages/Index.ets', import.meta.url), 'utf8');
  const links = [...bindingSource.matchAll(/@StorageLink\((\w+)\)\s*(?:@Watch\('([^']+)'\)\s*)?(\w+):/g)];
  const boundary = name => (...args) => initialized.push([name, args]);
  let root;
  let entryModule;
  const AppStorage = {
    get: key => storage.get(key),
    setOrCreate(key, value) {
      storage.set(key, value);
      for (const [, constant, watcher, property] of links) {
        if (!root || entryModule[constant] !== key) continue;
        root.instance[property] = value;
        if (watcher) root.instance[watcher]();
      }
    },
  };
  entryModule = arkModule('entryability/EntryAbility.ets', {
    UIAbility: class {}, AppStorage, registerHarmonyCrypto: boundary('crypto'),
    initializeDeviceCache: boundary('cache'), initializeDrafts: boundary('drafts'),
    initializeAppearancePrefs: boundary('appearance'), initializeAccount: boundary('account'),
    securityLock: { initialize: boundary('lock'), onForeground: boundary('foreground'), onBackground: boundary('background') },
    relayRegions: { initialize: boundary('relays'), setForeground: boundary('relayForeground') },
    accountSession: { completeSignIn: async () => false }, refreshAccount: async () => {},
    connection: { createNetConnection: () => ({ on() {}, register(callback) { callback(); }, unregister() {} }),
      getDefaultNetSync: () => ({ netId: 0 }) },
    ConfigurationConstant: { ColorMode: { COLOR_MODE_DARK: 0 } },
    setSystemFontScale: boundary('font'), i18n: { System: { getSystemLanguage: () => 'en' } },
    hilog: { info() {} }, ...services,
  });
  const ability = new entryModule.EntryAbility();
  ability.context = { cacheDir: '/test/cache', filesDir: '/test/files', config: { colorMode: 1, fontSizeScale: 1 } };
  const { Index } = arkModule('pages/Index.ets', { ...entryModule, AppStorage, AppStore: store.constructor });
  root = { instance: new Index.View() };
  Object.assign(root.instance, { store, viewportWidth: 390, splashActive: false, shellReady: true });
  store.foreground = false;
  t.after(() => ability.onDestroy());
  return {
    ability, root, storage, initialized,
    async deliver(want, temperature) {
      if (temperature === 'cold') ability.onCreate(want, {});
      else ability.onNewWant(want, {});
      await settle();
    },
  };
}
