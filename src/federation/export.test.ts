import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { buildFederationExport, federationExportYaml, runtimeOf } from './export.js';

const hosts = [{ name: 'mac', reach: 'local' }, { name: 'm5', reach: 'up' }];
const workspaces = [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'HQ' }, { id: 'w3', name: 'SUP' }];
const panes = [
  { host: 'mac', workspace: 'OP', seat: 'OP', state: 'idle', command: ['eln', '--provider', 'openai-codex', '--model', 'terra'], cwd: '/home/hq/seats/OP' },
  { host: 'mac', workspace: 'HQ', seat: 'TC', state: 'exited', command: ['codex', '-p', 'seat'], cwd: '/home/hq/seats/TC' },
  { host: 'mac', workspace: 'OP', seat: 'TC', state: 'working', command: ['codex', '-p', 'seat'], cwd: '/home/hq/seats/TC' },
  { host: 'mac', workspace: 'HQ', seat: 'HAND-06', state: 'working', command: ['eln', '--resume', 'secret-session-id'], cwd: '/home/hq/seats/HAND-06' },
  { host: 'm5', workspace: 'HND', seat: 'HAND-17', state: 'working', command: null },
  { host: 'mac', workspace: 'OP', seat: 'COS', state: 'exited', command: ['eln'] },
  { host: 'mac', workspace: 'SUP', seat: null, state: 'working', command: ['bun', 'x', 'loop', 'view', 'guardian'] },
];
const loops = [
  { agent: 'steward-mail', address: 'COS', workspace: 'OP', viewTab: null },
  { agent: 'guardian', address: 'GUARDIAN', workspace: 'OP', viewTab: 'mac:w3/t9/p9' },
];
const input = (base: Record<string, unknown> | null = null) => ({ base, hosts, workspaces, panes, loops, hands: { home: 'HND', prefix: 'HAND' }, services: { els: { launchd: 'dev.elanous.els' } }, home: '/home' });

describe('federation export', () => {
  test('runtime from a launch command drops every other argument (no session id, no secret)', () => {
    expect(runtimeOf(['eln', '--resume', 'abc'])).toEqual({ runtime: 'eln' });
    expect(runtimeOf(['/x/codex', '-p', 'seat'])).toEqual({ runtime: 'codex', profile: 'seat' });
    expect(runtimeOf(['/opt/homebrew/bin/agy'])).toEqual({ runtime: 'agy' });
    expect(runtimeOf(['zsh', 'board.sh'])).toBeNull();
  });

  test('live world → a declaration the parser accepts: hands to the pool space, loop seats dropped, live space wins', () => {
    const out = buildFederationExport(input()) as Record<string, any>;
    expect(out.root).toBe('~/hq');
    expect(out.hosts).toEqual({ m5: { ssh: 'm5' } });
    expect(out.loops).toEqual({ 'steward-mail': { space: 'OP' }, guardian: { space: 'SUP' } });
    expect(Object.keys(out.seats).sort()).toEqual(['HAND-06', 'HAND-17', 'OP', 'TC']);
    expect(out.seats.TC).toEqual({ runtime: 'codex', profile: 'seat' });
    expect(out.seats['HAND-17']).toEqual({ runtime: 'eln', host: 'm5', remote: { allowed: true, hosts: ['m5'] } });
    expect(out.spaces).toEqual({ OP: { coordinator: 'OP', seats: ['TC'] }, HND: { seats: ['HAND-06', 'HAND-17'] } });
    const text = federationExportYaml(input(), 'draft');
    expect(text).not.toContain('secret-session-id');
    const parsed = parseWorkspaceConfig(text, '/home/.elanous/federation.yaml', '/home');
    expect(parsed.errors).toEqual([]);
    expect(parsed.config!.seats.OP!.cwd).toBe('/home/hq/seats/OP');
  });

  test('what the declaration already says wins over the journal (TC stays in its declared space · org kept)', () => {
    const base = { version: 1, root: '~/hq', seats: { TC: { runtime: 'eln' } }, spaces: { CORE: { coordinator: 'TC' } }, org: { duties: { landing: 'JUD' } } };
    const out = buildFederationExport(input(base)) as Record<string, any>;
    expect(out.seats.TC).toEqual({ runtime: 'eln' });
    expect(out.spaces.CORE).toEqual({ coordinator: 'TC', seats: [] });
    expect(out.spaces.OP).toEqual({ coordinator: 'OP', seats: [] });
    expect(out.org).toEqual({ duties: { landing: 'JUD' } });
    expect(parse(federationExportYaml(input(base), 'x')).spaces.CORE.coordinator).toBe('TC');
  });

  test('RNR-MAP-ONE-SOURCE: an undeclared duty comes from the R&R A · a declared one wins (lint flags the drift)', () => {
    const rnrDuties = { landing: 'TRAIN-MANAGER', 'release-supervision': 'RELEASE-ROCKET' };
    const fresh = buildFederationExport({ ...input(null), rnrDuties }) as Record<string, any>;
    expect(fresh.org).toEqual({ duties: { landing: 'TRAIN-MANAGER', 'release-supervision': 'RELEASE-ROCKET' } });
    const kept = buildFederationExport({ ...input({ version: 1, org: { duties: { landing: 'JUD' } } }), rnrDuties }) as Record<string, any>;
    expect(kept.org).toEqual({ duties: { landing: 'JUD', 'release-supervision': 'RELEASE-ROCKET' } });
  });
});
