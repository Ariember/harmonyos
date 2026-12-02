import { entryId } from './requests-fixture.mjs';

// Wire fields follow iOS KettuKit ThreadEntry, ThreadRequests and SessionMcp.
export const requests = {
  device: { kind: 'device_access', deviceId: 'device-1', deviceName: 'Fixture tablet', expiresAt: 4102444800000 },
  project: { kind: 'project_mcp', servers: [{ name: 'Fixture MCP', target: 'https://fixture.example/mcp' }] },
  hooks: { kind: 'project_hooks', hooks: [{ event: 'SessionStart', target: 'node hooks/start.mjs' }] },
  mcp: { kind: 'mcp_change', action: 'add', server: { serverId: 'mcp-1', name: 'fixture', title: 'Fixture MCP',
    type: 'http', transport: 'streamable-http', target: 'https://fixture.example/mcp', values: [] },
    items: [], expiresAt: 4102444800000 },
  settings: { kind: 'settings_change', asked: true, expiresAt: 4102444800000, items: [{
    id: 'appearance.color-mode', place: 'Appearance', name: 'Color mode', section: 'appearance', row: 'color-mode',
    from: { value: 'light', text: 'Light' }, to: { value: 'dark', text: 'Dark' }, warning: 'Changes every window',
  }] },
  surface: { kind: 'surface_access', surface: 'terminal', targetId: 'terminal-1', targetName: 'Build output',
    readOnly: false, rename: 'Agent build', expiresAt: 4102444800000 },
  origin: { kind: 'browser_origin', origin: 'https://fixture.example', expiresAt: 4102444800000 },
  app: { kind: 'computer_app', appName: 'Fixture Editor', expiresAt: 4102444800000 },
  setup: { kind: 'computer_setup', steps: ['enable', 'accessibility', 'screen-recording'], done: [] },
  memory: { kind: 'memory', layer: 'global', action: 'remember', title: 'Test preference', status: 'proposed',
    draft: { title: 'Test preference', description: 'Preferred test command', body: 'Use node --test' } },
  control: { kind: 'control_ask', surface: 'browser', step: 'sign_in', target: 'Fixture login', reason: 'Authenticate the test account' },
  report: { kind: 'problem_report', title: 'Fixture connection problem', details: 'The test host refused a request', error: 'fixture_error' },
  publish: { kind: 'market_publish', action: 'publish', item: { name: 'Fixture workflow', slug: 'fixture-workflow', kind: 'workflow', description: 'Run tests' },
    version: '1.0.0', installs: 0, visibility: 'private', notes: 'Initial version', adds: [], runs: [], folder: '/fixture',
    files: [{ path: 'workflow.md', size: 18 }], bytes: 18, publisher: { suggested: 'fixture-author' } },
};

export function request(name, changes = {}) {
  return { id: entryId, at: 1, ...structuredClone(requests[name]), ...changes };
}
