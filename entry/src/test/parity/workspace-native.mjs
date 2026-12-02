import assert from 'node:assert/strict';
import { nativeModules } from './arkui.mjs';

export function nativeBoundary(options = {}) {
  const saved = options.saved ?? new Map();
  const clipboard = [];
  const shares = [];
  const auth = [];
  const album = [];
  const files = new Map();
  const handles = new Map();
  const appStorage = new Map();
  let nextHandle = 1;
  const prefs = {
    getSync: (key, fallback) => saved.has(key) ? saved.get(key) : fallback,
    putSync: (key, value) => saved.set(key, value),
    deleteSync: key => saved.delete(key),
    flush: async () => {},
  };
  function open(path) {
    const fd = nextHandle++;
    handles.set(fd, path);
    return { fd, path };
  }
  function write(fd, data) {
    assert.ok(handles.has(fd), 'Production must open a file before writing it');
    const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
    files.set(handles.get(fd), Buffer.concat([files.get(handles.get(fd)) ?? Buffer.alloc(0), bytes]));
    return bytes.length;
  }
  class AssetRequest {
    static createAssetRequest(_context, photoType, extension, config) {
      return Object.assign(new AssetRequest(), { photoType, extension, config, resources: [] });
    }
    addResource(type, data) { this.resources.push({ type, data }); }
  }
  const services = {
    AppStorage: Object.assign(appStorage, { setOrCreate: (key, value) => appStorage.set(key, value) }),
    preferences: { getPreferencesSync: () => prefs, getPreferences: async () => prefs },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (mimeType, text) => ({ mimeType, text, getPrimaryText: () => text }),
      createPlainTextData: text => ({ mimeType: 'text/plain', text, getPrimaryText: () => text }),
      getSystemPasteboard: () => ({ setData: async data => { clipboard.push(data.getPrimaryText()); } }),
    },
    systemShare: {
      SharedData: class {
        constructor(record) { this.records = [record]; }
        addRecord(record) { this.records.push(record); }
        getRecords() { return this.records; }
      },
      ShareController: class {
        constructor(data) { this.data = data; }
        async show(_context, config) { shares.push({ records: this.data.getRecords(), config }); }
      },
    },
    userAuth: {
      UserAuthType: { FACE: 2, FINGERPRINT: 1, PIN: 0 }, AuthTrustLevel: { ATL1: 10000, ATL2: 20000 },
      getAvailableStatus: () => 0,
      getUserAuthInstance(params, widget) {
        const attempt = { params, widget, callback: undefined, started: false };
        auth.push(attempt);
        return {
          on(event, callback) { assert.equal(event, 'result'); attempt.callback = callback; },
          off(event) { assert.equal(event, 'result'); },
          start() { attempt.started = true; },
          cancel() { attempt.callback.onResult({ result: 12500003 }); },
        };
      },
    },
    abilityAccessCtrl: { createAtManager: () => ({ requestPermissionsFromUser: async (_context, permissions) =>
      ({ permissions, authResults: permissions.map(() => options.denied ? -1 : 0) }) }) },
    photoAccessHelper: {
      PhotoType: { IMAGE: 1, VIDEO: 2 }, ResourceType: { IMAGE_RESOURCE: 1, VIDEO_RESOURCE: 2 },
      MediaAssetChangeRequest: AssetRequest,
      getPhotoAccessHelper: () => ({
        async applyChanges(request) {
          album.push({ request, saved: false });
          if (options.denied) throw Object.assign(Error('Album permission denied'), { code: 201 });
          if (options.saveError) throw Error('Album write failed');
          if (options.savePending) await options.savePending;
          album.at(-1).saved = true;
        },
      }),
    },
    fileIo: { OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, CREATE: 64, TRUNC: 512 },
      openSync: open, open: async path => open(path), writeSync: write, write: async (fd, data) => write(fd, data),
      closeSync: fd => handles.delete(fd), close: async fd => { handles.delete(fd); },
      unlinkSync: path => files.delete(path), unlink: async path => { files.delete(path); } },
    fileUri: { getUriFromPath: path => 'file://' + path },
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => Date.now() },
    cryptoFramework: { createRandom: () => ({ generateRandomSync: size => ({ data: new Uint8Array(size).fill(7) }) }) },
    hilog: { info() {}, warn() {}, error() {} },
  };
  return { ...nativeModules(services), services, saved, clipboard, shares, auth, album, files,
    completeAuth(code) {
      const attempt = auth.at(-1);
      assert.ok(attempt?.started, 'Production must start native authentication');
      attempt.callback.onResult({ result: code });
    } };
}

export async function emit(ui, type, event, value) {
  const node = ui.nodes().find(item => item.type === type && typeof item.attrs[event] === 'function');
  assert.ok(node, `Expected rendered ${type}.${event}`);
  await node.attrs[event](value);
  ui.refresh();
}

export async function longPressPanel(ui) {
  assert.ok(ui.find('Side panel'), 'Session must expose Side panel');
  const gesture = ui.nodes().find(node => node.type === 'LongPressGesture');
  assert.ok(gesture, 'Panel must register its long-press gesture');
  assert.equal(gesture.args[0].duration, 500);
  await gesture.attrs.onAction({ repeat: false });
  ui.refresh();
}
