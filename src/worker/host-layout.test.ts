// HOST-LAYOUT-YAML — the host layout resolver: one policy section decides every non-HQ host work path.
import { describe, expect, test } from 'bun:test';
import { hostPath, hostPathAbsolute, hostPathShell, loadHostLayout, parseHostLayout, resolveHostPath, resolveHostRef } from './host-layout.js';

const doc = (current: Record<string, string> = {}) => ({ host_layout: {
  root: '~/el', current,
  dirs: { repo: 'repo', universes: 'universes', work: 'work/<owner>/<id>', worktrees: 'worktrees/<owner>/<id>', evidence: 'evidence/<owner>/<id>',
    outbox: 'outbox', cache: 'cache/<id>', hq: 'hq/<id>', tmp: 'tmp/<owner>', quarantine: '_quarantine/<id>' },
} });
const layout = (current: Record<string, string> = {}) => { const r = parseHostLayout(doc(current)); if (!r.layout) throw new Error(r.errors.join('; ')); return r.layout; };

describe('host layout resolver', () => {
  test('kinds resolve under the single root', () => {
    const l = layout();
    expect(hostPath('repo', {}, l)).toBe('~/el/repo');
    expect(hostPath('work', { owner: 'HAND-11', id: 'pr45071' }, l)).toBe('~/el/work/HAND-11/pr45071');
    expect(hostPath('evidence', { owner: 'OP' }, l)).toBe('~/el/evidence/OP');
    expect(hostPath('quarantine', { id: '2026-12-11' }, l)).toBe('~/el/_quarantine/2026-12-11');
  });
  test('a current row keeps a sub-tree at its old place (longest prefix wins)', () => {
    const l = layout({ work: '~/w-all', 'work/fleet': '~/fleet-old', 'hq/state': '~/.hq-old', _quarantine: '~/q-old' });
    expect(hostPath('quarantine', { id: 'd1' }, l)).toBe('~/q-old/d1');
    expect(resolveHostPath('work', { owner: 'fleet', id: 'b1' }, l)).toEqual({ kind: 'work', owner: 'fleet', id: 'b1', path: '~/fleet-old/b1', source: 'current' });
    expect(hostPath('work', { owner: 'TF', id: 'x' }, l)).toBe('~/w-all/TF/x');
    expect(hostPath('hq', { id: 'state' }, l)).toBe('~/.hq-old');
    expect(resolveHostPath('hq', { id: 'mirror' }, l).source).toBe('layout');
  });
  test('refusals: unknown kind · path separators · missing middle placeholder · stray owner', () => {
    const l = layout();
    expect(() => resolveHostPath('home', {}, l)).toThrow(/unknown kind/);
    expect(() => hostPath('work', { owner: '../x' }, l)).toThrow(/owner/);
    expect(() => hostPath('work', { owner: 'a/b' }, l)).toThrow(/owner/);
    expect(() => hostPath('work', { id: 'pr1' }, l)).toThrow(/in order/);
    expect(() => hostPath('repo', { owner: 'OP' }, l)).toThrow(/no owner/);
  });
  test('a bad policy lists every bad key', () => {
    const r = parseHostLayout({ host_layout: { root: '/abs', dirs: { repo: '../x', bogus: 'y' }, current: { repo: '/abs' } } });
    expect(r.layout).toBeNull();
    expect(r.errors).toContain('host_layout.root: a ~/ path without ..');
    expect(r.errors.some((e) => e.startsWith('host_layout.dirs.repo'))).toBe(true);
    expect(r.errors.some((e) => e.startsWith('host_layout.dirs.bogus'))).toBe(true);
    expect(r.errors.some((e) => e.startsWith('host_layout.dirs.work'))).toBe(true);
    expect(r.errors).toContain('host_layout.current.repo: a ~/ path without ..');
    expect(parseHostLayout({}).errors).toEqual(['host_layout: a mapping is required']);
  });
  test('producer refs: {host: kind} through the layout · a plain string as is', () => {
    const l = layout({ repo: '~/fleet-old' });
    expect(resolveHostRef({ host: 'repo', path: '.universe-cache' }, 'x', l)).toBe('~/fleet-old/.universe-cache');
    expect(resolveHostRef({ host: 'work', owner: 'fleet' }, 'x', l)).toBe('~/el/work/fleet');
    expect(resolveHostRef('/tmp/fixture', 'x', l)).toBe('/tmp/fixture');
    expect(() => resolveHostRef({ host: 'repo', path: '../up' }, 'x', l)).toThrow(/relative path/);
    expect(() => resolveHostRef(7, 'x', l)).toThrow(/host: <kind>/);
    expect(() => resolveHostRef({ host: 'work', owner: 'fleet', id: 45071 }, 'x', l)).toThrow(/x.id: a string/);
    expect(() => resolveHostRef({ host: 'repo', path: ['../x'] }, 'x', l)).toThrow(/x.path: a string/);
  });
  test('local and shell forms', () => {
    expect(hostPathAbsolute('~/el/repo', '/h')).toBe('/h/el/repo');
    expect(hostPathShell('~/el/repo')).toBe('"$HOME/el/repo"');
  });
  test('shipped layout: one visible root · pre-layout places kept until migration', () => {
    const l = loadHostLayout();
    expect(l.root).toBe('~/elanous');
    expect(hostPath('repo')).toBe('~/fleet-repo');
    expect(hostPath('work', { owner: 'fleet' })).toBe('~/fleet-work');
    expect(hostPath('universes')).toBe('~/.elanous-remote-universes');
    expect(hostPath('hq', { id: 'state' })).toBe('~/.elanous-hqstate');
    expect(hostPath('hq', { id: 'holder' })).toBe('~/.elanous-hq-holder');
    expect(hostPath('evidence', { owner: 'HAND-11', id: 'pr1' })).toBe('~/elanous/work/HAND-11/out/pr1');
    // owner first: everything of one owner lies under work/<owner>/, and a job may not take a fixed folder's name
    expect(hostPath('worktrees', { owner: 'OP', id: 'pr7' })).toBe('~/elanous/work/OP/worktrees/pr7');
    expect(hostPath('tmp', { owner: 'OP' })).toBe('~/elanous/work/OP/tmp');
    expect(hostPath('work', { owner: 'OP', id: 'one-root' })).toBe('~/elanous/work/OP/one-root');
    expect(() => hostPath('work', { owner: 'OP', id: 'tmp' })).toThrow(/fixed folder/);
    expect(() => hostPath('worktrees', { id: 'pr7' })).toThrow(/in order/);
  });
});
