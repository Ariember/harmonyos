import test from 'node:test';
import assert from 'node:assert/strict';
import { selectQuestionChoice, writeQuestionText } from '../../../kettu_kit/src/main/ets/index.ts';
import { setup, card, permission, question, form, options, choices, entryId, requestId, sessionId,
  strings, palette, device, visible, control, change, click, rpc } from './parity/requests-fixture.mjs';

for (const option of options) {
  for (const online of [true, false]) {
    for (const submitting of [true, false]) {
      test(`Q01 ${option.kind}, online=${online}, submitting=${submitting}`, async t => {
        const f = setup(t, [permission()]);
        const ui = await card(f, { online });
        const component = ui.nodes().find(node => node.type === 'ApprovalCard').instance;
        component.note = 'Run only the fixture';
        component.submitting = submitting;
        ui.refresh();
        assert.equal(ui.find(option.name).attrs.enabled, online && !submitting);
        await click(ui, option.name);
        if (online && !submitting) rpc(f, 'permissions.respond', {
          sessionId, requestId, optionId: option.id, note: 'Run only the fixture',
        });
        else assert.equal(f.calls.length, 0);
      });
    }
  }
}

for (const result of [
  { value: 'withdrawn', label: 'Withdrawn', color: palette.ink2 },
  { value: 'cancelled', label: 'Cancelled', color: palette.ink2 },
  { value: { optionId: 'deny', kind: 'reject_once', name: 'Denied', note: 'Unsafe command', device }, label: 'Denied', color: palette.danger },
  { value: { optionId: 'once', kind: 'allow_once', name: 'Allowed once', note: 'Fixture only', device }, label: 'Allowed once', color: palette.success },
]) {
  test(`Q02 permission result ${result.label} retains outcome, semantic color and answer details`, async t => {
    const f = setup(t, [permission({}, { permissionResult: result.value })]);
    const ui = await card(f);
    visible(ui, result.label);
    assert.equal(ui.find(result.label).attrs.fontColor, result.color);
    assert.equal(ui.find('Allow once'), undefined);
    if (typeof result.value === 'object') {
      visible(ui, result.value.note);
      visible(ui, device.name);
    }
  });
}

for (const multiSelect of [false, true]) {
  for (const order of ['choice then text', 'text then choice', 'deselect']) {
    test(`Q03 ${order}, multiSelect=${multiSelect}, sends actual question draft`, async t => {
      const f = setup(t, [permission({ questions: [question({ multiSelect })] })]);
      const ui = await card(f);
      if (order === 'choice then text') {
        await click(ui, 'A');
        change(ui, 'TextInput', 'Custom region');
      } else if (order === 'text then choice') {
        change(ui, 'TextInput', 'Custom region');
        await click(ui, 'B');
      } else {
        await click(ui, 'A');
        await click(ui, 'A');
      }
      await click(ui, order === 'deselect' ? 'Skip' : 'Submit');
      const expected = order === 'deselect' ? [] : [{ question: 0,
        choices: order === 'choice then text' ? (multiSelect ? [0] : []) : [1],
        text: order === 'choice then text' || multiSelect ? 'Custom region' : undefined,
      }];
      rpc(f, 'permissions.respond', { sessionId, requestId, answers: expected });
    });
  }
}

test('Q03 recommended suffix becomes an independent recommendation mark', async t => {
  const f = setup(t, [permission({ questions: [question({ options: [{ label: 'A (Recommended)', description: 'Fast' }] })] })]);
  const ui = await card(f);
  assert.ok(ui.find('A'));
  assert.ok(ui.find('Recommended'));
  await click(ui, 'A');
  await click(ui, 'Submit');
  rpc(f, 'permissions.respond', { sessionId, requestId, answers: [{ question: 0, choices: [0], text: undefined }] });
});

test('Q03 question model independently preserves single/multi-select exclusivity', () => {
  for (const multi of [false, true]) {
    const picked = selectQuestionChoice({ question: 2, choices: [], text: 'custom' }, 1, multi);
    assert.deepEqual(picked, { question: 2, choices: [1], text: multi ? 'custom' : undefined });
    assert.deepEqual(writeQuestionText(picked, 'changed', multi), {
      question: 2, choices: multi ? [1] : [], text: 'changed',
    });
    assert.deepEqual(selectQuestionChoice(picked, 1, multi).choices, []);
  }
});

