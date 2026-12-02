// Run ArkUI builders against a control tree. Layout, gestures recognized by the
// OS, native pickers and accessibility presentation still need a device.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../../kettu_kit/src/main/ets/index.ts';

const root = fileURLToPath(new URL('../../main/ets/', import.meta.url));
const files = readdirSync(root, { recursive: true }).filter(p => p.endsWith('.ets'));
const sources = new Map();
const native = new Set(('Blank Button Canvas Checkbox Circle Column Divider Flex Grid GridCol GridItem GridRow Image Line List ListItem ListItemGroup LoadingProgress Menu MenuItem Navigation NavDestination Path Progress Radio Refresh RelativeContainer Row Scroll Search Select Slider Span Stack Swiper SymbolGlyph TabContent Tabs Text TextArea TextInput Toggle Web WithTheme PanGesture LongPressGesture TapGesture GestureGroup').split(' '));
const enums = ('AdaptiveColor Alignment Axis BarPosition BarState BlurStyle BlurStyleActivePolicy BorderStyle ButtonType Color CopyOptions Curve DividerShowType Edge EdgeEffect EnterKeyType FlexAlign FlexWrap FontStyle FontWeight GestureMode HitTestMode HorizontalAlign ImageFit InputType ItemAlign KeyboardAvoidMode ModalTransition NavigationMode PanDirection ProgressType ResponseType ScrollDirection ScrollState SheetSize SliderChangeMode StickyStyle TextAlign TextDecorationType TextOverflow TextStyleMode ThemeColorMode ToggleType TouchType VerticalAlign WordBreak').split(' ');
const enumValues = new Proxy({}, { get: (_, key) => String(key) });
const modules = new Map();
const factories = new Map();
const resolveModule = Symbol('resolveModule');
let frame;

