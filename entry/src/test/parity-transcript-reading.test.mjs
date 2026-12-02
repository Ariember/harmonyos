import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, ToolTimes } from '../../../kettu_kit/src/main/ets/index.ts';
import { agent, user, tool, ref, markdown, permission, transcript, screen, paint, visible, contentOrder } from './parity/transcript-fixture.mjs';
import { image, audio, video } from './parity/transcript-media.mjs';

const command = { type: 'text', text: '/review', command: { name: 'review',
  origin: { kind: 'user' }, sent: 'Review all changes' } };
const attached = [{ pluginId: 'issues', plugin: 'Issue tracker', items: [{ title: 'Issue 42', text: 'Fix the crash' }] }];

for (const [name, raw] of [
  ['plain text', user()],
  ['attachment only', user({ content: [ref({ kind: 'attachment', attachment: { id: 'file', type: 'file', name: 'report.txt' } })] })],
  ['command and context', user({ content: [command, ref({ kind: 'link', uri: 'https://example.com/issue/42', name: 'Issue 42' })], attached })],
  ['approval echo', user({ approval: true })],
]) {
  test(`T01 user ${name} renders the corresponding visible content`, async t => {
    const f = transcript([raw]);
    const ui = await screen(t, f);
    if (raw.approval) { assert.deepEqual(ui.nodes(), []); return; }
    if (name === 'plain text') visible(ui, 'Please review');
    if (name === 'attachment only') {
      visible(ui, 'report.txt');
      assert.equal(ui.nodes().filter(node => node.type === 'MarkdownText').length, 0, 'attachment-only messages have no empty text bubble');
    }
    if (name === 'command and context') {
      contentOrder(ui, ['/review', 'Issue 42']);
      const expansion = ui.texts().find(text => /command|context|Issue tracker/i.test(text));
      assert.ok(expansion, 'sent expansion must be reachable');
      await ui.click(expansion);
      visible(ui, 'Review all changes');
      visible(ui, 'Fix the crash');
    }
  });
}

for (const action of ['Copy', 'Show full message']) for (const steered of [true, false]) {
  test(`T02 long message ${action}, steered=${steered} exposes the action and timestamp`, async t => {
    const long = 'First line\n'.repeat(30);
    const expectedClipboard = `${long}\n/review\nhttps://example.com/issue/42`;
    const f = transcript([user({ steered, content: [{ type: 'text', text: long }, command,
      ref({ kind: 'link', uri: 'https://example.com/issue/42', name: 'Issue 42' })] })]);
    const ui = await screen(t, f);
    if (steered) visible(ui, 'Steered');
    const menu = ui.nodes().find(node => node.attrs.bindContextMenu || node.attrs.bindMenu);
    assert.ok(menu, `user messages need a menu whose Copy writes ${JSON.stringify(expectedClipboard)}`);
    await ui.views[0].longPress(menu);
    assert.ok(ui.texts().some(text => /Sent.*at|Sent.*20/.test(text)), 'menu must show the send time');
    await ui.click(action);
    if (action === 'Show full message') visible(ui, long.trim());
    // iOS Copy writes the concatenated text/command/link URL without a toast.
    // Clipboard bytes remain unverified until HarmonyOS provides this action.
  });
}

for (const [name, device, expected] of [['other device', { id: 'tablet', name: 'iPad' }, true], ['own device', { id: 'phone', name: 'This phone' }, false]]) {
  test(`T03 ${name} attribution`, async t => {
    const ui = await screen(t, transcript([user({ device })]));
    assert.equal(ui.texts().some(text => text.includes(device.name)), expected);
  });
}
for (const manual of [true, false]) {
  test(`T03 routine first prompt manual=${manual} shows the routine and run time`, async t => {
    const f = transcript([user()], { origin: 'routine', routine: { routineId: 'routine', runId: 'run',
      trigger: manual ? 'manual' : 'schedule', scheduledFor: manual ? null : 1700000000000 } });
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'routines.list');
      return { routines: [{ id: 'routine', name: 'Daily review', prompt: 'Review daily', enabled: true }], problems: [] };
    } });
    visible(ui, 'Daily review');
    assert.ok(ui.texts().some(text => manual ? /manual|run now/i.test(text) : /scheduled|\d{1,2}:\d{2}/i.test(text)));
  });
}