test('Q04 question transport preserves answered zero-based indexes with a skipped middle question', async t => {
  const f = setup(t, [permission({ questions: [0, 1, 2].map(index => question({ header: `Header ${index}`, question: `Question ${index}` })) })]);
  await f.store.submitQuestion(f.id, requestId, [
    { question: 0, choices: [], text: 'First answer' }, { question: 2, choices: [], text: 'Third answer' },
  ]);
  rpc(f, 'permissions.respond', { sessionId, requestId, answers: [
    { question: 0, choices: [], text: 'First answer' }, { question: 2, choices: [], text: 'Third answer' },
  ] });
});

test('Q04 headers, step navigation, per-question skip and final summary', async t => {
  const f = setup(t, [permission({ questions: [0, 1, 2].map(index => question({ header: `Header ${index}`, question: `Question ${index}` })) })]);
  const ui = await card(f);
  visible(ui, 'Header 0');
  change(ui, 'TextInput', 'First answer');
  await click(ui, 'Next');
  visible(ui, 'Header 1');
  await click(ui, 'Skip');
  visible(ui, 'Header 2');
  change(ui, 'TextInput', 'Third answer');
  await click(ui, 'Header 0');
  assert.equal(control(ui, 'TextInput').args[0].text, 'First answer');
  await click(ui, 'Header 2');
  assert.equal(control(ui, 'TextInput').args[0].text, 'Third answer');
  await click(ui, 'Submit 2 answers');
  rpc(f, 'permissions.respond', { sessionId, requestId, answers: [
    { question: 0, choices: [], text: 'First answer' }, { question: 2, choices: [], text: 'Third answer' },
  ] });
  f.patch([{ op: 'entry.update', id: entryId, changes: { permission: null, permissionResult: {
    optionId: 'answer', kind: 'allow_once', questions: [
      { question: 'Question 0', answered: true, answer: 'First answer' },
      { question: 'Question 1', answered: false },
      { question: 'Question 2', answered: true, answer: 'Third answer' },
    ],
  } } }]);
  const settled = await card(f);
  visible(settled, 'Answered 2/3');
  await click(settled, 'Show answers');
  for (const value of ['First answer', 'Skipped', 'Third answer']) visible(settled, value);
});

test('Q05 secret input is masked and a host answered receipt never echoes its body', async t => {
  const f = setup(t, [permission({ questions: [question({ secret: true, options: [] })] })]);
  const ui = await card(f);
  assert.equal(control(ui, 'TextInput').attrs.type, 'Password');
  change(ui, 'TextInput', 'fixture-secret-do-not-echo');
  await click(ui, 'Submit');
  rpc(f, 'permissions.respond', { sessionId, requestId, answers: [{ question: 0, choices: [], text: 'fixture-secret-do-not-echo' }] });
  f.patch([{ op: 'entry.update', id: entryId, changes: { permission: null, permissionResult: {
    optionId: 'answer', kind: 'allow_once', questions: [{ question: 'Choose a region', answered: true }],
  } } }]);
  const settled = await card(f);
  visible(settled, strings.questionSubmitted);
  assert.equal(settled.texts().some(text => text.includes('fixture-secret-do-not-echo')), false);
  assert.equal(settled.nodes().some(node => node.type === 'TextInput'), false);
});

for (const previous of [undefined, '# Previous plan\nKeep old database']) {
  for (const feedback of [false, true]) {
    test(`Q06 plan version=2, previous=${!!previous}, feedback=${feedback}`, async t => {
      const planOptions = [
        { id: 'exit-plan-default', name: 'Ask before edits', kind: 'allow_once' },
        { id: 'exit-plan-auto', name: 'Auto', kind: 'allow_once', preferred: true },
        { id: 'feedback', name: 'Keep planning', kind: 'reject_once', note: true },
      ];
      const f = setup(t, [permission({ plan: { markdown: '# Current plan\nUse new database', previous }, options: planOptions }, { planVersion: 2 })]);
      const ui = await card(f);
      visible(ui, 'Plan 2');
      visible(ui, 'Current plan');
      visible(ui, 'Use new database');
      if (previous) {
        await click(ui, 'Changes');
        visible(ui, 'Keep old database');
        visible(ui, 'Use new database');
        await click(ui, 'Plan');
        assert.equal(ui.find('Keep old database'), undefined);
      } else assert.equal(ui.find('Changes'), undefined);
      visible(ui, 'Auto');
      visible(ui, 'Ask before edits');
      if (feedback) change(ui, 'TextInput', 'Keep the old database');
      await click(ui, feedback ? 'Send feedback' : 'Approve plan');
      rpc(f, 'permissions.respond', { sessionId, requestId, optionId: feedback ? 'feedback' : 'exit-plan-auto',
        ...(feedback ? { note: 'Keep the old database' } : {}) });
    });
  }
}

