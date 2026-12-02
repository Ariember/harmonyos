import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizedBotTargets,
  botActiveChannels,
  botChannelBadgeLabel,
  botChannelDescription,
  botChannelTitle,
  botHomePriority,
  botManagedProjectsSummary,
  botPermissionCapInfo,
  botProjectBasename,
  botSortTimestamp,
  derivedBotTaskTitle,
  formatBotHowToAsk,
  isBotSessionDetachEligible,
  normalizeBotProjectPath,
  sanitizeBotHandleInput,
  slugifyBotHandle,
  sortBotsHomeOrder,
  standardBotLimits,
  standardPermissionScope,
} from '../main/ets/model/BotModels.ts';

const makeBot = (overrides = {}) => ({
  hostId: 'h1',
  id: 'bot-1',
  name: 'Atlas',
  handle: 'atlas',
  description: 'Release bot',
  avatar: { kind: 'preset', preset: 'fox', palette: 'amber' },
  agentId: 'codex',
  targets: [],
  scope: standardPermissionScope(),
  limits: standardBotLimits(),
  channels: {},
  paused: false,
  status: 'idle',
  activeCount: 0,
  needsYouCount: 0,
  todayCount: 0,
  createdAt: 1000,
  updatedAt: 2000,
  ...overrides,
});

test('sortBotsHomeOrder ranks needs_you before active before quiet, and idle paused last', () => {
  const quiet = makeBot({ id: 'quiet', name: 'Quiet', updatedAt: 5000 });
  const running = makeBot({ id: 'running', name: 'Running', status: 'running', activeCount: 1, updatedAt: 3000 });
  const needs = makeBot({ id: 'needs', name: 'Needs', status: 'needs_you', needsYouCount: 2, updatedAt: 1000 });
  const paused = makeBot({ id: 'paused', name: 'Paused', paused: true, status: 'idle', needsYouCount: 0, activeCount: 0, updatedAt: 9999 });
  const ordered = sortBotsHomeOrder([quiet, paused, running, needs]);
  assert.deepEqual(ordered.map(b => b.id), ['needs', 'running', 'quiet', 'paused']);
  assert.equal(botHomePriority(needs), 0);
  assert.equal(botHomePriority(running), 1);
  assert.equal(botHomePriority(quiet), 2);
  assert.equal(botHomePriority(paused), 3);
  assert.equal(botSortTimestamp(makeBot({ updatedAt: 2000, lastActivityAt: 8000 })), 8000);
});

test('channel localization, active channel matching, and how-to-ask formatting', () => {
  const feishu = {
    hostId: 'h1',
    channelKey: 'feishu',
    pluginId: 'feishu',
    pluginTitle: 'Feishu',
    channelId: 'feishu',
    title: { en: 'Feishu', zh: '飞书' },
    description: { en: 'Team chat', zh: '团队聊天' },
    shortLabel: 'FS',
    howToAsk: '@{handle} <message>',
    status: 'connected',
    configured: true,
    enabled: true,
    config: { enabled: true, ownerIds: [], allowGroupMention: true, allowedChatIds: [], defaultBotId: 'bot-a' },
  };
  const telegram = {
    hostId: 'h1',
    channelKey: 'telegram',
    pluginId: 'telegram',
    pluginTitle: 'Telegram',
    channelId: 'telegram',
    shortLabel: 'TG',
    status: 'disconnected',
    configured: true,
    enabled: false,
    config: { enabled: false, ownerIds: [], allowGroupMention: false, allowedChatIds: [], defaultBotId: 'bot-a' },
  };
  const slack = {
    hostId: 'h1',
    channelKey: 'slack',
    pluginId: 'slack',
    pluginTitle: 'Slack',
    channelId: 'slack',
    shortLabel: 'Slack',
    status: 'connected',
    configured: true,
    enabled: true,
    config: { enabled: true, ownerIds: [], allowGroupMention: true, allowedChatIds: [], defaultBotId: 'bot-b' },
  };

  assert.equal(botChannelTitle(feishu, 'zh-CN'), '飞书');
  assert.equal(botChannelTitle(feishu, 'en'), 'Feishu');
  assert.equal(botChannelDescription(feishu, 'zh-CN'), '团队聊天');
  assert.equal(botChannelBadgeLabel(feishu, 'en'), 'FS');
  assert.equal(formatBotHowToAsk('@{{handle}} <message>', 'atlas'), '@atlas <message>');

  const bot = makeBot({
    id: 'bot-a',
    handle: 'atlas',
    channels: {
      feishu: { enabled: true, replyMode: 'reply' },
      telegram: { enabled: false, replyMode: 'reply' },
    },
  });
  const active = botActiveChannels(bot, [feishu, telegram, slack]);
  assert.deepEqual(active.map(c => c.channelKey), ['feishu']);
});