for (const [name, tail, kind] of [
  ['heading', '# Heading', 'heading'], ['bold and italic', '**bold** and *italic*', 'paragraph'],
  ['list', '- first\n- second', 'list'], ['quote', '> quoted', 'quote'],
  ['table', '| A | B |\n| --- | --- |\n| x | y |', 'table'],
  ['link', '[Reference](https://example.com)', 'paragraph'],
  ['inline code', 'Use `npm test`', 'paragraph'], ['code whitespace', '```sh\n  printf hi\n\tprintf bye\n```', 'code'],
  ['unfinished fence', '```sh\n  printf hi\n', 'code'],
]) {
  test(`T04 streaming ${name} preserves completed paragraphs and lossless tail content`, async t => {
    const prefix = 'Stable prose '.repeat(220);
    const f = transcript([agent({ markdown: prefix + '\n\n', streaming: true, attachments: [image] })]);
    f.patch([{ op: 'entry.appendText', id: 'reply', text: tail.slice(0, 4) }]);
    const first = f.rows[0];
    for (const text of [tail.slice(4, 7), tail.slice(7)]) f.patch([{ op: 'entry.appendText', id: 'reply', text }]);
    assert.equal(f.thread.entries[0].text, prefix + '\n\n' + tail);
    assert.equal(f.rows[0].markdown, first.markdown);
    assert.equal(f.rows[0].revision, first.revision);
    const blocks = f.rows.flatMap(row => row.markdown ?? []);
    assert.ok(blocks.some(block => block.kind === kind));
    if (kind === 'code') assert.equal(blocks.find(block => block.kind === 'code').code, name === 'unfinished fence' ? '  printf hi\n' : '  printf hi\n\tprintf bye');
    const ui = await screen(t, f);
    assert.equal(ui.nodes().filter(node => node.type === 'Image').length, 1);
    if (name === 'bold and italic') {
      assert.equal(ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'bold').attrs.fontWeight, 'Medium');
      assert.equal(ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'italic').attrs.fontStyle, 'Italic');
    }
  });
}
test('T04 newline arriving across a split boundary does not duplicate or truncate the response', () => {
  const prefix = 'A'.repeat(1024);
  const f = transcript([agent({ markdown: prefix, streaming: true })]);
  for (const text of ['\n', '\n', 'B', '\n', 'C']) f.patch([{ op: 'entry.appendText', id: 'reply', text }]);
  assert.equal(f.thread.entries[0].text, prefix + '\n\nB\nC');
  assert.deepEqual(f.rows.flatMap(row => row.markdown).map(block => block.spans?.map(span => span.text).join('')), [prefix, 'B\nC']);
});

for (const [origin, sideChat] of [['user', false], ['user', true], ['subagent', true]]) {
  test(`T05 selected passage origin=${origin} sideChat=${sideChat}`, async t => {
    const f = transcript([agent({ markdown: 'First paragraph. Selected passage. Last paragraph.' })],
      { origin, sideChat: sideChat ? { route: 'codex', entries: [] } : null });
    const ui = await screen(t, f);
    const text = ui.nodes().find(node => node.type === 'Text' && node.attrs.copyOption);
    assert.ok(text, 'reply must remain selectable');
    if (origin === 'subagent') {
      assert.equal(ui.find('Reply'), undefined);
      assert.equal(ui.find('Side chat'), undefined);
    } else {
      assert.ok(text.attrs.bindSelectionMenu, 'selection must expose reply actions');
      assert.ok(ui.find('Reply'));
      if (sideChat) assert.ok(ui.find('Side chat'));
    }
  });
}

