import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeModules, arkModule } from './arkui.mjs';
import { abilityFixture } from './entries-ability.mjs';
import { settle, kit } from './entries-fixture.mjs';

const manifest = JSON.parse(readFileSync(new URL('../../main/module.json5', import.meta.url), 'utf8')).module;
const { keys } = JSON.parse(readFileSync(new URL('../../../../kettu_kit/src/test/vectors/push-vectors.json', import.meta.url), 'utf8'));
const formId = '41';
const FormParam = {
  IDENTITY_KEY: 'ohos.extra.param.key.form_identity',
  NAME_KEY: 'ohos.extra.param.key.form_name',
  DIMENSION_KEY: 'ohos.extra.param.key.form_dimension',
};

// The platform replays only actions produced by the real card/WantAgent. It never
// builds session URIs or decides which host/session a production action targets.
export function formRouterWant(action, id) {
  assert.equal(action.action, 'router');
  return { abilityName: action.abilityName, parameters: {
    [FormParam.IDENTITY_KEY]: id, params: JSON.stringify(action.params ?? {}),
  } };
}

// FormKit lifecycle and postCardAction contracts, API 9+.
// https://developer.huawei.com/consumer/en/doc/harmonyos-guides-V13/arkts-ui-widget-event-uiability-V13/
export function registeredForm(module, name, readProfile) {
  const extensions = (module.extensionAbilities ?? []).filter(item => item.type === 'form');
  assert.ok(extensions.length, 'E10 manifest registers a FormExtensionAbility for system cards');
  for (const extension of extensions) {
    const profiles = (extension.metadata ?? []).filter(item => item.name === 'ohos.extension.form');
    for (const metadata of profiles) {
      assert.ok(metadata.resource?.startsWith('$profile:'), 'form extension declares its profile');
      const config = readProfile(metadata.resource.slice(9));
      const form = config.forms.find(item => item.name.toLowerCase() === name.toLowerCase());
      if (form) return { extension, form };
    }
  }
  assert.fail(`registered ${name} system card`);
}

