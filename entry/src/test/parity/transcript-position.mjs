import assert from 'node:assert/strict';
import { settle } from './transcript-fixture.mjs';

const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);

// Attach after paint(t, 'SessionDetailPage', props), before advancing fake timers.
// Geometry is a deterministic native-layout boundary over the rendered tree.
// Each rectangle belongs to an existing native node with a production id.
export function transcriptPosition(t, ui, { viewportHeight = 360, density = 2, rowHeight = 96 } = {}) {
  const page = ui.instance;
  const context = page.getUIContext();
  const rectangles = new Map();
  const scrolls = [];
  const measurements = [];
  let offset = 0;
  let contentHeight = 0;
  const windowTop = 80;

  function rectangle(id) {
    const box = rectangles.get(id);
    if (!box) return { size: { width: 0, height: 0 }, windowOffset: { x: 0, y: 0 } };
    return { size: { width: 390 * density, height: box.height * density },
      windowOffset: { x: 0, y: (windowTop + box.top - (box.viewport ? 0 : offset)) * density } };
  }
  page.getUIContext = () => ({ ...context, px2vp: px => px / density,
    getComponentUtils: () => ({ getRectangleById(id) {
      const result = rectangle(id);
      measurements.push({ id, ...result });
      return result;
    } }),
  });
  Object.assign(page.scroller, {
    currentOffset: () => ({ xOffset: 0, yOffset: offset }),
    scrollTo(options) {
      assert.ok(Number.isFinite(options.yOffset), 'Scroller requires a finite offset');
      offset = Math.max(0, Math.min(options.yOffset, Math.max(0, contentHeight - viewportHeight)));
      scrolls.push({ kind: 'to', ...options, offset });
    },
    scrollEdge(edge) {
      assert.ok(['Top', 'Bottom'].includes(edge), `Unknown scroll edge ${edge}`);
      offset = edge === 'Bottom' ? Math.max(0, contentHeight - viewportHeight) : 0;
      scrolls.push({ kind: 'edge', edge, offset });
    },
    isAtEnd: () => offset >= Math.max(0, contentHeight - viewportHeight),
  });

  function layout() {
    ui.refresh();
    rectangles.clear();
    const viewport = ui.nodes().find(node => node.type === 'Scroll' && node.args[0] === page.scroller);
    assert.ok(viewport?.attrs.id, 'Rendered transcript Scroll must expose its production id');
    rectangles.set(viewport.attrs.id, { top: 0, height: viewportHeight, viewport: true });
    const content = viewport.children.find(node => typeof node.attrs.onAreaChange === 'function');
    assert.ok(content, 'Transcript content must report its measured area');
    let top = 16;
    for (const child of content.children) {
      const nodes = [child, ...descendants(child)];
      const anchors = nodes.filter(node => typeof node.attrs.id === 'string' && node.attrs.id.length > 0);
      if (anchors.length === 0) { top += Number(child.attrs.height) || 32; continue; }
      const user = child.type === 'ThreadEntryView' && child.args[0].row.entries[0].kind === 'user'
        ? child.args[0].row.entries[0] : undefined;
      const fullHeight = user ? Math.max(1, user.text.split('\n').length) * 24 : 0;
      const bubble = user && nodes.find(node => node.type === 'Scroll' && node.attrs.constraintSize);
      const height = bubble ? Math.min(fullHeight, bubble.attrs.constraintSize.maxHeight) + 18 : rowHeight;
      const start = top;
      for (const anchor of anchors) {
        rectangles.set(anchor.attrs.id, { top, height });
        top += height + 16;
      }
      rectangles.get(anchors[0].attrs.id).height = top - start - 16;
      // Measure the full user bubble even when its enclosing Scroll clips it.
      for (const node of nodes.filter(node => node.instance?.row?.entries[0]?.kind === 'user' && node.attrs.onAreaChange)) {
        node.attrs.onAreaChange({ height: 0 }, { height: fullHeight });
      }
    }
    const previous = contentHeight;
    contentHeight = top + 18;
    if (previous !== contentHeight) content.attrs.onAreaChange({ height: previous }, { height: contentHeight });
    return contentHeight;
  }

  function entry(entryId) {
    const component = ui.nodes().find(node =>
      (node.type === 'ThreadEntryView' && node.args[0].row.entries.some(item => item.id === entryId)) ||
      (node.type === 'WorkLine' && node.args[0].entries.some(item => item.id === entryId)));
    if (!component) return undefined;
    const anchors = descendants(component).filter(node => typeof node.attrs.id === 'string' && node.attrs.id.length > 0);
    const multipleWork = component.type === 'WorkLine' && component.args[0].entries.length > 1;
    const node = multipleWork ? anchors.find(item => decodeURIComponent(item.attrs.id.split(':').at(-1)) === entryId && item !== anchors[0]) : anchors[0];
    const box = node && rectangles.get(node.attrs.id);
    if (!box) return undefined;
    const viewportTop = box.top - offset;
    return { id: node.attrs.id, node, top: box.top, height: box.height, viewportTop,
      visible: viewportTop >= 0 && viewportTop < viewportHeight };
  }

  const position = {
    layout, entry, scrolls, measurements,
    get offset() { return offset; },
    get contentHeight() { return contentHeight; },
    get viewportHeight() { return viewportHeight; },
    setOffset(value) { page.scroller.scrollTo({ xOffset: 0, yOffset: value }); },
    async advance(ms = 100) {
      layout();
      t.mock.timers.tick(ms);
      await settle();
      layout();
    },
    assertAt(entryId, top) {
      const target = entry(entryId);
      assert.ok(target, `Entry ${entryId} must have a rendered measured node`);
      assert.ok(target.visible, `Entry ${entryId} must be inside the transcript viewport`);
      if (top !== undefined) {
        assert.ok(Math.abs(target.viewportTop - top) < 1,
          `Entry ${entryId} is at ${target.viewportTop}vp, expected ${top}vp`);
      } else {
        const clampedTop = target.top - Math.max(0, contentHeight - viewportHeight);
        assert.ok(target.viewportTop <= Math.max(32, clampedTop) + 1,
          `Entry ${entryId} must be aligned near the top, allowing scroll-edge clamping`);
      }
      return target;
    },
    assertExpanded(entryId) {
      const target = entry(entryId);
      assert.ok(target, `Expansion requires rendered entry ${entryId}`);
      const component = target.node.instance;
      assert.equal(component.row?.entries[0]?.kind, 'user', 'User-bubble expansion needs a user entry');
      const bubble = descendants(target.node).find(node => node.type === 'Scroll' && node.attrs.constraintSize);
      const fullHeight = Math.max(1, component.row.entries[0].text.split('\n').length) * 24;
      assert.ok(bubble?.attrs.constraintSize.maxHeight >= fullHeight, `Entry ${entryId} must expose its full text`);
    },
    assertHighlighted(entryId, word) {
      const target = entry(entryId);
      assert.ok(target, `Highlight requires rendered entry ${entryId}`);
      const marked = [target.node, ...descendants(target.node)].filter(node =>
        ['Text', 'Span'].includes(node.type) && typeof node.args[0] === 'string' &&
        node.args[0].toLocaleLowerCase().includes(word.toLocaleLowerCase()) &&
        [node.attrs.textBackgroundStyle?.color, node.attrs.backgroundColor].some(color =>
          color !== undefined && !['Transparent', '#00000000', page.palette.codeInlineBg].includes(color)));
      assert.ok(marked.length > 0, `Entry ${entryId} must visibly highlight ${JSON.stringify(word)}`);
    },
  };
  layout();
  return position;
}
