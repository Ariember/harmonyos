import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraContext, setup } from './attachment-picker-fixture.mjs';

test('pickers respect room, request images or files, and preserve authorized URIs', async () => {
  const f = setup({ selection: Array.from({ length: 25 }, (_, i) => 'file://docs/' + i) });
  for (const room of [0, -1, NaN, Infinity, 0.9]) {
    assert.deepEqual(await f.api.pickAttachments('photos', room, {}), []);
  }
  assert.equal(f.pickerCalls.length, 0);
  assert.equal((await f.api.pickAttachments('photos', 100, {})).length, 20);
  assert.equal(f.pickerCalls[0].opts.maxSelectNumber, 20);
  assert.equal(f.pickerCalls[0].opts.MIMEType, 'image/*');
  const context = cameraContext;
  assert.equal((await f.api.pickAttachments('files', 2.9, context)).length, 2);
  assert.equal(f.context, context);
  assert.equal(f.pickerCalls[1].opts.selectMode, 0);
  const captures = await f.api.pickAttachments('camera', 1, context);
  assert.deepEqual(captures, [f.pickerCalls[2].profile.saveUri]);
  assert.equal(new URL(captures[0]).pathname, f.created[0]);
  assert.deepEqual(f.pickerCalls[2].mediaTypes, ['photo']);
});

test('picker cancellation is empty and actual failures propagate', async () => {
  const f = setup({ selection: [] });
  for (const kind of ['photos', 'files']) assert.deepEqual(await f.api.pickAttachments(kind, 2, {}), []);
  for (const result of [{ resultCode: -1 }, { resultCode: 0, resultUri: '' }]) {
    f.cameraResult = result;
    assert.deepEqual(await f.api.pickAttachments('camera', 1, cameraContext), []);
    assert.equal(f.temporaryFiles.size, 0);
  }
  f.cameraResult = { resultCode: 7400101 };
  await assert.rejects(f.api.pickAttachments('camera', 1, cameraContext), /7400101/);
  assert.equal(f.temporaryFiles.size, 0);
  f.pickerError = new Error('permission denied');
  for (const kind of ['photos', 'files', 'camera']) {
    await assert.rejects(f.api.pickAttachments(kind, 1, cameraContext), /permission denied/);
  }
  assert.equal(f.temporaryFiles.size, 0);
  assert.deepEqual(f.unlinked, f.created);
});

test('successful camera captures live in private temporary files until explicitly released', async () => {
  const f = setup();
  const [uri] = await f.api.pickAttachments('camera', 1, cameraContext);
  assert.ok(f.temporaryFiles.has(f.created[0]));
  assert.deepEqual(f.unlinked, []);
  await f.api.prepareAttachment(uri, 'camera');
  assert.deepEqual(f.unlinked, []);
  await f.api.releaseCameraCapture(uri);
  assert.equal(f.temporaryFiles.size, 0);
  assert.deepEqual(f.unlinked, f.created);
  await f.api.releaseCameraCapture(uri);
  assert.equal(f.unlinked.length, 1);
});

test('dropped or unreadable successful captures can be released without preparing them', async () => {
  for (const prepare of [false, true]) {
    const f = setup({ decodeError: new Error('bad image') });
    const [uri] = await f.api.pickAttachments('camera', 1, cameraContext);
    if (prepare) await assert.rejects(f.api.prepareAttachment(uri, 'camera'), /bad image/);
    await f.api.releaseCameraCapture(uri);
    assert.equal(f.temporaryFiles.size, 0);
  }
});

test('unexpected camera result URIs clean only the newly generated capture', async () => {
  const f = setup();
  const [first] = await f.api.pickAttachments('camera', 1, cameraContext);
  for (const resultUri of ['file://media/camera.jpg', 'file://docs/report.txt', first]) {
    f.cameraResult = { resultCode: 0, resultUri };
    await assert.rejects(f.api.pickAttachments('camera', 1, cameraContext), /unexpected file/);
    assert.deepEqual([...f.temporaryFiles], [f.created[0]]);
    assert.equal(f.unlinked.at(-1), f.created.at(-1));
  }
  await f.api.releaseCameraCapture(first);
  assert.equal(f.temporaryFiles.size, 0);
});

