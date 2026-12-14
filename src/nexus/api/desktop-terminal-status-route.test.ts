import { expect, test } from 'bun:test';
import { handleDesktopTerminalStatus } from './desktop-terminal-status-route';

test('terminal status lists only desktop pane shells (split-…), once each, with alive and last output', async () => {
  const list = () => [
    { terminalId: 'split-a', isAlive: true, lastOutputAt: 1000 },
    { terminalId: 'term-tab-1', isAlive: true, lastOutputAt: 2000 },
    { terminalId: 'split-b', isAlive: false, lastOutputAt: 500 },
    { terminalId: 'split-a', isAlive: true, lastOutputAt: 900 },
  ];
  const res = await handleDesktopTerminalStatus(new Request('http://localhost/v1/desktop/terminal-status'), { authorize: () => true, list });
  expect(await res.json()).toEqual({ terminals: [
    { terminalId: 'split-a', alive: true, lastOutputAt: 1000 },
    { terminalId: 'split-b', alive: false, lastOutputAt: 500 },
  ] });
  expect((await handleDesktopTerminalStatus(new Request('http://localhost/x'), { authorize: () => false, list })).status).toBe(401);
});
