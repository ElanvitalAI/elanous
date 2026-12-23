import { describe, expect, test } from 'bun:test';
import { closeScope, insideScope, openScope, scopeOf, type RunScope } from './run-scope.js';

const host = ['place', 'invalid'].join('.');
const site = `https://${host}`;
const scope: RunScope = { runId: 'run-1', sites: [site], windows: [{ hwnd: 'window-1', pid: 42, startedAt: 'start-1', title: 'Notepad' }], files: ['/work/report.txt'], expiresAt: 100 };
const check = (action: unknown, run = 'run-1', now = 99) => insideScope(scope, run, action, now);

describe('run scope', () => {
  test('matches exact origin, window instance and file', () => {
    expect(check({ kind: 'site', url: `${site}/page` })).toEqual({ ok: true });
    expect(check({ kind: 'window', window: { hwnd: 'window-1', pid: 42, startedAt: 'start-1', title: '*Notepad' } })).toEqual({ ok: true });
    expect(check({ kind: 'file', path: '/work/report.txt' })).toEqual({ ok: true });
  });
  test('rejects lookalike origins and reopened windows', () => {
    for (const url of [`https://sub.${host}`, `https://${host}:444`, `http://${host}`])
      expect(check({ kind: 'site', url })).toEqual({ ok: false, why: 'This site is outside the approved scope.' });
    expect(check({ kind: 'window', window: { hwnd: 'window-1', pid: 42, startedAt: 'start-2', title: 'Notepad' } })).toEqual({ ok: false, why: 'This window is outside the approved scope.' });
    expect(check({ kind: 'file', path: '/work/../work/report.txt' })).toEqual({ ok: false, why: 'This file is outside the approved scope.' });
  });
  test('refuses risk, unknown actions, missing and expired approvals', () => {
    for (const kind of ['money', 'delete', 'send', 'account']) expect(check({ kind })).toEqual({ ok: false, why: 'This action needs a new approval.' });
    expect(check({ kind: 'payment' })).toEqual({ ok: false, why: 'This action is not understood.' });
    expect(check({ kind: 'site', url: site }, 'run-2')).toEqual({ ok: false, why: 'This approval belongs to a different run.' });
    expect(check({ kind: 'site', url: site }, 'run-1', 100)).toEqual({ ok: false, why: 'This approval has expired.' });
    expect(insideScope(null, 'run-1', {}, 0)).toEqual({ ok: false, why: 'The run scope could not be read.' });
    expect(insideScope(scope, 'run-1', new Proxy({}, { get() { throw Error('unreadable'); } }), 0)).toEqual({ ok: false, why: 'The run scope could not be read.' });
  });
  test('stores a frozen snapshot and closes only that run', () => {
    const sites = [site];
    openScope({ ...scope, sites });
    sites.push(`http://${host}`);
    expect(scopeOf('run-1')?.sites).toEqual([site]);
    expect(scopeOf('run-2')).toBeNull();
    closeScope('run-1');
    expect(scopeOf('run-1')).toBeNull();
  });
});