test('release ignores photo, document, and unowned sandbox URIs', async () => {
  const f = setup();
  const [owned] = await f.api.pickAttachments('camera', 1, cameraContext);
  for (const uri of [
    'file://media/camera.jpg', 'file://docs/report.txt', f.created[0],
    'file://sh.kettu.harmonyos' + cameraContext.tempDir + '/kettu-camera-unowned.jpg',
    owned + '?alias=1',
  ]) await f.api.releaseCameraCapture(uri);
  assert.deepEqual(f.unlinked, []);
  assert.equal(f.temporaryFiles.size, 1);
});

test('temporary file creation and close failures do not launch the camera', async () => {
  const create = setup({ createError: new Error('disk full') });
  await assert.rejects(create.api.pickAttachments('camera', 1, cameraContext), /disk full/);
  assert.deepEqual(create.pickerCalls, []);
  assert.deepEqual(create.unlinked, []);
  const close = setup({ closeError: new Error('close failed') });
  await assert.rejects(close.api.pickAttachments('camera', 1, cameraContext), /close failed/);
  assert.deepEqual(close.pickerCalls, []);
  assert.deepEqual(close.unlinked, close.created);
  assert.equal(close.temporaryFiles.size, 0);
});

test('release is safe for missing files, concurrent callers, and retry after an unlink failure', async () => {
  const f = setup();
  const [missing] = await f.api.pickAttachments('camera', 1, cameraContext);
  f.temporaryFiles.delete(f.created[0]);
  await f.api.releaseCameraCapture(missing);
  const [concurrent] = await f.api.pickAttachments('camera', 1, cameraContext);
  await Promise.all([f.api.releaseCameraCapture(concurrent), f.api.releaseCameraCapture(concurrent)]);
  const [retry] = await f.api.pickAttachments('camera', 1, cameraContext);
  f.unlinkError = Object.assign(new Error('I/O error'), { code: 13900005 });
  await assert.rejects(f.api.releaseCameraCapture(retry), /I\/O error/);
  assert.deepEqual([...f.temporaryFiles], [f.created[2]]);
  f.unlinkError = null;
  await f.api.releaseCameraCapture(retry);
  assert.equal(f.temporaryFiles.size, 0);
});

test('platform filename extraction handles encoded Unicode, spaces, and query strings', () => {
  assert.equal(setup().api.attachmentName('file://docs/%E6%8A%A5%E5%91%8A%20%231.txt?x=1'), '报告 #1.txt');
});

test('file MIME follows strict UTF-8 contents and never labels binary bytes as text', async () => {
  const cases = [
    ['note.json', Buffer.from('{"name":"名字"}'), 'application/json'],
    ['notes.unknown', Buffer.from('plain text'), 'text/plain'],
    ['text.pdf', Buffer.from('UTF-8 text'), 'text/plain'],
    ['empty', Buffer.alloc(0), 'text/plain'],
    ['binary.json', Buffer.from([0xff]), 'application/octet-stream'],
    ['nul.txt', Buffer.from([65, 0, 66]), 'application/octet-stream'],
    ['overlong.txt', Buffer.from([0xc0, 0xaf]), 'application/octet-stream'],
    ['surrogate.txt', Buffer.from([0xed, 0xa0, 0x80]), 'application/octet-stream'],
    ['binary.pdf', Buffer.from([0, 255]), 'application/pdf'],
  ];
  for (const [name, bytes, mimeType] of cases) {
    const f = setup({ bytes, readLimit: 2 });
    const prepared = await f.prepare('file://docs/' + name);
    assert.deepEqual(prepared, { bytes: new Uint8Array(bytes), mimeType, thumb: null });
    assert.equal(f.closed, 1);
  }
});

test('file upload boundary, short reads, and files changing during reading', async () => {
  const f = setup({ size: 20 * 1024 * 1024 + 1 });
  await assert.rejects(f.prepare('file://docs/large.bin'), /too large/);
  assert.equal(f.reads, 0);
  assert.equal(f.closed, 1);
  const exact = setup({ bytes: Buffer.alloc(20 * 1024 * 1024) });
  assert.equal((await exact.prepare('file://docs/exact.bin')).bytes.length, 20 * 1024 * 1024);
  for (const size of [2, 100]) {
    const changed = setup({ size });
    await assert.rejects(changed.prepare('file://docs/changed.bin'), /changed/);
    assert.equal(changed.closed, 1);
  }
});

