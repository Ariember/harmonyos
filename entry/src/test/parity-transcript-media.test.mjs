import test from 'node:test';
import assert from 'node:assert/strict';
import { agent, user, tool, ref, markdown, transcript, screen, visible, contentOrder } from './parity/transcript-fixture.mjs';
import { images, png, image, audio, video, mediaResponse } from './parity/transcript-media.mjs';

for (const mimeType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'text/plain']) {
  test(`V01 inline MIME ${mimeType} gates the image source`, () => {
    const data = images[mimeType] ?? png;
    const f = transcript([agent({ attachments: [{ kind: 'image', mimeType, data }] })]);
    const supported = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType);
    assert.deepEqual(f.thread.entries[0].images, supported ? [`data:${mimeType};base64,${data}`] : []);
  });
}
for (const [name, data, accepted] of [
  ['valid', png, true], ['empty', '', false], ['illegal alphabet', 'a?b=', false],
  ['internal padding', 'ab=c', false], ['excess padding', 'ab===', false],
  ['truncated quantum', 'a', false], ['length 11999996', 'A'.repeat(11999996), true],
  ['length 12000000', 'A'.repeat(12000000), true], ['length 12000004', 'A'.repeat(12000004), false],
]) {
  test(`V01 base64 ${name}`, () => {
    const f = transcript([agent({ attachments: [{ kind: 'image', mimeType: 'image/png', data }] })]);
    assert.equal(f.thread.entries[0].images.length, accepted ? 1 : 0);
    if (accepted) assert.equal(f.thread.entries[0].images[0].slice('data:image/png;base64,'.length), data);
  });
}
test('V01 decode failure reaches an identifiable image error', async t => {
  const f = transcript([agent({ attachments: [{ kind: 'image', mimeType: 'image/png', data: 'bm90IGEgcG5n' }] })]);
  const ui = await screen(t, f);
  const image = ui.nodes().find(node => node.type === 'Image');
  assert.ok(image);
  assert.equal(typeof image.attrs.onError, 'function', 'native decoder errors need a rendered error state');
  image.attrs.onError({ message: 'Unsupported image data' });
  for (const view of ui.views) view.refresh();
  assert.ok(ui.texts().some(text => /picture|image/i.test(text) && /error|failed|cannot|can't|unable/i.test(text)));
});
test('V01 inline image opens a full-size view with zoom, fit and share controls', async t => {
  const f = transcript([agent({ attachments: [{ kind: 'image', mimeType: 'image/png', data: png }] })]);
  const ui = await screen(t, f);
  const image = ui.nodes().find(node => node.type === 'Image');
  await ui.views[0].click(image);
  assert.ok(ui.find('Zoom in'));
  assert.ok(ui.find('Fit'));
  assert.ok(ui.find('Share'));
});

test('V02 blob image starts loading, fetches its hash and becomes visible', async t => {
  const f = transcript([agent({ attachments: [{ kind: 'image', mimeType: 'image/png', blob: 'image-hash' }] })]);
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const ui = await screen(t, f, { respond: request => {
    assert.equal(request.method, 'sessions.blob');
    assert.deepEqual(request.params, { sessionId: 'session', hash: 'image-hash' });
    return response;
  } });
  assert.ok(ui.nodes().some(node => node.type === 'LoadingProgress' || node.attrs.accessibilityText === 'Loading image'));
  assert.equal(ui.calls.length, 1);
  release({ mimeType: 'image/png', bytes: new Uint8Array(Buffer.from(png, 'base64')) });
  await ui.settle();
  assert.ok(ui.nodes().some(node => node.type === 'Image'));
});

for (const thumb of [true, false]) for (const blob of [true, false]) {
  test(`V03 attachment thumb=${thumb} blob=${blob} updates name and opens retained originals`, async t => {
    const attachment = { id: 'attachment', type: 'image', name: 'old.png', mimeType: 'image/png',
      ...(thumb ? { thumb: `data:image/png;base64,${png}` } : {}), ...(blob ? { blob: 'original-hash' } : {}) };
    const f = transcript([user({ content: [ref({ kind: 'attachment', attachment })] })]);
    const before = f.rows[0];
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'sessions.blob');
      assert.equal(request.params.hash, 'original-hash');
      return { mimeType: 'image/png', bytes: new Uint8Array(Buffer.from(png, 'base64')) };
    } });
    visible(ui, 'old.png');
    assert.equal(ui.nodes().filter(node => node.type === 'Image').length, thumb ? 1 : 0);
    f.patch([{ op: 'entry.update', id: 'user', changes: { content: [ref({ kind: 'attachment', attachment: { ...attachment, name: 'renamed.png' } })] } }]);
    assert.notEqual(f.rows[0].revision, before.revision);
    await ui.settle();
    visible(ui, 'renamed.png');
    assert.equal(ui.texts().includes('old.png'), false);
    if (blob) {
      const image = ui.nodes().find(node => node.type === 'Image');
      await ui.views[0].click(image ?? 'renamed.png');
      assert.equal(ui.calls.length, 1);
      assert.equal(ui.calls[0].params.sessionId, 'session');
    }
  });
}

