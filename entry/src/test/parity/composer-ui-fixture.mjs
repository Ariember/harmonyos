import assert from 'node:assert/strict';
import { render } from './arkui.mjs';
import { setup, tick } from './composer-fixture.mjs';

export { render, tick };

export function composer(t, options = {}) {
  const f = setup(t, options);
  f.store.setDraft(f.id, options.text ?? ' 你好 ');
  if (options.tiles) f.setTiles(options.tiles);
  const ui = render('ComposerBar', {
    session: f.store.activeSummary, thread: f.store.activeThread, host: f.store.hosts[0],
    draft: f.store.activeDraft, items: f.store.activeTiles,
    online: f.store.isLive(f.id), canSend: f.store.canSend(f.id), canAttach: f.store.canUpload(f.hostId),
    onDraft: text => f.store.setDraft(f.id, text),
    onSend: (text, action) => f.store.sendMessage(f.id, text, action),
    onStop: () => f.store.sessionAction(f.id, 'cancel'),
    onQueue: (item, action) => f.store.queueAction(f.id, item, action),
    onRemoveAttachment: key => f.store.removeAttachment(f.id, key),
    onPasteAttachment: text => f.store.attachPaste(f.id, f.hostId, text, 'en'),
    ...options.props,
  });
  return Object.assign(f, { ui });
}

export function page(t, options = {}) {
  const f = setup(t, options);
  f.store.setDraft(f.id, options.text ?? ' 你好 ');
  if (options.tiles) f.setTiles(options.tiles);
  const ui = render('SessionDetailPage', { store: f.store, sessionId: f.id });
  return Object.assign(f, { ui });
}

export function context(t, options = {}) {
  const f = setup(t, options);
  const ui = render('ContextSheet', { store: f.store, sessionId: f.id });
  ui.instance.alive = true;
  t.after(() => ui.instance.aboutToDisappear());
  return Object.assign(f, { ui });
}

export function editor(ui) {
  const node = ui.nodes().find(node => node.type === 'TextArea');
  assert.ok(node, 'The visible composer must expose a text editor');
  return node;
}

export function input(ui, value) {
  editor(ui).attrs.onChange(value);
  ui.refresh();
}

export function enabled(node) {
  assert.ok(node, 'Expected a visible actionable control');
  for (let current = node; current?.attrs; current = current.parent) {
    if (current.attrs.enabled === false) return false;
  }
  return true;
}

export async function key(ui, code, modifiers = []) {
  let consumed = false;
  const event = { type: 0, keyCode: code, keyText: code === 2054 ? '\n' : '',
    getModifierKeyState: names => names.every(name => modifiers.includes(name)),
    stopPropagation: () => { consumed = true; } };
  const returned = editor(ui).attrs.onKeyEvent?.(event);
  if (returned === true) consumed = true;
  await tick();
  ui.refresh();
  return consumed;
}
