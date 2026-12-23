import { expect, test } from 'bun:test';
import { agentTabs, backAction, forwardAction, refuseUnlessAgentTab, reloadAction } from './browser-agent-actions.js';
import type { Cdp } from './browser-agent-actions.js';

test('history navigation uses the requested entry and reloads', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const cdp: Cdp = async (method, params) => {
    calls.push([method, params]);
    return method === 'Page.getNavigationHistory' ? { currentIndex: 1, entries: [{ id: 1, url: 'about:one' }, { id: 2, url: 'about:two' }, { id: 3, url: 'about:three' }] } : {};
  };
  expect(await backAction(cdp)).toEqual({ url: 'about:one' });
  expect(await forwardAction(cdp)).toEqual({ url: 'about:three' });
  expect(await reloadAction(cdp)).toEqual({ url: 'about:two' });
  expect(calls).toEqual([['Page.getNavigationHistory', undefined], ['Page.navigateToHistoryEntry', { entryId: 1 }], ['Page.getNavigationHistory', undefined], ['Page.navigateToHistoryEntry', { entryId: 3 }], ['Page.getNavigationHistory', undefined], ['Page.reload', undefined]]);
});

test('empty and unreadable history fail without navigating', async () => {
  const cdp: Cdp = async () => ({ currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] });
  await expect(backAction(cdp)).rejects.toThrow('No previous page');
  await expect(forwardAction(cdp)).rejects.toThrow('No next page');
  await expect(reloadAction(async () => ({}))).rejects.toThrow('Could not read navigation history');
  await expect(backAction(async () => { throw new Error('disconnected'); })).rejects.toThrow('disconnected');
});

test('only agent tabs pass the ownership check', () => {
  const tabs = [{ id: 'a', space: 'agent', url: 'about:blank', title: 'Agent' }, { id: 'h', space: 'human', url: 'about:blank', title: 'Person' }];
  expect(agentTabs(tabs)).toEqual([{ id: 'a', space: 'agent', url: 'about:blank', title: 'Agent' }]);
  expect(() => refuseUnlessAgentTab(tabs, 'a')).not.toThrow();
  expect(() => refuseUnlessAgentTab(tabs, 'h')).toThrow('person');
  expect(() => refuseUnlessAgentTab(tabs, 'missing')).toThrow('Tab not found');
  const members = [{ id: 'm', space: 'member:person', url: 'about:blank', title: 'Member' }, { id: 'extra', space: 'member:~1-agent', url: 'about:blank', title: 'Extra' }, { id: 'unknown', space: 'other', url: '', title: '' }];
  expect(agentTabs(members).map((tab) => tab.id)).toEqual(['m', 'extra']);
  expect(() => refuseUnlessAgentTab(members, 'extra')).not.toThrow();
  expect(() => refuseUnlessAgentTab(members, 'unknown')).toThrow();
});