for (const source of ['inline', 'host file']) for (const action of ['play/pause', 'seek', 'speed', 'switch clip']) {
  test(`V04 audio ${source} ${action} acts on the selected clip`, async t => {
    const attachments = [audio, { ...audio, name: 'second.wav' }];
    const f = transcript([agent(source === 'inline' ? { attachments } : { markdown: '[voice](voice.wav)\n\n[second](second.wav)' })]);
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'media.read');
      return mediaResponse(request, { ...audio, name: request.params.path.split('/').at(-1) });
    } });
    visible(ui, 'voice.wav');
    if (action === 'play/pause') {
      await ui.click('Play voice.wav');
      assert.ok(ui.find('Pause'));
      await ui.click('Pause');
      assert.ok(ui.find('Play voice.wav'));
    } else if (action === 'seek') {
      const slider = ui.nodes().find(node => node.type === 'Slider');
      assert.ok(slider, 'audio must expose a position control');
      assert.equal(typeof slider.attrs.onChange, 'function');
      slider.attrs.onChange(2, 'End');
      for (const view of ui.views) view.refresh();
      visible(ui, '0:02');
    } else if (action === 'speed') {
      await ui.click('1×');
      assert.ok(ui.texts().some(text => /1\.25|1\.5|2×/.test(text)));
    } else {
      await ui.click('Play voice.wav');
      const second = ui.nodes().find(node => node.attrs.accessibilityText?.includes('second') && node.attrs.onClick);
      assert.ok(second, 'second clip must have a distinct playback control');
      await ui.views[0].click(second);
      assert.equal(ui.texts().filter(text => text === 'Pause').length, 1);
    }
  });
}
for (const [problem, label] of [['unsupported', "format can't be played"], ['tooLarge', 'too large to play']]) {
  test(`V04 audio ${problem} has a distinct readable failure`, async t => {
    const f = transcript([agent({ markdown: '[voice](voice.wav)' })]);
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'media.read');
      if (problem === 'unsupported') return mediaResponse(request,
        { ...audio, data: Buffer.from('This is not encoded audio').toString('base64') });
      const response = mediaResponse(request, audio);
      response.media.size = 32 * 1024 * 1024 + 1;
      return response;
    } });
    await ui.settle();
    visible(ui, label);
  });
}

for (const [state, label] of [['valid', 'clip.mp4'], ['not_found', "isn't there"], ['not_media', "isn't a video"], ['load_failed', 'Video load failed']]) {
  test(`V05 video ${state} renders poster/player or the specific failure`, async t => {
    const f = transcript([agent({ markdown: '[clip](clip.mp4)' })]);
    const ui = await screen(t, f, { respond: request => {
      assert.ok(request.method.startsWith('media.'));
      if (state === 'load_failed') throw Error('Video load failed');
      return state === 'valid' ? mediaResponse(request, video) : { kind: state };
    } });
    await ui.settle();
    visible(ui, label);
    if (state === 'valid') {
      assert.ok(ui.find('Play'));
      await ui.click('Play');
      assert.ok(ui.nodes().some(node => node.type === 'Video'));
    }
  });
}

test('V06 link ref keeps its name, destination and position between text blocks', async t => {
  const f = transcript([user({ content: [{ type: 'text', text: 'Before' },
    ref({ kind: 'link', uri: 'https://example.com/reference', name: 'Reference page' }), { type: 'text', text: 'After' }] })]);
  const ui = await screen(t, f);
  contentOrder(ui, ['Before', 'Reference page', 'After']);
  await ui.click('Reference page');
  visible(ui, 'https://example.com/reference');
});