test('all model formats retain original bytes at the image limits and get a thumbnail', async () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
    const f = setup({ mime, width: 2000, height: 1000, bytes: Buffer.alloc(3932160) });
    const result = await f.prepare('file://docs/picture', 'photos');
    assert.deepEqual(result.bytes, new Uint8Array(f.bytes));
    assert.equal(result.mimeType, mime);
    assert.match(result.thumb, /^data:image\/jpeg;base64,/);
    assert.deepEqual(f.packs[0].size, { width: 224, height: 112 });
    f.assertReleased();
  }
});

test('large or unsupported images reencode, preserve alpha, and shrink repeatedly', async () => {
  for (const transparent of [true, false]) {
    const f = setup({ width: 4000, height: 2000, transparent,
      packSize: (pixel) => pixel.size.width > 1600 ? 3932161 : 15 });
    const result = await f.prepare();
    assert.equal(result.mimeType, transparent ? 'image/png' : 'image/jpeg');
    assert.match(result.thumb, transparent ? /^data:image\/png;/ : /^data:image\/jpeg;/);
    assert.deepEqual(f.packs.map((pack) => pack.size.width), [224, 2000, 1600]);
    assert.equal(f.packs[1].quality, 90);
    f.assertReleased();
  }
  const heic = setup({ mime: 'image/heic' });
  assert.equal((await heic.prepare('file://docs/a.heic')).mimeType, 'image/jpeg');
  heic.assertReleased();
  const oversized = setup({ size: 30 * 1024 * 1024, width: 4000 });
  assert.equal((await oversized.prepare()).mimeType, 'image/jpeg');
  assert.equal(oversized.reads, 0);
  oversized.assertReleased();
});

test('a PNG without EXIF still uploads with its thumbnail and original bytes', async () => {
  const f = setup({ mime: 'image/png', metadataError: new Error('async context unwrap failed') });
  const result = await f.prepare('file://docs/test.png');
  assert.equal(result.mimeType, 'image/png');
  assert.deepEqual([...result.bytes], [...f.bytes]);
  assert.ok(result.thumb.startsWith('data:image/'));
});

test('all eight EXIF orientations transform thumbnails and reencoded images', async () => {
  const names = ['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left', 'Left-top', 'Right-top', 'Right-bottom', 'Left-bottom'];
  const transforms = [[], [['flip', true, false]], [['rotate', 180]], [['flip', false, true]],
    [['flip', true, false], ['rotate', 270]], [['rotate', 90]],
    [['flip', true, false], ['rotate', 90]], [['rotate', 270]]];
  for (let i = 0; i < names.length; i++) {
    for (const orientation of [names[i], String(i + 1)]) {
      const f = setup({ orientation, mime: 'image/heic', width: 300, height: 100 });
      await f.prepare('file://docs/a.heic');
      for (const pack of f.packs) assert.deepEqual(pack.transforms, transforms[i]);
      assert.deepEqual(f.packs[1].size, i >= 4 ? { width: 100, height: 300 } : { width: 300, height: 100 });
      f.assertReleased();
    }
  }
});

test('oversized transparent thumbnail falls back to JPEG within the data URL limit', async () => {
  const f = setup({ transparent: true, packSize: (_, opts) => opts.format === 'image/png' ? 200000 : 100 });
  assert.match((await f.prepare()).thumb, /^data:image\/jpeg;base64,/);
  f.assertReleased();
});

test('decode, transform, encode, and size failures release acquired resources', async () => {
  const broken = setup({ decodeError: new Error('bad image') });
  await assert.rejects(broken.prepare(), /bad image/);
  broken.assertReleased();
  const rotated = setup({ orientation: 'Right-top', rotateError: new Error('rotation failed') });
  await assert.rejects(rotated.prepare(), /rotation failed/);
  rotated.assertReleased();
  const pack = setup({ packError: new Error('encode failed') });
  await assert.rejects(pack.prepare(), /encode failed/);
  pack.assertReleased();
  const huge = setup({ width: 4000, packSize: (_, opts) => opts.quality === 90 ? 3932161 : 12 });
  await assert.rejects(huge.prepare(), /too large/);
  huge.assertReleased();
  const thumb = setup({ packSize: () => 200000 });
  await assert.rejects(thumb.prepare(), /thumbnail is too large/);
  thumb.assertReleased();
});