test('path normalization handles Windows backslashes, drive casing, and POSIX paths', () => {
  assert.equal(normalizeBotProjectPath('E:\\Code\\Kettu\\', 'win32'), 'e:\\code\\kettu');
  assert.equal(normalizeBotProjectPath('e:/code/kettu/', 'win32'), 'e:\\code\\kettu');
  assert.equal(normalizeBotProjectPath('/Users/alice/app///', 'darwin'), '/Users/alice/app');
  assert.equal(normalizeBotProjectPath('/', 'linux'), '/');
  assert.equal(botProjectBasename('E:\\code\\kettu\\', 'win32'), 'kettu');
  assert.equal(botProjectBasename('/Users/alice/my-repo', 'darwin'), 'my-repo');
});

test('authorizedBotTargets restricts to authorized hosts/projects and falls back when unrestricted', () => {
  const discovered = [
    {
      hostId: null,
      name: 'Workstation',
      platform: 'win32',
      online: true,
      isSelf: true,
      projects: [
        { name: 'Kettu', path: 'E:\\code\\kettu' },
        { name: 'Docs', path: 'E:\\code\\docs' },
      ],
      agents: [{ id: 'codex', name: 'Codex', ready: true, mcp: true }],
    },
    {
      hostId: 'remote-1',
      name: 'Mac Mini',
      platform: 'darwin',
      online: false,
      isSelf: false,
      projects: [{ name: 'iOS', path: '/Users/dev/ios' }],
      agents: [{ id: 'claude', name: 'Claude', ready: true, mcp: true }],
    },
  ];

  // Unrestricted bot => all projects across all discovered hosts
  const openBot = makeBot({ targets: [] });
  const openTargets = authorizedBotTargets(openBot, discovered, 'h1');
  assert.equal(openTargets.length, 2);
  assert.equal(openTargets[0].projects.length, 2);
  assert.equal(openTargets[1].projects.length, 1);

  // Scoped authorizedHosts => only matching host/path pairs, normalizing Windows separators & case
  const scopedBot = makeBot({
    authorizedHosts: [
      { hostId: null, projectMode: 'selected_projects', projects: [{ path: 'e:/code/kettu/', name: 'Kettu' }] },
    ],
  });
  const scopedTargets = authorizedBotTargets(scopedBot, discovered, 'h1');
  assert.equal(scopedTargets.length, 1);
  assert.equal(scopedTargets[0].isSelf, true);
  assert.deepEqual(scopedTargets[0].projects.map(p => p.name), ['Kettu']);
});

test('derivedBotTaskTitle, permission cap info, detach eligibility, handle slugging, and managed summary', () => {
  assert.equal(derivedBotTaskTitle('', '   \n  Fix login redirect\nMore details here'), 'Fix login redirect');
  assert.equal(derivedBotTaskTitle('Explicit title', 'Ignored prompt'), 'Explicit title');
  const clipped = derivedBotTaskTitle('', 'A'.repeat(90), 60);
  assert.ok(clipped.length <= 60 && clipped.endsWith('...'));

  const readCap = botPermissionCapInfo(makeBot({ scope: { level: 'read', web: false } }));
  assert.equal(readCap.canEditFiles, false);
  assert.equal(readCap.canRunCommands, false);
  assert.equal(readCap.canDispatch, true);

  const pausedCap = botPermissionCapInfo(makeBot({ paused: true }));
  assert.equal(pausedCap.canDispatch, false);
  assert.equal(pausedCap.dispatchBlocker?.kind, 'paused');

  const limitCap = botPermissionCapInfo(makeBot({ todayCount: 20, limits: { ...standardBotLimits(), maxDaily: 20 } }));
  assert.equal(limitCap.isDailyLimitReached, true);
  assert.equal(limitCap.canDispatch, false);
  assert.equal(limitCap.dispatchBlocker?.kind, 'daily_limit_reached');

  assert.equal(isBotSessionDetachEligible('s1', null, 'h1', { origin: 'bot_work' }), true);
  assert.equal(isBotSessionDetachEligible('s1', 'remote-2', 'h1', { origin: 'bot_work' }), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', { origin: 'bot_main' }), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', undefined, 12345), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', undefined, undefined), true);

  assert.equal(slugifyBotHandle('Release Bot #1!'), 'release-bot-1');
  assert.equal(sanitizeBotHandleInput('@My_Bot!! 2'), 'my_bot2');

  assert.equal(botManagedProjectsSummary(makeBot(), 'Desk', 'All projects').projectsText, 'All projects');
  assert.equal(
    botManagedProjectsSummary(
      makeBot({
        targets: [
          { projectPath: '/a/one', projectName: 'One' },
          { projectPath: '/a/two', projectName: 'Two' },
          { projectPath: '/a/three', projectName: 'Three' },
          { projectPath: '/a/four', projectName: 'Four' },
        ],
      }),
      'Desk',
      'All projects',
    ).projectsText,
    'One, Two, Three +1',
  );
});
