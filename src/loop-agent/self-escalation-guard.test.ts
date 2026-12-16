// SELF-ESCALATION-GUARD runtime half (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04 · #292299 «[기차 매니저 → L0 TRAIN-MANAGER] KPI 위반»):
// the shared loop-agent mail port and the L0 resolver never address an escalation to its own sender.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escalationTo } from './live.js';
import { lintAgentYaml, supervisorSeat } from './v3/agent-yaml.js';

describe('escalationTo (the shared mail port guard)', () => {
  test('a request / alert to its own sender goes one step up graphs/policies/liaison-map.yaml (TRAIN-MANAGER → TC · TC-ORG-REPARENT 12-17)', () => {
    expect(escalationTo('TRAIN-MANAGER', 'TRAIN-MANAGER', 'request')).toBe('TC');
    expect(escalationTo('train-manager', 'TRAIN-MANAGER', 'alert')).toBe('TC');
  });
  test('information to oneself and mail to someone else are left alone', () => {
    expect(escalationTo('TRAIN-MANAGER', 'TRAIN-MANAGER', 'info')).toBe('TRAIN-MANAGER');
    expect(escalationTo('TRAIN-MANAGER', 'TC', 'request')).toBe('TC');
  });
});

describe('supervisorSeat (the L0 every runtime card carries)', () => {
  test('liaison: up → the map\'s up · a seat that is the agent itself → the map\'s up · another seat stays', () => {
    expect(supervisorSeat({ liaison: 'up' }, 'COS', {}, 'TRAIN-MANAGER')).toBe('TC');   // TC-ORG-REPARENT: the map's up = TC
    expect(supervisorSeat({ seat: 'TRAIN-MANAGER' }, 'COS', {}, 'TRAIN-MANAGER')).toBe('TC');
    expect(supervisorSeat({ seat: 'OP' }, 'TC', {}, 'TRAIN-MANAGER')).toBe('OP');
  });
  test('the real train-manager and release-rocket agent.yaml declare liaison: up and lint clean of supervisor errors', () => {
    for (const id of ['train-manager', 'release-rocket']) {
      const dir = join(import.meta.dir, '../../graphs/loop-agents', id);
      const r = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir);
      expect(r.errors.filter(e => e.startsWith('supervisor'))).toEqual([]);
      expect(r.compiled?.supervisor).toEqual({ liaison: 'up' });
    }
  });
  test('liaison: up together with a duty is refused (one L0 source)', () => {
    const dir = join(import.meta.dir, '../../graphs/loop-agents', 'train-manager');
    const text = readFileSync(join(dir, 'agent.yaml'), 'utf8').replace('  liaison: up\n', '  liaison: up\n  duty: landing\n');
    expect(lintAgentYaml(text, dir).errors).toContain('supervisor.liaison: up names the L0 by itself — drop supervisor.duty/seat');
  });
});
