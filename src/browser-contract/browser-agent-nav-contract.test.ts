import { expect, test } from 'bun:test';
import { BrowserContract, CONTRACT_ACTIONS, parseContractPolicy } from './contract.js';

test('desktop contract exposes the agent navigation tools', () => {
  const policy = parseContractPolicy();
  const desktop = policy.bodies.desktop;
  expect(desktop?.kind).toBe('tools');
  if (!desktop || desktop.kind !== 'tools') throw new Error('Desktop tools unavailable');
  expect(desktop.actions.tabs).toBe('desktop_browser_tabs');
  expect(desktop.actions.back).toBe('desktop_browser_back');
  expect(desktop.actions.forward).toBe('desktop_browser_forward');
  expect(desktop.actions.reload).toBe('desktop_browser_reload');
  for (const action of ['back', 'forward', 'reload'] as const) {
    expect(CONTRACT_ACTIONS).toContain(action);
    expect(policy.pageActions).toContain(action);
  }
});

test('the desktop browser needs no extension pairing: open and snapshot still reach it', async () => {
  const calls: string[] = [];
  const contract = new BrowserContract(parseContractPolicy(), {
    present: body => body === 'desktop',
    runTool: async tool => { calls.push(tool); return { ok: true, open: true, url: 'about:blank', tabId: 1, output: 'ok' }; },
    visitDriver: async () => null, shotPath: () => '', configDir: () => null, now: () => 1,
  });
  expect(await contract.act({ action: 'open', body: 'desktop', args: { url: 'about:blank' } })).toMatchObject({ ok: true, body: 'desktop' });
  expect(await contract.act({ action: 'snapshot', body: 'desktop', args: {} })).toMatchObject({ ok: true, body: 'desktop' });
  expect(calls).toEqual(['desktop_browser_open', 'desktop_browser_snapshot']);
});
