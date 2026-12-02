import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { render } from './parity/arkui.mjs';
import { abilityFixture } from './parity/entries-ability.mjs';
import { fixture, settle } from './parity/entries-fixture.mjs';

const text = content => ({ utd: 'general.plain-text', content });
const file = (title, utd = 'general.file') => ({ utd, title, uri: 'file://fixture.provider/shared/' + title });

test('E12 another app can resolve a system send action to an exported Kettu receiver', () => {
  const { module } = JSON.parse(readFileSync(new URL('../main/module.json5', import.meta.url), 'utf8'));
  const receivers = [...module.abilities, ...(module.extensionAbilities ?? [])].filter(ability => ability.exported);
  assert.ok(receivers.some(ability => ability.skills?.some(skill =>
    skill.actions?.includes('ohos.want.action.sendData'))), 'No exported receiver declares the system send action');
});

async function sharing(t) {
  const f = fixture(t);
  f.store.closeSession();
  f.addHost('H2');
  f.addHost('offline', { connection: 'offline', signal: 'offline' });
  const session = f.store.sessions[0];
  f.store.sessions = Array.from({ length: 11 }, (_, i) => ({
    ...session, id: i === 0 ? 'H/S' : 'H/older-' + i, title: 'Recent ' + i, updatedAt: 100 - i,
  })).concat([
    { ...session, id: 'H2/S', hostId: 'H2', title: 'Other computer', updatedAt: 200 },
    { ...session, id: 'offline/S', hostId: 'offline', title: 'Offline session', updatedAt: 300 },
  ]);
  f.store.hostProjectsByHost.H = [{ path: '/mobile', name: 'mobile' }];
  f.store.hostAgentsByHost.H = [{ id: 'codex', name: 'Codex', ready: true }];
  f.store.connections.set('H', { carriesBytes: true, networkChanged() {}, setForeground() {} });
  const recordsByWant = new WeakMap();
  const sizes = new Map();
  const systemShare = { async getSharedData(want) {
    assert.ok(recordsByWant.has(want), 'Read the records delivered with this Want');
    return { getRecords: () => recordsByWant.get(want) };
  } };
  const native = await abilityFixture(t, f.store, { systemShare,
    fileIo: { stat: async uri => ({ size: sizes.get(uri) ?? 256, isFile: () => true }) } });
  const ui = render('Index', {}, { view: native.root.instance });
  async function receive(records, temperature = 'warm') {
    const want = { action: records.length === 1 ? 'ohos.want.action.sendData' : 'ohos.want.action.sendMultipleData',
      type: records[0].utd };
    recordsByWant.set(want, records);
    await native.deliver(want, temperature);
    ui.refresh();
    assert.ok(ui.find('Add to draft'), 'A received system share must offer a destination and Add to draft');
  }
  async function save(destination, note) {
    await ui.click(destination);
    if (note) {
      const input = ui.find('Add a note…');
      assert.ok(input?.attrs.onChange, 'The share form must accept a note');
      input.attrs.onChange(note);
      ui.refresh();
    }
    await ui.click('Add to draft');
    await settle();
    ui.refresh();
  }
  function noSend() {
    assert.deepEqual(f.calls.filter(call =>
      ['sessions.prompt', 'sessions.queue', 'sessions.create', 'sessions.sendNow'].includes(call.method)), []);
  }
  return { ...f, native, ui, sizes, receive, save, noSend };
}

for (const temperature of ['cold', 'warm']) {
  for (const [kind, record] of [
    ['text', text('Review the release')], ['link', { utd: 'general.hyperlink', content: 'https://example.org/release' }],
    ['photo', file('illustration.jpg', 'general.jpeg')], ['file', file('notes.txt')],
  ]) {
    test(`E12 ${temperature} share ${kind} into the selected computer's existing draft`, async t => {
      const f = await sharing(t);
      f.store.setDraft('H/S', 'My draft');
      f.store.setDraft('H2/S', 'Other draft');
      await f.receive([record], temperature);
      assert.ok(f.ui.find('Other computer'));
      for (let i = 0; i < 9; i++) assert.ok(f.ui.find('Recent ' + i), 'Recent ' + i);
      assert.ok(!f.ui.find('Recent 9') && !f.ui.find('Offline session'));
      await f.save('Recent 0');
      assert.equal(f.store.loadDraft('H/S').text, record.content ? 'My draft\n\n' + record.content : 'My draft');
      assert.equal(f.store.loadDraft('H2/S').text, 'Other draft');
      if (record.uri) assert.ok(f.store.activeTiles.some(tile => tile.name === record.title));
      f.noSend();
    });
  }

  test(`E14 ${temperature} share to new session prefills host, project, agent, note and attachment`, async t => {
    const f = await sharing(t);
    await f.receive([file('notes.txt')], temperature);
    await f.save('New session', 'Discuss this file');
    const form = f.ui.nodes().find(node => node.type === 'NewSessionPage');
    assert.ok(form, 'Open the prefilled new-session form');
    assert.equal(form.instance.hostId, 'H');
    assert.equal(form.instance.projectPath, '/mobile');
    assert.equal(form.instance.agentId, 'codex');
    assert.equal(form.instance.prompt, 'Discuss this file');
    assert.ok(f.store.newTiles.some(tile => tile.name === 'notes.txt'));
    f.noSend();
  });
}

for (const count of [20, 21]) {
  test(`E13 sharing ${count} files respects the 20-item limit`, async t => {
    const f = await sharing(t);
    await f.receive(Array.from({ length: count }, (_, i) => file(i + '.txt')));
    await f.save('Recent 0');
    assert.deepEqual(f.store.activeTiles.map(tile => tile.name), Array.from({ length: 20 }, (_, i) => i + '.txt'));
    f.noSend();
  });
}

for (const bytes of [20 * 1024 * 1024, 20 * 1024 * 1024 + 1]) {
  test(`E13 shared file of ${bytes} bytes beside a valid note`, async t => {
    const f = await sharing(t);
    const record = file('boundary.bin');
    f.sizes.set(record.uri, bytes);
    await f.receive([record, text('Keep this text')]);
    await f.save('Recent 0');
    assert.equal(f.store.activeTiles.some(tile => tile.name === record.title), bytes === 20 * 1024 * 1024);
    assert.equal(f.store.loadDraft('H/S').text, 'Keep this text');
    f.noSend();
  });
}

test('E15 foreground handles each existing draft and opens only the newest pending new-session share', async t => {
  const f = await sharing(t);
  for (const [message, destination] of [
    ['One', 'Recent 0'], ['Removed', 'Other computer'], ['First new', 'New session'], ['Latest new', 'New session'],
  ]) {
    await f.receive([text(message)]);
    await f.save(destination);
  }
  f.store.hosts = f.store.hosts.filter(host => host.id !== 'H2');
  f.native.ability.onForeground();
  await settle();
  f.ui.refresh();
  assert.equal(f.store.loadDraft('H/S').text, 'One');
  assert.ok(!f.store.loadDraft('H2/S').text);
  const current = () => f.ui.nodes().find(node => node.type === 'NewSessionPage');
  assert.equal(current()?.instance.prompt, 'Latest new');
  f.ui.instance.onBackPress();
  f.native.ability.onBackground();
  f.native.ability.onForeground();
  await settle();
  f.ui.refresh();
  assert.equal(current()?.instance.prompt, 'First new');
  f.noSend();
});