for (const [type, defaultValue] of [['text', 'us'], ['number', 3], ['boolean', true], ['choice', 'value-1'], ['choices', ['value-0']]]) {
  test(`Q07 ${type} default survives form rendering and typed values submission`, async t => {
    const f = setup(t, [form([{ key: 'field', title: 'Deployment value', type, choices, default: defaultValue, required: true }])]);
    const ui = await card(f);
    visible(ui, 'Fixture MCP');
    visible(ui, 'Configure deployment');
    visible(ui, 'Deployment value');
    await click(ui, 'Submit');
    rpc(f, 'permissions.respond', { sessionId, requestId, values: { field: defaultValue } });
  });
}

for (const url of ['https://fixture.example/login', 'http://fixture.example/login', 'file:///private/token', 'javascript:alert(1)']) {
  for (const accept of [true, false]) {
    test(`Q08 MCP URL ${url.split(':')[0]}, accept=${accept}`, async t => {
      const f = setup(t, [permission({ elicitation: { kind: 'url', server: 'Fixture MCP', message: 'Sign in to continue', url } })]);
      const ui = await card(f);
      visible(ui, 'Fixture MCP');
      visible(ui, 'Sign in to continue');
      visible(ui, url);
      if (accept && !url.startsWith('http')) {
        await click(ui, `Open ${url}`);
        assert.equal(f.calls.length, 0);
        assert.deepEqual(ui.links, []);
      } else {
        await click(ui, accept ? 'Open fixture.example' : 'Decline');
        rpc(f, 'permissions.respond', { sessionId, requestId, optionId: accept ? 'once' : 'deny' });
        assert.deepEqual(ui.links, accept ? [url] : []);
      }
    });
  }
}

test('Q09 one future field makes the whole MCP form use ordinary permission choices', async t => {
  const f = setup(t, [form([{ key: 'known', title: 'Known', type: 'text' }, { key: 'future', title: 'Future', type: 'future' }])]);
  const ui = await card(f);
  assert.equal(ui.find('Known'), undefined);
  assert.equal(ui.find('Future'), undefined);
  await click(ui, 'Allow once');
  rpc(f, 'permissions.respond', { sessionId, requestId, optionId: 'once' });
});

for (const kind of ['form', 'url']) {
  for (const allow of [true, false]) {
    test(`Q10 settled MCP ${kind}, allow=${allow}, exposes server and recorded values`, async t => {
      const raw = permission({}, { status: 'completed', elicitation: { kind, server: 'Fixture MCP', ...(kind === 'url' ? { url: 'https://fixture.example/login' } : {}) },
        permissionResult: { optionId: allow ? 'once' : 'deny', kind: allow ? 'allow_once' : 'reject_once',
          fields: kind === 'form' ? [{ title: 'Region', value: 'Singapore' }] : undefined } });
      const ui = await card(setup(t, [raw]));
      visible(ui, 'Fixture MCP');
      visible(ui, allow ? (kind === 'form' ? 'Submitted' : 'Opened') : 'Declined');
      if (kind === 'form') { await click(ui, 'Show values'); visible(ui, 'Region'); visible(ui, 'Singapore'); }
      else if (allow) visible(ui, 'fixture.example');
    });
  }
}

async function checkField(t, field, input, expected, error) {
  const f = setup(t, [form([{ key: 'field', title: 'Deployment value', ...field }])]);
  const ui = await card(f);
  visible(ui, 'Deployment value');
  if (input !== undefined) change(ui, 'TextInput', input);
  await click(ui, 'Submit');
  if (error) {
    assert.equal(f.calls.length, 0);
    visible(ui, error);
    assert.equal(control(ui, 'TextInput').args[0].text, input);
  } else rpc(f, 'permissions.respond', { sessionId, requestId, values: expected });
}

