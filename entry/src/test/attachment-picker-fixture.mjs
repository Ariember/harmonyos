import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../main/ets/state/AttachmentPicker.ets', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
const factory = new Function('util', 'camera', 'cameraPicker', 'fileIo', 'fileUri', 'picker',
  'uniformTypeDescriptor', 'image', 'photoAccessHelper',
  stripTypeScriptTypes(source) + '\nreturn { pickAttachments, attachmentName, prepareAttachment, releaseCameraCapture };');

export const cameraContext = { tempDir: '/data/storage/el2/base/temp' };

export function setup(options = {}) {
  const state = {
    bytes: Buffer.from('a file'), offset: 0, reads: 0, closed: 0, sourceReleased: 0,
    pixels: [], packs: [], packers: 0, packersReleased: 0, pickerCalls: [],
    selection: ['file://docs/a'], cameraResult: null,
    captureNumber: 0, created: [], temporaryFiles: new Set(), unlinked: [],
    mime: 'image/jpeg', width: 100, height: 50, orientation: 'Top-left', transparent: false,
    readLimit: Infinity, packSize: () => 12, ...options,
  };
  const select = async (kind, opts) => {
    state.pickerCalls.push({ kind, opts });
    if (state.pickerError) throw state.pickerError;
    return state.selection;
  };
  const photoAccessHelper = {
    PhotoSelectOptions: class {},
    PhotoViewMIMETypes: { IMAGE_TYPE: 'image/*' },
    PhotoViewPicker: class { async select(opts) { return { photoUris: await select('photos', opts) }; } },
  };
  const picker = {
    DocumentSelectOptions: class {},
    DocumentSelectMode: { FILE: 0 },
    DocumentViewPicker: class {
      constructor(context) { state.context = context; }
      select(opts) { return select('files', opts); }
    },
  };
  const cameraPicker = {
    PickerMediaType: { PHOTO: 'photo' },
    async pick(context, mediaTypes, profile) {
      state.pickerCalls.push({ kind: 'camera', mediaTypes, profile });
      state.context = context;
      assert.ok(state.temporaryFiles.has(new URL(profile.saveUri).pathname));
      assert.ok(state.closed >= state.created.length);
      if (state.pickerError) throw state.pickerError;
      return state.cameraResult ?? { resultCode: 0, resultUri: profile.saveUri };
    },
  };
  const fileIo = {
    OpenMode: { READ_ONLY: 0, READ_WRITE: 2, CREATE: 64 }, WhenceType: { SEEK_SET: 0 },
    async open(uri, mode) {
      state.opened = uri;
      if (mode & this.OpenMode.CREATE) {
        assert.equal(mode & this.OpenMode.READ_WRITE, this.OpenMode.READ_WRITE);
        assert.ok(uri.startsWith(cameraContext.tempDir + '/kettu-camera-'));
        if (state.createError) throw state.createError;
        assert.equal(state.temporaryFiles.has(uri), false);
        state.temporaryFiles.add(uri);
        state.created.push(uri);
      }
      return { fd: 5 };
    },
    async stat() { return { size: state.size ?? state.bytes.length }; },
    async read(fd, buffer, opts = {}) {
      state.reads++;
      const count = Math.min(buffer.byteLength, opts.length ?? Infinity, state.readLimit,
        state.bytes.length - state.offset);
      new Uint8Array(buffer).set(state.bytes.subarray(state.offset, state.offset + count));
      state.offset += count;
      return count;
    },
    lseek(fd, offset) { state.offset = offset; },
    async close() {
      state.closed++;
      if (state.closeError) throw state.closeError;
    },
    async unlink(path) {
      state.unlinked.push(path);
      if (state.unlinkError) throw state.unlinkError;
      await Promise.resolve();
      if (!state.temporaryFiles.delete(path)) {
        throw Object.assign(new Error('No such file'), { code: 13900002 });
      }
    },
  };
  const extensions = {
    '.txt': 'text/plain', '.json': 'application/json', '.xml': 'application/xml',
    '.yaml': 'application/yaml', '.toml': 'application/toml', '.sql': 'application/sql',
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.heic': 'image/heic',
  };
  const uniformTypeDescriptor = {
    UniformDataType: { IMAGE: 'general.image' },
    getUniformDataTypeByFilenameExtension: (ext) => extensions[ext] ?? 'application/octet-stream',
    getTypeDescriptor: (type) => ({ mimeTypes: [type], belongsTo: () => type.startsWith('image/') }),
  };
  const image = {
    PropertyKey: { ORIENTATION: 'Orientation' },
    PixelMapFormat: { RGBA_8888: 3 }, AlphaType: { OPAQUE: 1 }, DecodingDynamicRange: { SDR: 1 },
    createImageSource() {
      return {
        async getImageInfo() {
          if (state.decodeError) throw state.decodeError;
          return { size: { width: state.width, height: state.height }, mimeType: state.mime };
        },
        async getImageProperty() {
          if (state.metadataError) throw state.metadataError;
          return state.orientation;
        },
        async createPixelMap(opts) {
          state.offset = state.bytes.length;
          const pixel = {
            size: { ...opts.desiredSize }, opts, transforms: [], released: false,
            async getImageInfo() { return { size: this.size, alphaType: 2 }; },
            getBytesNumberPerRow() { return this.size.width * 4 + 8; },
            getPixelBytesNumber() { return this.getBytesNumberPerRow() * this.size.height; },
            async readPixelsToBuffer(buffer) {
              const bytes = new Uint8Array(buffer);
              // Zero padding must never be mistaken for a transparent pixel.
              for (let row = 0; row < this.size.height; row++) {
                for (let col = 0; col < this.size.width; col++) {
                  bytes[row * this.getBytesNumberPerRow() + col * 4 + 3] = 255;
                }
              }
              if (state.transparent) bytes[3] = 128;
            },
            async flip(horizontal, vertical) { this.transforms.push(['flip', horizontal, vertical]); },
            async rotate(angle) {
              this.transforms.push(['rotate', angle]);
              if (angle !== 180) this.size = { width: this.size.height, height: this.size.width };
              if (state.rotateError) throw state.rotateError;
            },
            async release() { this.released = true; },
          };
          state.pixels.push(pixel);
          return pixel;
        },
        async release() { state.sourceReleased++; },
      };
    },
    createImagePacker() {
      state.packers++;
      return {
        async packToData(pixel, opts) {
          state.packs.push({ size: { ...pixel.size }, transforms: pixel.transforms, ...opts });
          if (state.packError) throw state.packError;
          return new ArrayBuffer(state.packSize(pixel, opts));
        },
        async release() { state.packersReleased++; },
      };
    },
  };
  const util = {
    generateRandomUUID: () => 'capture-' + (++state.captureNumber),
    TextDecoder: { create: (encoding, opts) => ({ decodeToString: (bytes) => new TextDecoder(encoding, opts).decode(bytes) }) },
    Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } },
  };
  const fileUri = {
    getUriFromPath: (path) => 'file://sh.kettu.harmonyos' + path,
    FileUri: class { constructor(uri) { this.name = decodeURIComponent(new URL(uri).pathname.split('/').at(-1)); } },
  };
  state.api = factory(util, { CameraPosition: { CAMERA_POSITION_BACK: 0 } }, cameraPicker,
    fileIo, fileUri, picker, uniformTypeDescriptor, image, photoAccessHelper);
  state.prepare = (uri = 'file://docs/test.jpg', kind = 'files') => state.api.prepareAttachment(uri, kind);
  state.assertReleased = () => {
    assert.equal(state.closed, 1);
    assert.equal(state.sourceReleased, 1);
    assert.ok(state.pixels.every((pixel) => pixel.released));
    assert.equal(state.packersReleased, state.packers);
  };
  return state;
}