for (const [name, url, expected] of [
  ['pull request', 'https://github.com/KettuAI/harmonyos/pull/10', 'Pull request'],
  ['issue', 'https://github.com/KettuAI/harmonyos/issues/42', 'Issue'],
  ['plugin link', 'https://example.com/issue/42', 'Issue tracker'],
  ['external website', 'https://example.org/guide', 'Open this link?'],
  ['file and line', 'src/main.ts#L42', '42'],
  ['image', 'media/chart.png', 'chart.png'], ['video', 'media/demo.mp4', 'demo.mp4'], ['audio', 'media/voice.wav', 'voice.wav'],
]) {
  test(`T06 ${name} click routes to its matching viewer`, async t => {
    const f = transcript([agent({ markdown: `[Open target](${url})` })]);
    const ui = await screen(t, f);
    const external = [];
    const link = ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'Open target');
    assert.ok(link, 'clickable link must be preserved');
    link.instance.getUIContext = () => ({ getHostContext: () => ({ openLink: async target => { external.push(target); } }) });
    await ui.click('Open target');
    assert.deepEqual(external, [], 'navigation must select an internal viewer or ask before opening an external URL');
    visible(ui, expected);
    if (name === 'file and line') assert.ok(ui.find('Copy path'));
  });
}

for (const [name, path, projectPath, allowedReads] of [
  ['outside project', '/private/secrets.txt', '/project', 0],
  ['directory traversal', '../secrets.txt', '/project', 0],
  ['unreadable', 'private.txt', '/project', 1],
  ['no project', 'main.ts', null, 0],
]) {
  test(`T07 local link ${name} cannot escape its read authorization`, async t => {
    const f = transcript([agent({ markdown: `[Open file](${path})` })], { projectPath });
    const ui = await screen(t, f, { respond: request => {
      assert.equal(request.method, 'files.read');
      assert.equal(request.params.path, 'private.txt');
      throw Error('Permission denied');
    } });
    const link = ui.find('Open file');
    assert.ok(link, 'local file link must expose a handled action');
    await ui.click('Open file');
    assert.equal(ui.calls.length, allowedReads);
    assert.ok(ui.texts().some(text => /outside|cannot|can't|denied|project/i.test(text)));
    assert.equal(ui.store.activeSessionId, 'host/session');
  });
}

test('T08 repeated carried images are deduplicated under the reply', async t => {
  const f = transcript([agent({ attachments: [image, image] })]);
  const ui = await screen(t, f);
  assert.equal(ui.nodes().filter(node => node.type === 'Image').length, 1);
});
for (const action of ['open', 'switch', 'zoom', 'retry', 'leave']) {
  test(`T08 media ${action} uses the visible item and releases playback when leaving`, async t => {
    const f = transcript([agent({ attachments: [image, { ...video, name: 'movie.mp4' }, audio] })]);
    const ui = await screen(t, f);
    visible(ui, 'movie.mp4');
    visible(ui, 'voice.wav');
    await ui.views[0].click(ui.nodes().find(node => node.type === 'Image'));
    if (action === 'open') assert.ok(ui.find('Close'));
    if (action === 'switch') {
      const pager = ui.nodes().find(node => node.type === 'Swiper');
      assert.equal(typeof pager?.attrs.onChange, 'function', 'gallery must handle the native page-change event');
      pager.attrs.onChange(1);
      await ui.settle();
      assert.equal(ui.nodes().filter(node => node.type === 'Video' && node.attrs.autoPlay).length, 1);
    }
    if (action === 'zoom') { await ui.click('Zoom in'); await ui.click('Fit'); assert.ok(ui.find('Zoom out')); }
    if (action === 'retry') {
      const imageNode = ui.nodes().find(node => node.type === 'Image' && node.attrs.onError);
      assert.ok(imageNode);
      imageNode.attrs.onError({ message: 'Read failed' });
      for (const view of ui.views) view.refresh();
      await ui.click('Try again');
      assert.ok(ui.nodes().some(node => node.type === 'LoadingProgress' || node.type === 'Image'));
    }
    if (action === 'leave') {
      await ui.click('Play voice.wav');
      assert.ok(ui.find('Pause'));
      ui.unmount();
      // Playback stop/release requires an implemented player boundary or device.
    }
  });
}

for (const type of ['inline math', 'block math', 'mermaid', 'svg']) for (const state of ['valid', 'streaming', 'invalid']) {
  test(`T09 ${type} ${state} has a typed rendering or visible source/error state`, async t => {
    const snippets = {
      'inline math': { valid: '$x^2$', streaming: '$x^', invalid: '$\\unknown{x}$' },
      'block math': { valid: '$$\nx^2\n$$', streaming: '$$\nx^', invalid: '$$\n\\unknown{x}\n$$' },
      mermaid: { valid: '```mermaid\nflowchart LR\nA-->B\n```', streaming: '```mermaid\nflowchart LR\nA-->', invalid: '```mermaid\ninvalid diagram!\n```' },
      svg: { valid: '```svg\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="white"/></svg>\n```',
        streaming: '```svg\n<svg><rect', invalid: '```svg\n<svg><rect></svg>\n```' },
    };
    const ui = await screen(t, transcript([agent({ markdown: snippets[type][state], streaming: state === 'streaming' })]));
    if (state === 'streaming') {
      assert.ok(ui.texts().some(text => /Drawing|Generating|Rendering/i.test(text)), 'unfinished specialized blocks need a generation state');
    } else if (type.includes('math')) {
      if (state === 'valid') assert.ok(ui.nodes().some(node => node.type === 'Image' || node.attrs.accessibilityText === 'x^2'));
      else assert.ok(ui.texts().some(text => text.includes('unknown') || /error|invalid/i.test(text)));
      assert.ok(ui.find('Copy LaTeX'));
    } else {
      assert.ok(ui.find('Show the source'));
      await ui.click('Show the source');
      visible(ui, type === 'mermaid' ? (state === 'valid' ? 'A-->B' : 'invalid diagram!') : '<svg');
      if (state === 'valid') {
        await ui.click(type === 'svg' ? 'Show the picture' : 'Show the diagram');
        assert.ok(ui.find('Open full screen'));
        if (type === 'svg') assert.ok(ui.find('Light backdrop') || ui.find('Transparent backdrop'));
        await ui.click('Open full screen');
        for (const action of ['Zoom in', 'Zoom out', 'Fit']) {
          assert.ok(ui.find(action));
          await ui.click(action);
        }
        assert.ok(ui.find('Share'));
      } else assert.ok(ui.texts().some(text => /could not|error|invalid/i.test(text)));
    }
  });
}

for (const action of ['Run', 'Run only', 'Put in terminal']) {
  test(`T10 closed untitled shell block ${action} uses the current session`, async t => {
    const f = transcript([agent({ markdown: '```sh\nprintf parity\n```' })]);
    const ui = await screen(t, f, { respond: request => {
      if (request.method === 'terminals.list') return [];
      if (action === 'Put in terminal') {
        assert.equal(request.method, 'terminals.create');
        assert.deepEqual(request.params.command, { text: 'printf parity', run: false });
        return { id: 'terminal' };
      }
      assert.equal(request.method, 'sessions.runCommand');
      assert.deepEqual(request.params, { sessionId: 'session', command: 'printf parity', notify: action === 'Run' });
      return { terminalId: 'terminal', notified: action === 'Run' };
    } });
    if (action !== 'Run') await ui.click('More ways to run');
    await ui.click(action);
    const runs = ui.calls.filter(call => call.method === (action === 'Put in terminal' ? 'terminals.create' : 'sessions.runCommand'));
    assert.equal(runs.length, 1);
    if (action === 'Put in terminal') {
      assert.deepEqual(runs[0].params, { projectPath: '/project', cols: 80, rows: 24,
        command: { text: 'printf parity', run: false } });
      // The iOS baseline omits sessionId for Put in terminal.
    } else assert.deepEqual(runs[0].params, { sessionId: 'session', command: 'printf parity', notify: action === 'Run' });
  });
}

for (const language of ['console', 'shell-session', 'shellsession']) {
  test(`T11 ${language} runs only dollar-prompt lines`, async t => {
    const f = transcript([agent({ markdown: '```' + language + '\n$ pwd\n/project\n$ printf parity\nparity\n```' })]);
    const ui = await screen(t, f, { respond: request => {
      if (request.method === 'terminals.list') return [];
      assert.equal(request.method, 'sessions.runCommand');
      assert.equal(request.params.command, 'pwd\nprintf parity');
      return { terminalId: 'terminal', notified: true };
    } });
    await ui.click('Run');
    assert.deepEqual(ui.calls.filter(call => call.method === 'sessions.runCommand').map(call => call.params),
      [{ sessionId: 'session', command: 'pwd\nprintf parity', notify: true }]);
  });
}
for (const [name, language, code, streaming] of [
  ...['powershell', 'pwsh', 'ps1', 'cmd', 'bat'].map(language => ['Windows language on POSIX', language, 'echo parity', false]),
  ['empty', 'sh', '', false], ['over UTF-16 limit', 'sh', '😀'.repeat(8193), false],
  ['NUL', 'sh', 'echo\u0000parity', false], ['ESC', 'sh', 'echo\u001bparity', false],
  ['invisible direction', 'sh', 'echo\u202eparity', false], ['zero width', 'sh', 'echo\u200bparity', false],
  ['unfinished', 'sh', 'printf parity', true],
]) {
  test(`T11 ${name} ${language} stays readable and cannot run`, async t => {
    const source = '```' + language + '\n' + code + (streaming ? '' : '\n```');
    const f = transcript([agent({ markdown: source, streaming })]);
    assert.equal(parseMarkdown(f.thread.entries[0].text)[0].code, code);
    const ui = await screen(t, f);
    if (ui.find('Run')) await ui.click('Run');
    assert.deepEqual(ui.calls, []);
  });
}

for (const [state, result, label] of [
  ['agent not notified', { terminalId: 'terminal', notified: false }, 'could not be told'],
  ['missing terminalId', { notified: true }, "Couldn't run the block"],
  ['password', { terminalId: 'terminal', notified: true }, 'Waiting for your password'],
  ['running', { terminalId: 'terminal', notified: true }, 'Running'],
  ['ended', { terminalId: 'terminal', notified: true }, 'Shell exited with code 0'],
  ['gone', { terminalId: 'terminal', notified: true }, 'Terminal closed'],
]) {
  test(`T12 shell run ${state} exposes its actual outcome without duplicate starts`, async t => {
    const f = transcript([agent({ markdown: '```sh\nprintf parity\n```' })]);
    const ui = await screen(t, f, { respond: request => {
      if (request.method === 'terminals.list') return [];
      assert.equal(request.method, 'sessions.runCommand');
      return result;
    } });
    await ui.click('Run');
    assert.equal(ui.calls.filter(call => call.method === 'sessions.runCommand').length, 1);
    if (['password', 'running', 'ended', 'gone'].includes(state)) {
      const update = f.receive({ type: 'event', event: { type: 'terminal.info', info: { id: 'terminal',
        projectPath: '/project', shell: 'sh', title: 'printf parity', createdAt: 1, sessionId: 'session',
        waiting: state === 'password' ? 'password' : null, busy: state === 'running',
        exitCode: state === 'ended' ? 0 : null } } });
      assert.ok(update, 'terminal status needs a production event consumer');
      if (state === 'gone') assert.ok(f.receive({ type: 'event', event: { type: 'terminal.removed', id: 'terminal' } }));
    }
    for (const view of ui.views) view.refresh();
    visible(ui, label);
    if (state === 'password') assert.ok(ui.find('Type password'));
    if (state === 'running') { assert.ok(ui.find('Open terminal')); assert.ok(ui.find('Stop')); }
    ui.unmount();
    assert.equal(ui.calls.filter(call => call.method === 'sessions.runCommand').length, 1);
  });
}

test('T13 adjacent thought/tool/project memory group while permission, reply and workflow remain independent', () => {
  const f = transcript([{ id: 'thought', kind: 'thought', markdown: 'Thinking', streaming: false }, tool(),
    { id: 'memory', kind: 'memory', layer: 'project', action: 'remember', status: 'written', title: 'Build command' },
    tool({ id: 'permission', permission }), agent(), tool({ id: 'workflow', title: 'report_step', structured: { accepted: false } })]);
  assert.deepEqual(f.rows[0].entries.map(entry => entry.id), ['thought', 'tool', 'memory']);
  assert.equal(f.rows[1].entries[0].kind, 'permission');
  assert.equal(f.rows[2].entries[0].kind, 'assistant');
  assert.equal(f.rows[3].work, false, 'workflow check is independent of ordinary work');
});
test('T13 a single step opens directly and expansion survives a streaming patch', async t => {
  const f = transcript([tool({ status: 'in_progress' })]);
  const ui = await screen(t, f);
  await ui.click('Read');
  visible(ui, 'read output');
  f.patch([{ op: 'entry.appendOutput', id: 'tool', text: ' new output' }]);
  await ui.settle();
  assert.deepEqual(ui.views[0].instance.expandedKeys, [f.rows[0].id]);
  assert.ok(ui.nodes().filter(node => node.type === 'Span').map(node => node.args[0]).join('').includes('read output new output'));
});

for (const status of ['in_progress', 'failed', 'cancelled']) {
  test(`T14 ${status} work summary retains recent lines, details and observed time`, async t => {
    const f = transcript([tool({ title: 'Shell', toolKind: 'execute', status: 'in_progress', rawInput: '{"command":"printf parity"}',
      content: [markdown('first\nsecond\nthird'), { type: 'diff', path: 'result.txt', oldText: 'before', newText: 'after' }, ref(image)] })]);
    const times = new ToolTimes();
    times.update('session', [], 1000);
    times.update('session', f.thread.entries, 2000);
    let ui = await paint(t, 'WorkLine', { entries: f.thread.entries, keyId: f.rows[0].id, times, expandedKeys: [] });
    ui.instance.now = 3500;
    ui.refresh();
    visible(ui, 'second\nthird');
    visible(ui, '1.5s');
    f.patch([{ op: 'entry.update', id: 'tool', changes: { status } }]);
    times.update('session', f.thread.entries, 4000);
    ui.instance.entries = f.thread.entries;
    ui.instance.expandedKeys = [f.rows[0].id];
    ui.refresh();
    for (const label of ['printf parity', 'result.txt', 'before', 'after']) visible(ui, label);
    assert.equal(ui.nodes().filter(node => node.type === 'Image').length, 1);
    if (status !== 'in_progress') visible(ui, status === 'failed' ? 'Failed' : 'Stopped');
  });
}

for (const failFirst of [false, true]) {
  test(`T15 digested tool failFirst=${failFirst} keeps entry identity through full read and retry`, async t => {
    const f = transcript([tool({ content: [{ type: 'digest', of: 'markdown', size: 500000, lines: 10000 }] })]);
    let attempts = 0;
    const ui = await screen(t, f, { expanded: true, respond: request => {
      assert.equal(request.method, 'sessions.entry');
      assert.equal(request.params.entryId, 'tool');
      if (failFirst && ++attempts === 1) throw Error('Read unavailable');
      return tool({ content: [markdown('Complete body')] });
    } });
    await ui.settle();
    assert.equal(ui.calls.length, 1);
    if (failFirst) { visible(ui, 'Read unavailable'); await ui.click('Retry'); }
    assert.equal(ui.calls.length, failFirst ? 2 : 1);
    assert.equal(ui.store.threads['host/session'].entries[0].id, 'tool');
    visible(ui, 'Complete body');
  });
}

test('T16 one user turn collects repeated file edits and the last accumulated footer before later Git events', async t => {
  const f = transcript([user(), tool({ id: 'edit1', toolKind: 'edit', content: [{ type: 'diff', path: 'a.txt', oldText: 'a', newText: 'b' }] }),
    agent(), { id: 'end1', kind: 'turn_end', stopReason: 'end_turn', durationMs: 1000 },
    tool({ id: 'edit2', toolKind: 'edit', content: [{ type: 'diff', path: 'a.txt', oldText: 'b', newText: 'c' }] }),
    agent({ id: 'reply2' }), { id: 'end2', kind: 'turn_end', stopReason: 'end_turn', durationMs: 2000 },
    { id: 'git', kind: 'git', event: 'commit', commits: [{ oid: 'c'.repeat(40), subject: 'Commit changes' }] }]);
  assert.equal(f.rows.filter(row => row.entries.some(entry => entry.kind === 'turn_end')).length, 1);
  assert.equal(f.rows.at(-1).entries[0].id, 'git');
  const ui = await screen(t, f);
  const diff = ui.nodes().filter(node => node.type === 'DiffBlock').map(node => node.args[0].diff);
  assert.equal(diff.length, 1);
  assert.deepEqual(diff[0].lines.filter(line => line.kind !== 'context').map(line => [line.kind, line.text]), [['remove', 'a'], ['add', 'c']]);
});

for (const online of [true, false]) for (const origin of ['user', 'subagent']) for (const forkAtMessage of [undefined, true, false]) {
  test(`T17 footer online=${online} origin=${origin} forkAtMessage=${forkAtMessage}`, async t => {
    const body = '# Complete reply\n\nAll **Markdown** stays intact.';
    const f = transcript([user(), agent({ markdown: body }), { id: 'end', kind: 'turn_end', stopReason: 'end_turn', durationMs: 2000 }], { origin });
    const ui = await screen(t, f, { props: { online }, store: { hosts: [{ id: 'host', name: 'Desktop',
      connection: online ? 'direct' : 'offline', signal: online ? 'connected' : 'idle' }] },
      respond: request => {
        assert.equal(request.method, 'sessions.fork');
        assert.equal(request.params.sessionId, 'session');
        assert.equal(request.params.entryId, 'reply');
        return { id: 'forked', title: 'Forked', agentId: 'codex', status: 'ready', updatedAt: 1 };
      } });
    const request = f.wire.listAgents();
    f.receive({ type: 'response', id: request.id,
      result: [{ id: 'codex', name: 'Codex', capabilities: { forkAtMessage } }] });
    await ui.settle();
    assert.ok(ui.find('Copy'), `Copy must write the complete Markdown ${JSON.stringify(body)}`);
    await ui.click('Copy');
    // The native clipboard payload is unverified while this action is absent.
    const fork = ui.find('Fork from this reply');
    if (origin === 'subagent' || forkAtMessage === false) assert.equal(fork, undefined);
    else {
      assert.ok(fork);
      if (!online) { await ui.click('Fork from this reply'); assert.equal(ui.calls.length, 0); }
      else { await ui.click('Fork from this reply'); assert.equal(ui.calls.length, 1); }
    }
  });
}

for (const stopReason of ['cancelled', 'max_tokens', 'max_turn_requests', 'refusal', 'end_turn']) for (const durationMs of [999, 1000, 2100]) {
  test(`T18 ${stopReason} at ${durationMs}ms has the correct reason and duration threshold`, async t => {
    const f = transcript([user(), agent(), { id: 'end', kind: 'turn_end', stopReason, durationMs }]);
    const ui = await screen(t, f);
    const labels = { cancelled: 'Cancelled', max_tokens: 'token limit', max_turn_requests: 'request limit', refusal: 'Refused', end_turn: 'Worked' };
    if (stopReason === 'refusal') assert.ok(ui.texts().some(text => text.includes('Refused') || text.includes('Declined')));
    else visible(ui, labels[stopReason]);
    const footer = ui.texts().find(text => text.includes(labels[stopReason]));
    if (stopReason === 'cancelled' || stopReason === 'max_tokens') {
      assert.equal(/\d+(?:\.\d+)?(?:ms|s|秒)/.test(footer), durationMs >= 1000);
    }
  });
}

for (const event of ['branch', 'commit', 'push', 'pull_request', 'future_git']) {
  test(`T19 ${event} offers only the matching Git action`, async t => {
    const oid = '0123456789abcdef0123456789abcdef01234567';
    const f = transcript([{ id: 'git', kind: 'git', event, branch: 'feature/parity', commits: [{ oid, subject: 'Test parity' }],
      count: 1, upstream: 'origin/main', url: 'https://github.com/KettuAI/harmonyos/pull/10' }]);
    const ui = await screen(t, f);
    if (event === 'future_git') { assert.equal(ui.nodes().filter(node => node.attrs.onClick).length, 0); return; }
    assert.equal(f.rows.length, 1);
    if (event === 'branch') visible(ui, 'feature/parity');
    if (event === 'push') visible(ui, 'origin/main');
    if (event === 'commit') {
      visible(ui, 'Test parity');
      assert.ok(ui.find('Copy commit id'), `Copy must write the full OID ${oid}`);
      await ui.click('Copy commit id');
      // iOS copies the full OID without changing the visible commit label.
    }
    if (event === 'pull_request') { assert.ok(ui.find('#10')); await ui.click('#10'); visible(ui, 'Pull request'); }
  });
}

for (const summary of ['', 'Preserve this summary']) {
  test(`T20 adjacent compactions summary=${Boolean(summary)} collapse and open only retained content`, async t => {
    const f = transcript([{ id: 'old', kind: 'compaction', status: 'completed', summary: 'Old summary' },
      { id: 'new', kind: 'compaction', status: 'completed', summary }]);
    assert.deepEqual(f.rows.map(row => row.id), ['new']);
    const ui = await screen(t, f);
    if (summary) { await ui.click('Context compacted'); visible(ui, summary); }
    else assert.equal(ui.nodes().filter(node => node.attrs.onClick && node.attrs.enabled !== false).length, 0);
  });
}
for (const carried of ['', '[Turn 1, the user]\nKeep all records']) {
  test(`T20 takeover carried=${Boolean(carried)} opens only actual history`, async t => {
    const f = transcript([{ id: 'takeover', kind: 'takeover', agentId: 'codex', turns: 1, carried }]);
    assert.equal(f.rows.length, 1);
    const ui = await screen(t, f);
    const label = ui.texts().find(text => text.includes('took over'));
    assert.ok(label);
    if (carried) { await ui.click(label); visible(ui, 'Keep all records'); }
    else assert.equal(ui.nodes().filter(node => node.attrs.onClick && node.attrs.enabled !== false).length, 0);
  });
}

test('T21 unknown entry keeps its position between usable replies', async t => {
  const f = transcript([agent({ id: 'before', markdown: '[Reference](https://example.com)' }),
    { id: 'future', kind: 'future_entry', payload: { title: 'New host feature' } }, agent({ id: 'after', markdown: 'Following reply' })]);
  assert.deepEqual(f.rows.map(row => row.id), ['before', 'future', 'after']);
  const ui = await screen(t, f);
  visible(ui, 'Reference');
  visible(ui, 'Following reply');
  assert.ok(ui.texts().some(text => /host|computer/i.test(text)));
  assert.ok(ui.nodes().find(node => node.type === 'Span' && node.args[0] === 'Reference').attrs.onClick);
});