test('V07 terminal, page and device refs retain their resource names and body order', async t => {
  const f = transcript([user({ content: [{ type: 'text', text: 'Before' },
    ref({ kind: 'terminal', terminalId: 'terminal', name: 'Build terminal' }),
    ref({ kind: 'page', tabId: 'tab', name: 'Documentation tab' }),
    ref({ kind: 'device', deviceId: 'device', name: 'Harmony tablet' }), { type: 'text', text: 'After' }] })]);
  contentOrder(await screen(t, f), ['Before', 'Build terminal', 'Documentation tab', 'Harmony tablet', 'After']);
});

test('V08 plugin mention retains pluginId/source/item/word/name through the message path', async t => {
  const mention = { kind: 'plugin', pluginId: 'issues', source: 'tickets', item: '42', word: 'issue42', name: 'Crash report' };
  const f = transcript([user({ content: [{ type: 'text', text: 'Before' }, ref(mention), { type: 'text', text: 'After' }] })]);
  const ui = await screen(t, f);
  contentOrder(ui, ['Before', 'Crash report', 'After']);
  const node = ui.nodes().find(node => node.args.some(arg => arg?.pluginId === 'issues' || arg?.ref?.pluginId === 'issues'));
  assert.ok(node, 'the rendered mention must retain its plugin identity for navigation');
  const value = node.args.find(arg => arg?.pluginId === 'issues' || arg?.ref?.pluginId === 'issues');
  assert.deepEqual(value.ref ?? value, mention);
});

for (const [name, source, projectPath, expectedPath] of [
  ['relative', '![chart](media/chart.png)', '/project', 'media/chart.png'],
  ['absolute', '![chart](/project/media/chart.png)', '/project', '/project/media/chart.png'],
  ['Windows', '![chart](C:/project/media/chart.png)', 'C:\\project', 'C:/project/media/chart.png'],
  ['repeated', '![chart](media/chart.png)\n\n![again](media/chart.png)', '/project', 'media/chart.png'],
  ['table', '| Chart |\n| --- |\n| ![chart](media/chart.png) |', '/project', 'media/chart.png'],
]) {
  test(`V09 ${name} local media is fetched once at the first reference`, async t => {
    const f = transcript([agent({ markdown: 'Before\n\n' + source + '\n\nAfter' })], { projectPath });
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'media.read');
      const normalizedProject = projectPath.replaceAll('\\', '/');
      const paths = [expectedPath, 'media/chart.png', normalizedProject + '/media/chart.png'];
      assert.ok(paths.includes(request.params.path.replaceAll('\\', '/')), 'media request must address the referenced project file');
      assert.equal(request.params.projectPath, projectPath);
      return mediaResponse(request, { ...image, name: 'chart.png' });
    } });
    await ui.settle();
    assert.equal(ui.calls.length, 1, 'local media must read once, including repeated references');
    contentOrder(ui, ['Before', 'image', 'After']);
  });
}

for (const [id, explicit, expectsError] of [['V10', true, true], ['V11', false, false]]) {
  test(`${id} ${explicit ? 'explicit image' : 'plain mention'} failure preserves the original text and error policy`, async t => {
    const source = explicit ? '![图](missing.png)' : 'Look at missing.png for details';
    const f = transcript([agent({ markdown: source })]);
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'media.read');
      return { kind: 'not_found' };
    } });
    await ui.settle();
    assert.ok(ui.calls.length >= 1, 'media policy must be exercised after an actual failed read');
    assert.equal(ui.texts().some(text => /isn't there|not found|can't.*show/i.test(text)), expectsError);
    if (!explicit) visible(ui, source);
  });
}

for (const [path, hidden] of [['missing.png', true], ['/missing.png', true], ['assets/missing.png', false], ['/project/assets/missing.png', false]]) {
  test(`V12 tool media ${path} failure hidden=${hidden}`, async t => {
    const f = transcript([tool({ content: [markdown(path)] })]);
    const ui = await screen(t, f, { expanded: true, respond: () => ({ kind: 'not_found' }) });
    await ui.settle();
    assert.ok(ui.calls.length >= 1);
    assert.equal(ui.texts().some(text => /isn't there|not found|can't.*show/i.test(text)), !hidden);
    visible(ui, path);
  });
}

test('V13 future ref keeps its label and original position', async t => {
  const f = transcript([user({ content: [{ type: 'text', text: 'Before' },
    ref({ kind: 'future_media', label: 'Spatial recording' }), { type: 'text', text: 'After' }] })]);
  contentOrder(await screen(t, f), ['Before', 'Spatial recording', 'After']);
});