export async function widgetFixture(t, f, name, dimension, nativeServices = {}) {
  const { extension, form } = registeredForm(manifest, name, profile =>
    JSON.parse(readFileSync(new URL(`../../main/resources/base/profile/${profile}.json`, import.meta.url), 'utf8')));
  const updates = new Map();
  const updateCalls = [];
  const emitted = [];
  const pending = [];
  let provider;
  let native;
  let temperature = 'warm';
  const services = {
    AppStore: class { constructor() { return f.store; } },
    FormExtensionAbility: class {},
    formInfo: { FormParam },
    formBindingData: { createFormBindingData: data => ({ data: typeof data === 'string' ? data : JSON.stringify(data) }) },
    formProvider: { updateForm: async (id, data) => { updates.set(id, data); updateCalls.push({ id, data }); } },
    postCardAction(_component, action) {
      emitted.push(structuredClone(action));
      if (action.action === 'message') {
        assert.equal(typeof provider.onFormEvent, 'function', 'card message reaches its registered provider');
        pending.push(Promise.resolve(provider.onFormEvent(formId, JSON.stringify(action.params ?? {}))));
      } else {
        pending.push(deliver(formRouterWant(action, formId)));
      }
    },
    ...nativeServices,
  };
  native = await abilityFixture(t, f.store, services);
  await native.deliver({}, 'cold');
  const modules = nativeModules(services);
  const exports = modules.load(extension.srcEntry.replace(/^\.\/ets\//, ''));
  const Provider = Object.values(exports).find(value => typeof value === 'function' && value.prototype?.onAddForm);
  assert.ok(Provider, 'registered form provider implements onAddForm');
  provider = new Provider();
  provider.context = { ...native.ability.context, startAbility: deliver };
  const initial = await provider.onAddForm({ parameters: {
    [FormParam.IDENTITY_KEY]: formId, [FormParam.NAME_KEY]: form.name,
    [FormParam.DIMENSION_KEY]: dimension,
  } });
  await settle();
  const path = form.src.replace(/^\.\/ets\//, '').replace(/\.ets$/, '') + '.ets';
  const viewExports = modules.load(path);
  const viewName = Object.keys(viewExports).find(key => viewExports[key]?.View);
  assert.ok(viewName, 'form profile resolves to a production ArkUI card');
  const ui = modules.render(viewName, path, data());
  t.after(() => provider.onRemoveForm?.(formId));

  function data() {
    const binding = updates.get(formId) ?? initial;
    assert.ok(binding?.data, 'onAddForm/updateForm supplies real card binding data');
    return typeof binding.data === 'string' ? JSON.parse(binding.data) : binding.data;
  }
  async function deliver(want) {
    const target = manifest.abilities.find(item => item.name === want.abilityName);
    assert.ok(target, 'card router action targets a declared UIAbility');
    assert.equal(target.name, 'EntryAbility');
    await native.deliver(want, temperature);
    native.ability.onForeground();
    await settle();
  }
  async function flush() {
    await Promise.all(pending.splice(0));
    await settle();
    Object.assign(ui.instance, data());
    ui.refresh();
  }
  return { native, ui, emitted, updateCalls, data, flush,
    async refresh() {
      assert.equal(typeof provider.onUpdateForm, 'function', 'system refresh reaches its registered provider');
      await provider.onUpdateForm(formId);
      await flush();
    },
    async click(label, launch = 'warm') {
      temperature = launch;
      await ui.click(label);
      await flush();
    },
    async chooseComputer(label) {
      const select = ui.nodes().find(node => node.type === 'Select' &&
        node.args[0]?.some(option => option.value === label));
      assert.ok(select, `card configuration offers ${label} from loaded computers`);
      const index = select.args[0].findIndex(option => option.value === label);
      assert.equal(typeof select.attrs.onSelect, 'function');
      await select.attrs.onSelect(index, label);
      await flush();
    },
  };
}

// LiveViewKit keeps opaque WantAgents. Both body and service buttons execute the
// app's registered Want; no permission result is manufactured in this adapter.
// https://developer.huawei.com/consumer/en/doc/harmonyos-references/liveview-liveviewmanager/
export async function activityFixture(t, f) {
  f.store.savedHosts.set('H2', { id: 'H2', hostKey: keys.hostPublicKey, name: 'Desktop H2',
    platform: 'darwin', version: '0.1.13', route: 'direct', addresses: [] });
  const device = await kit.currentCryptoPrimitives().importX25519KeyPair(kit.decodeBase64Url(keys.devicePrivateKey));
  const { deviceKey } = arkModule('state/DeviceKey.ets', { asset: {
    Tag: { ALIAS: 'alias', SECRET: 'secret', RETURN_TYPE: 'returnType' }, ReturnType: { ALL: 'all' },
    query: async () => [new Map([['secret', device.privateKey]])],
  } });
  const receivers = [], published = [], stopped = [], delivered = [];
  const agents = new Map();
  const services = {
    deviceKey,
    pushService: { receiveMessage: (type, ability, callback) => receivers.push({ type, ability, callback }) },
    liveViewManager: {
      isLiveViewEnabled: async () => true,
      startLiveView: async view => { published.push(view); return { id: view.id }; },
      updateLiveView: async view => { published.push(view); return { id: view.id }; },
      stopLiveView: async view => { stopped.push(view); return { id: view.id }; },
      getActiveLiveView: async id => published.findLast(view => view.id === id),
      LayoutType: { LAYOUT_TYPE_DEFAULT: 0, LAYOUT_TYPE_PROGRESS: 1 },
      ExtensionType: { EXTENSION_TYPE_COMMON_TEXT: 0 },
      CapsuleType: { CAPSULE_TYPE_TEXT: 0 },
    },
    wantAgent: {
      OperationType: { START_ABILITY: 1, START_ABILITIES: 2 },
      WantAgentFlags: { CONSTANT_FLAG: 8, UPDATE_PRESENT_FLAG: 4 },
      getWantAgent: async info => {
        const handle = Object.freeze({});
        agents.set(handle, structuredClone(info));
        return handle;
      },
    },
  };
  const native = await abilityFixture(t, f.store, services);
  await native.deliver({}, 'cold');
  const modules = nativeModules(services);
  async function fire(handle, temperature) {
    const registration = agents.get(handle);
    assert.ok(registration, 'activity action uses a production-registered WantAgent');
    for (const want of registration.wants) {
      delivered.push(structuredClone(want));
      const target = [...manifest.abilities, ...(manifest.extensionAbilities ?? [])].find(item => item.name === want.abilityName);
      assert.ok(target, 'activity action targets an ability declared in the manifest');
      if (target.name === 'EntryAbility') {
        await native.deliver(structuredClone(want), temperature);
        native.ability.onForeground();
      } else {
        assert.equal(target.exported, false, 'activity-only action receiver is private');
        const exports = modules.load(target.srcEntry.replace(/^\.\/ets\//, ''));
        const Receiver = Object.values(exports).find(value => typeof value === 'function' && value.prototype?.onCreate);
        assert.ok(Receiver, 'activity receiver implements ability lifecycle');
        const receiver = new Receiver(); receiver.context = native.ability.context;
        t.after(() => receiver.onDestroy?.());
        await receiver.onCreate(structuredClone(want), {});
      }
    }
    await settle();
  }
  return { native, published, stopped, delivered,
    async receive(fields, event = 'start') {
      const body = { v: 1, host: keys.hostId, hostName: 'Desktop H2', at: Date.now(), tag: 'activity-H2', ...fields };
      const seal = async value => kit.encodeBase64Url(await kit.sealPushBytes(kit.utf8Encode(JSON.stringify(value)),
        device.publicKey, kit.decodeBase64Url(keys.hostSeed)));
      const push = { type: 'liveactivity', event, sealed: await seal(body) };
      if (event === 'start') push.attributes = await seal({ v: 1, host: body.host, hostName: body.hostName,
        at: body.at, tag: body.tag, kind: 'activity' });
      const receiver = receivers.find(item => item.type === 'BACKGROUND');
      assert.ok(receiver, 'E11 production registers system delivery of signed activity pushes');
      await receiver.callback({ type: 'BACKGROUND', data: JSON.stringify({ data: JSON.stringify(push), header: { token: 'test-device' } }) });
      await settle();
    },
    current() {
      const view = published.at(-1);
      assert.ok(view?.liveViewData?.primary, 'verified activity state reaches the platform LiveView');
      return view.liveViewData.primary;
    },
    async body(temperature) { await fire(this.current().clickAction, temperature); },
    async button(label, temperature) {
      const layout = this.current().layoutData;
      assert.equal(layout?.isServiceButtonsDisplayed, true, 'activity service actions are visible');
      const button = layout.serviceButtons?.find(item => item.name === label);
      assert.ok(button, `activity publishes ${label} action`);
      await fire(button.clickAction, temperature);
    },
  };
}
