import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, human, agent, click, settle } from './parity/entries-fixture.mjs';
import { paint, tool } from './parity/transcript-fixture.mjs';
import { transcriptPosition } from './parity/transcript-position.mjs';

test('transcript position calibration distinguishes unique messages and rejects a wrong scroll target', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entries = Array.from({ length: 9 }, (_, index) => human(`entry-${index}`, `Message ${index}`));
  const f = fixture(t, { entries });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id, searchEntryId: 'entry-4' });
  const position = transcriptPosition(t, ui, { density: 3, viewportHeight: 180 });
  await position.advance();
  await position.advance();
  position.assertAt('entry-4', 16);
  assert.notEqual(position.entry('entry-3').top, position.entry('entry-4').top);
  assert.throws(() => position.assertAt('entry-3', 16), assert.AssertionError);
  assert.equal(position.entry('missing-entry'), undefined);
  assert.equal(position.measurements.filter(item => item.size.height === 0).length, 0);
  assert.equal(ui.instance.getUIContext().getComponentUtils().getRectangleById('missing-native-id').size.height, 0);
  const before = position.entry('entry-4').viewportTop;
  position.setOffset(position.offset + 30);
  assert.equal(position.entry('entry-4').viewportTop, before - 30);
  assert.throws(() => position.assertAt('entry-4', 16), assert.AssertionError);
});

test('transcript position calibration measures work children only after real expansion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('question', 'Start'),
    tool({ id: 'step-one', title: 'Read first', content: [{ type: 'markdown', markdown: 'First result' }] }),
    tool({ id: 'step-two', title: 'Read second', content: [{ type: 'markdown', markdown: 'Second result' }] }),
    agent('tail', 'Done')] });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui);
  assert.equal(position.entry('step-two'), undefined, 'collapsed child has no native rectangle');
  const work = ui.nodes().find(node => node.type === 'WorkLine');
  const heading = work.children.flatMap(node => node.children).find(node => node.attrs.onClick);
  assert.ok(heading, 'production work heading exposes expansion');
  await ui.click(heading);
  position.layout();
  assert.ok(position.entry('step-one'));
  assert.ok(position.entry('step-two'));
  assert.ok(position.entry('step-one').top < position.entry('step-two').top);
  await click(ui, 'Read second');
  assert.ok(ui.find('Second result'), 'expanded child renders its real detail');
});

test('transcript position calibration reports prepend growth and preserves the production reading anchor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: Array.from({ length: 8 }, (_, index) => human(`tail-${index}`, `Tail ${index}`)),
    thread: { older: 50 } });
  f.replies.set('sessions.page', () => ({ entries: [human('older-one', 'Older one'), human('older-two', 'Older two')], older: 10 }));
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui);
  await position.advance(16);
  position.setOffset(position.entry('tail-2').top - 40);
  const before = position.entry('tail-2').viewportTop;
  const height = position.contentHeight;
  await click(ui, 'Load older messages');
  await settle();
  position.layout();
  assert.ok(position.contentHeight > height);
  await position.advance(16);
  position.assertAt('tail-2', before);
  assert.deepEqual(f.rpc('sessions.page').map(call => call.params), [{ sessionId: 'S', before: 50 }]);
});

test('transcript position calibration rejects plain text as a highlighted match', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('plain', 'Unique word'), agent('code', '`Unique`')] });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui);
  assert.throws(() => position.assertHighlighted('plain', 'Unique'), assert.AssertionError);
  assert.throws(() => position.assertHighlighted('absent', 'Unique'), assert.AssertionError);
  assert.throws(() => position.assertHighlighted('code', 'Unique'), assert.AssertionError);
});

test('transcript position calibration accepts top alignment and clamped final entries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: Array.from({ length: 12 }, (_, index) => human(`row-${index}`, `Row ${index}`)) });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui, { viewportHeight: 180 });
  position.setOffset(position.entry('row-4').top);
  position.assertAt('row-4');
  assert.equal(position.entry('row-4').viewportTop, 0);
  assert.throws(() => position.assertAt('row-5'), assert.AssertionError);
  position.setOffset(position.entry('row-11').top);
  assert.ok(position.entry('row-11').viewportTop > 32, 'native scroll range clamps the last message');
  position.assertAt('row-11');
});

test('transcript position calibration measures actual long-bubble clipping and user expansion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('long', 'Opening line\n'.repeat(30) + 'Unique final marker'),
    ...Array.from({ length: 8 }, (_, index) => human(`after-${index}`, `After ${index}`))] });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui);
  position.layout();
  assert.throws(() => position.assertExpanded('long'), assert.AssertionError);
  const height = position.entry('long').height;
  await click(ui, 'Show more');
  position.layout();
  position.assertExpanded('long');
  assert.ok(position.entry('long').height > height);
  assert.equal(position.entry('long').viewportTop, 16, 'expansion keeps the visible top of the bubble');
});

test('transcript position calibration observes native highlight attributes on only the requested entry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { entries: [human('plain', 'alpha'), human('marked', 'alpha')] });
  const ui = paint(t, 'SessionDetailPage', { store: f.store, sessionId: f.id });
  const position = transcriptPosition(t, ui);
  const target = position.entry('marked').node;
  const span = ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'alpha' && (() => {
    for (let parent = node; parent; parent = parent.parent) if (parent === target) return true;
    return false;
  })());
  assert.ok(span);
  // Calibrate the assertion using a controlled native styling observation.
  span.attrs.textBackgroundStyle = { color: '#FFE393' };
  position.assertHighlighted('marked', 'alpha');
  assert.throws(() => position.assertHighlighted('plain', 'alpha'), assert.AssertionError);
  assert.throws(() => position.assertHighlighted('marked', 'absent'), assert.AssertionError);
  span.attrs.textBackgroundStyle = { color: 'Transparent' };
  assert.throws(() => position.assertHighlighted('marked', 'alpha'), assert.AssertionError);
});