// Pair ArkUI's Widget(args) { children } delimiters, leaving strings,
// expressions, TypeScript callbacks and ordinary class methods intact.
function builders(source) {
  const tokens = source.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?<=[(=,:!&|]\s*)\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[a-z]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60|[a-zA-Z_$][\w$]*|\s+|./gs);
  const stack = [];
  let previous = '', beforePrevious = '', container = false;
  return tokens.map(token => {
    if (/^\s|^\/[/*]/.test(token)) return token;
    let output = token;
    if (token === '(') stack.push(!['private', 'function', '.'].includes(beforePrevious) &&
      (native.has(previous) || ['HdsNavigation', 'HdsTabs', 'OnboardingSnowStage'].includes(previous)));
    if (token === '{') {
      stack.push(container);
      if (container) output = '.children(() => {';
    }
    if (token === '}' && stack.pop()) output = '})';
    container = token === ')' && stack.pop();
    beforePrevious = previous;
    previous = token;
    return output;
  }).join('');
}

function moduleAt(path, bindings) {
  if (!bindings && modules.has(path)) return modules.get(path);
  if (factories.has(path)) {
    const result = factories.get(path)(bindings);
    if (!bindings) modules.set(path, result);
    return result;
  }
  const original = readFileSync(path, 'utf8');
  const scope = { ...platform, [resolveModule]: moduleAt };
  let code = original.replace(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?/gm,
    (_, type, bindings, from) => {
      if (type) return '';
      const names = bindings.trim().replace(/^[{]|[}]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
      for (const binding of names) {
        const [name, alias = name] = binding.split(/\s+as\s+/);
        Object.defineProperty(scope, alias, { configurable: true, get() {
          if (from === '@kettu/kit') return kit[name];
          if (from.startsWith('@')) {
            if (name in platform) return platform[name];
            throw Error('Native service requires a fixture: ' + name + ' from ' + from);
          }
          const base = resolve(dirname(path), from);
          return this[resolveModule](existsSync(base + '.ets') ? base + '.ets' : base + '.ts')[name];
        } });
      }
      return '';
    });
  const reexports = [];
  code = code.replace(/^export \{([^}]+)\};/gm, (_, names) => {
    reexports.push(...names.split(',').map(name => name.trim()));
    return '';
  });
  const structs = [...code.matchAll(/^(?:export )?struct\s+(\w+)/gm)].map(match => match[1]);
  const exports = [...code.matchAll(/^export (?:default )?(?:abstract |async )?(?:class|const|enum|function|struct)\s+(\w+)/gm)].map(match => match[1]);
  code = builders(code
    .replace(/@Styles\s+(\w+)\(\)\s*\{\s*\./g, '$1(style) { style.')
    .replace(/(pressed|normal|disabled|focused):\s*\{\s*\./g, '$1: style => { style.')
    .replace(/@(Component|Entry|BuilderParam|Builder|Styles|Observed|State|Prop|Link|ObjectLink)\b/g, '')
    .replace(/@(Watch|StorageLink)\([^)]*\)/g, '').replace(/\$\$this\b/g, 'this')
    .replace(/\bstruct\s+(\w+)/g, 'class View_$1').replace(/^export (?:default )?/gm, ''));
  for (const name of structs) {
    code += '\nconst ' + name + ' = Object.setPrototypeOf(Object.assign((props) => custom(' + JSON.stringify(name) +
      ', View_' + name + ', props), { View: View_' + name + ' }), View_' + name + ');';
  }
  try {
    const js = stripTypeScriptTypes(code, { mode: 'transform' });
    const evaluate = new Function('scope', 'custom', 'with(scope) {' + js + '\nreturn {' +
      [...new Set([...structs, ...exports])].concat(reexports.map(name =>
        'get ' + name + '(){ return ' + name + '; }')).join(',') + '};}');
    const instantiate = overrides => evaluate(overrides
      ? Object.create(scope, Object.getOwnPropertyDescriptors(overrides)) : scope, custom);
    factories.set(path, instantiate);
    const result = instantiate(bindings);
    if (!bindings) modules.set(path, result);
    return result;
  } catch (cause) {
    throw Error('Compiling ' + path + ': ' + cause.message, { cause });
  }
}

function add(type, args) {
  const parent = frame.parent;
  const node = { type, args, attrs: {}, parent, children: [], instance: frame.owner };
  parent.children.push(node);
  const chain = new Proxy({}, { get(_, key) {
    if (key === 'children') return callback => {
      if (type === 'TabContent' && ['HdsTabs', 'Tabs'].includes(parent.type) &&
          parent.children.filter(n => n.type === 'TabContent').length - 1 !== (parent.args[0]?.index ?? 0)) return chain;
      frame.parent = node;
      try { callback(); } finally { frame.parent = parent; }
      return chain;
    };
    return (...values) => {
      node.attrs[key] = values.length === 1 ? values[0] : values;
      if ((key === 'bindSheet' || key === 'bindContentCover') && values[0]) {
        frame.sheets.push({ build: values[1], owner: frame.owner });
      }
      if (key === 'titleBar' && type === 'HdsNavigation') {
        const bar = values[0].content;
        for (const item of [bar?.backIcon, bar?.subIcon?.content, ...(bar?.menu?.value ?? []).map(i => i.content)]) {
          if (item?.label && item.action) node.children.push({ type: 'Button', args: [item.label],
            attrs: { enabled: item.isEnabled !== false, onClick: item.action }, parent: node, children: [], instance: frame.owner });
        }
      }
      return chain;
    };
  } });
  return { node, chain };
}

function custom(name, View, props) {
  const { node, chain } = add(name, [props]);
  if (!frame.shallow) {
    const owner = frame.owner;
    const key = frame.key + '/' + name + ':' + frame.index++;
    const instance = frame.instances.get(key) ?? new View();
    instance.getUIContext ??= () => owner.getUIContext();
    frame.instances.set(key, instance);
    Object.assign(instance, props);
    node.instance = instance;
    const prior = frame;
    frame = { ...frame, parent: node, owner: instance, key, index: 0 };
    try { instance.build(); } finally { frame = prior; }
  }
  return chain;
}

const platform = {
  ...Object.fromEntries([...native].map(name => [name, (...args) => add(name, args).chain])),
  ...Object.fromEntries(enums.map(name => [name, enumValues])),
  ForEach: (items, draw) => { items.forEach(draw); },
  Repeat: items => ({ each(draw) { items.forEach((item, index) => draw({ item, index })); return this; },
    key() { return this; } }),
  LengthMetrics: { vp: value => value }, LengthMetricsUnit: enumValues,
  RenderingContextSettings: class {}, CanvasRenderingContext2D: class {},
  animateTo: (_options, changes) => changes(),
  hdsMaterial: { MaterialLevel: enumValues, MaterialType: enumValues },
  DividerShowType: enumValues, HdsNavigationTitleMode: enumValues, HdsBarStyle: enumValues,
  HdsNavigation: (...args) => add('HdsNavigation', args).chain,
  HdsTabs: (...args) => add('HdsTabs', args).chain,
  HdsTabsController: class { changeIndex(index) { this.index = index; } },
  PersistentStorage: { persistProp() {} },
  UIAbility: class {},
  AppStorage: new Map(),
  userAuth: { AuthTrustLevel: { ATL2: 2 } },
  deviceInfo: { marketName: 'Test device', productModel: 'Test device', abiList: 'arm64-v8a' },
  TransitionEffect: { OPACITY: { animation() { return this; }, combine() { return this; } }, translate: value => value },
  util: { generateRandomUUID: randomUUID },
  webview: { WebviewController: class {} },
  $r: key => key, $rawfile: key => key,
  Scroller: class {}, ListScroller: class {}, TextAreaController: class {
    caretPosition(index) { this.caret = index; }
    stopEditing() { this.stopped = true; }
  }, SearchController: class {},
};

function component(name) {
  if (!sources.has(name)) {
    const match = files.find(p => p.replace(/\\/g, '/').endsWith('/' + name + '.ets')) ??
      files.find(p => readFileSync(join(root, p), 'utf8').includes('struct ' + name + ' {'));
    assert.ok(match, 'Unknown ArkUI component ' + name);
    sources.set(name, join(root, match));
  }
  return moduleAt(sources.get(name))[name].View;
}

export function arkModule(path, bindings) { return moduleAt(join(root, path), bindings); }

// Each native fixture owns its module instances, including imports of child builders.
export function nativeModules(services) {
  const loaded = new Map();
  const bindings = { ...services, [resolveModule]: load };
  function load(path) {
    const fullPath = resolve(root, path);
    if (!loaded.has(fullPath)) loaded.set(fullPath, moduleAt(fullPath, bindings));
    return loaded.get(fullPath);
  }
  return { load, render(name, path, props) {
    return render(name, props, { view: new (load(path)[name].View)() });
  } };
}

export function render(name, props = {}, { shallow = false, view } = {}) {
  const instance = view ?? new (component(name))();
  const links = [];
  const focus = { clearFocus() { this.current = undefined; }, requestFocus(id) { this.current = id; } };
  instance.getUIContext = () => ({
    getHostContext: () => ({ openLink: async url => { links.push(url); } }),
    getFocusController: () => focus,
  });
  if (instance.palette === undefined) instance.palette = moduleAt(join(root, 'theme/Palette.ets')).LIGHT_PALETTE;
  if (instance.strings === undefined) instance.strings = moduleAt(join(root, 'theme/Strings.ets')).stringsFor('en');
  Object.assign(instance, props);
  const instances = new Map();
  const tree = { children: [] };
  let openMenu;
  function draw(builder = instance.build, owner = instance) {
    tree.children = [];
    const previous = frame;
    frame = { parent: tree, owner, shallow, instances, index: 0, key: name, sheets: [] };
    try {
      builder.call(owner);
      for (const sheet of frame.sheets) {
        tree.children = [];
        frame.owner = sheet.owner;
        sheet.build.call(sheet.owner);
      }
    } finally { frame = previous; }
  }
  function flatten(node) { return node.children.flatMap(child => [child, ...flatten(child)]); }
  const nodes = () => flatten(tree);
  function labels(node) {
    const value = node.args[0];
    const names = [node.attrs.accessibilityText];
    if (['Button', 'Text', 'Span'].includes(node.type)) names.push(value);
    if (node.type === 'MenuItem') names.push(value?.content);
    if (['Search', 'TextInput', 'TextArea'].includes(node.type)) names.push(value?.text, value?.value, value?.placeholder);
    return names.filter(s => typeof s === 'string' && s.length);
  }
  const find = label => nodes().find(node => labels(node).includes(label));
  function menu(binding, node) {
    const builder = typeof binding === 'function' ? binding : () => binding.forEach(item =>
      platform.MenuItem({ content: item.value }).enabled(item.enabled !== false).onClick(item.action));
    openMenu = () => draw(builder, node.instance);
    openMenu();
  }
  function activate(label, longPress) {
    let node = typeof label === 'string' ? find(label) : label;
    assert.ok(node, 'Expected visible control: ' + label);
    const ancestors = [];
    for (let n = node; n?.attrs; n = n.parent) ancestors.push(n);
    if (ancestors.some(n => n.attrs.enabled === false)) return;
    node = ancestors.find(n => longPress ? n.attrs.bindContextMenu : n.attrs.onClick || n.attrs.bindMenu);
    assert.ok(node, 'Expected action on ' + label);
    if (longPress) menu(node.attrs.bindContextMenu[0], node);
    else if (node.attrs.onClick) {
      openMenu = undefined;
      const result = node.attrs.onClick();
      if (result?.then) return result.then(() => draw());
      draw();
    } else {
      menu(node.attrs.bindMenu, node);
    }
  }
  draw();
  return { instance, nodes, links, texts: () => nodes().flatMap(labels), find,
    click: label => activate(label, false), longPress: label => activate(label, true),
    refresh: () => openMenu ? openMenu() : draw() };
}