for (const [input, error] of [['', 'Required'], ['a', 'At least 2 characters'], ['ab', undefined], ['abcd', undefined], ['abcde', 'At most 4 characters']]) {
  test(`F01 text length ${input.length}`, t => checkField(t, { type: 'text', required: true, minLength: 2, maxLength: 4 }, input, { field: input }, error));
}
for (const [format, input, error] of [
  ['email', 'reader@example.com', undefined], ['email', 'reader@', 'Not an email address'],
  ['uri', 'https://example.com', undefined], ['uri', 'http://example.com', undefined],
  ['uri', 'file:///tmp/a', 'Not a web address'], ['uri', 'javascript:alert(1)', 'Not a web address'],
]) test(`F02 ${format} ${input}`, t => checkField(t, { type: 'text', format, required: true }, input, { field: input }, error));

for (const [format, value] of [['date', '2026-12-02'], ['date-time', '2026-12-02T12:30:00Z']]) {
  test(`F02 ${format} uses a date control and submits its selected ISO value`, async t => {
    const f = setup(t, [form([{ key: 'when', title: 'When', type: 'text', format, default: value }])]);
    const ui = await card(f);
    visible(ui, 'When');
    assert.ok(ui.nodes().some(node => node.type.includes('DatePicker')), 'Date formats need the date picker');
    await click(ui, 'Submit');
    rpc(f, 'permissions.respond', { sessionId, requestId, values: { when: value } });
  });
}

for (const [input, error] of [['0', 'At least 1'], ['1', undefined], ['1.5', 'Not a whole number'], ['8', undefined], ['9', 'At most 8'], ['NaN', 'Not a whole number']]) {
  test(`F03 integer input ${input}`, t => checkField(t, { type: 'number', required: true, integer: true, minimum: 1, maximum: 8 }, input, { field: Number(input) }, error));
}
for (const value of [undefined, false, true]) {
  test(`F04 boolean default ${String(value)} is sent as boolean`, async t => {
    const f = setup(t, [form([{ key: 'flag', title: 'Flag', type: 'boolean', ...(value === undefined ? {} : { default: value }) }])]);
    const ui = await card(f);
    visible(ui, 'Flag');
    await click(ui, 'Submit');
    rpc(f, 'permissions.respond', { sessionId, requestId, values: { flag: value ?? false } });
  });
}
for (const count of [3, 4]) {
  for (const value of [undefined, 'value-1']) {
    test(`F05 ${count} choices, default=${value ?? 'empty'}`, async t => {
      const f = setup(t, [form([{ key: 'region', title: 'Region', type: 'choice', required: true, choices: choices.slice(0, count), default: value }])]);
      const ui = await card(f);
      visible(ui, 'Region');
      if (count === 3) for (const choice of choices.slice(0, 3)) visible(ui, choice.label);
      else assert.ok(ui.nodes().some(node => node.type === 'Select' || node.attrs.bindMenu), 'Four choices need a menu');
      await click(ui, 'Submit');
      if (value === undefined) { assert.equal(f.calls.length, 0); visible(ui, 'Required'); }
      else rpc(f, 'permissions.respond', { sessionId, requestId, values: { region: value } });
    });
  }
}
for (const count of [0, 1, 2, 3]) {
  test(`F06 select ${count} items with required/minItems=1/maxItems=2`, async t => {
    const f = setup(t, [form([{ key: 'regions', title: 'Regions', type: 'choices', required: true, minItems: 1, maxItems: 2, choices }])]);
    const ui = await card(f);
    visible(ui, 'Regions');
    await click(ui, 'Choose');
    for (const choice of choices.slice(0, count)) await click(ui, choice.label);
    await click(ui, 'Submit');
    if (count === 0 || count === 3) {
      assert.equal(f.calls.length, 0);
      visible(ui, count === 0 ? 'Required' : 'Pick at most 2 items');
    } else rpc(f, 'permissions.respond', { sessionId, requestId, values: { regions: choices.slice(0, count).map(choice => choice.value) } });
  });
}
for (const type of ['text', 'number', 'choice', 'choices']) {
  test(`F07 optional empty ${type} is omitted while false boolean is retained`, async t => {
    const f = setup(t, [form([{ key: 'empty', title: 'Optional field', type, required: false, choices }, { key: 'flag', title: 'Flag', type: 'boolean' }])]);
    const ui = await card(f);
    visible(ui, 'Optional field');
    await click(ui, 'Submit');
    rpc(f, 'permissions.respond', { sessionId, requestId, values: { flag: false } });
  });
}
