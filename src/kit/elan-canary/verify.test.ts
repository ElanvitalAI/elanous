import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkCountSnapshot, checkIncidentClock } from './verify.js';

const policy = readFileSync(resolve(import.meta.dir, '../incident/policy.yaml'), 'utf8');

describe('count content checkers (not live provenance)', () => {
  test('counts parsed organ declarations and cron triggers, not comments or claimed facts', () => {
    const packs = [{ path: 'plugins/a/plugin.yaml', text: 'organ: a.yaml' }, { path: 'plugins/b/plugin.yaml', text: '# organ: ignored\nid: b' }];
    expect(checkCountSnapshot('organ-pack-count', packs, 'headline_value: 1').ok).toBe(true);
    expect(checkCountSnapshot('organ-pack-count', packs, 'headline_value: 2').ok).toBe(false);
    const triggers = [{ path: 'graphs/triggers/a.yaml', text: "loop: { trigger: { cron: '* * * * *' } }" }, { path: 'graphs/triggers/b.yaml', text: 'loop: { trigger: { event: hello } }' }];
    expect(checkCountSnapshot('cron-trigger-count', triggers, 'headline_value = 1').ok).toBe(true);
    expect(checkCountSnapshot('cron-trigger-count', triggers, 'headline_value = 0').ok).toBe(false);
    expect(checkCountSnapshot('cron-trigger-count', [...triggers, triggers[0]!], 'headline_value = 1').ok).toBe(false);
    expect(checkCountSnapshot('organ-pack-count', [{ path: 'plugins/a/plugin.yaml', text: 'organ: x\norgan: y' }], 'headline_value: 1').ok).toBe(false);
    expect(checkCountSnapshot('organ-pack-count', packs, 'headline_value: 1\nheadline_value: 1').ok).toBe(false);
    expect(checkCountSnapshot('organ-pack-count', [], 'headline_value: 0').ok).toBe(false);
  });
  test('rejects noncanonical paths and malformed declared triggers', () => {
    for (const path of ['plugins/../plugin.yaml', 'plugins/./plugin.yaml']) {
      expect(checkCountSnapshot('organ-pack-count', [{ path, text: 'organ: x' }], 'headline_value: 1').ok).toBe(false);
    }
    for (const text of ['loop: malformed', 'loop: null', 'loop: {trigger: malformed}', 'loop: {trigger: null}']) {
      expect(checkCountSnapshot('cron-trigger-count', [{ path: 'graphs/triggers/a.yaml', text }], 'headline_value: 0').ok).toBe(false);
    }
    expect(checkCountSnapshot('cron-trigger-count', [{ path: 'graphs/triggers/a.yaml', text: 'id: a' }], 'headline_value: 0').ok).toBe(true);
  });
});

describe('independent P1 clock content checker (not live provenance)', () => {
  test('uses policy bytes and actual answer bytes, not a constant', () => {
    const answer = 'P1 clock for each ladder step\nheadline_value: 60\n';
    const good = checkIncidentClock(policy, answer);
    expect(good.ok).toBe(true);
    const changed = policy.replace('P1: 60', 'P1: 73');
    expect(changed).not.toBe(policy);
    expect(checkIncidentClock(changed, answer).ok).toBe(false);
    const next = checkIncidentClock(changed, 'headline_value = 73\n');
    expect(next.ok).toBe(true);
    expect(next.inputSha256).not.toBe(good.inputSha256);
    expect(next.outputSha256).not.toBe(good.outputSha256);
  });
  test('rejects absent, conflicting or incorrect actual answers', () => {
    for (const text of ['', '60', 'headline_value: 61', 'headline_value: 60\nheadline_value: 61']) {
      expect(checkIncidentClock(policy, text).ok).toBe(false);
    }
  });
  test('fails closed on absent, invalid and duplicate policy clocks', () => {
    for (const text of ['', 'clock_min: {}', 'clock_min: {P1: -2}', 'clock_min: {P1: 60, P1: 61}', 'clock_min: [']) {
      expect(checkIncidentClock(text, 'headline_value: 60').ok).toBe(false);
    }
  });
});
