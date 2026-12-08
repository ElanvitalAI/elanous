import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../../src/kit/elan-organ/brain.js';
import { loadOrgans } from '../../../../src/kit/elan-organ/spec.js';
import { agentVoiceSteps, loopVoicePolicy } from '../../../../src/loop-agent/role-llm.js';

const REPO = resolve(import.meta.dir, '../../../..');

describe('elanous-design organ declaration', () => {
  test('loadOrgans resolves every elanous-design member and verb with zero errors', () => {
    const organ = loadOrgans(REPO).find((entry) => entry.name === 'elanous-design');
    expect(organ).toBeDefined();
    expect(organ?.errors).toEqual([]);
    expect(organ?.spec?.level).toBe('live');
    expect(organ?.members.every((member) => member.resolved)).toBe(true);
    expect(organ?.members.map((member) => `${member.role}=${member.ref}`)).toEqual([
      'convener=resident:dsp',
      'doctor=resident:run-doctor',
      'planner=task:mice-analyst',
      'canvas=task:mission',
      'builder=task:dev-mission',
      'hand=hand:hand',
    ]);
    expect(organ?.verbs.every((verb) => verb.resolved)).toBe(true);
    expect(organ?.verbs.map((verb) => `${verb.verb}=${verb.call}`)).toEqual([
      'collect=verb-watch@1',
      'research=verb-research@1',
      'make=make-code@1',
      'verify=verb-verify@1',
      'remember=verb-remember@1',
    ]);
  });

  test('maps every task brain through codex-only without any Claude path', () => {
    const organ = loadOrgans(REPO).find((entry) => entry.name === 'elanous-design');
    expect(organ?.spec).toBeTruthy();
    const taskMembers = organ!.spec!.members.filter((member) => member.kind === 'task');
    expect(taskMembers).toHaveLength(3);

    const policy = loopVoicePolicy();
    const routes = liveRouteLookup();
    const families = loadBrainFamilies();

    for (const member of taskMembers) {
      const voice = agentVoiceSteps(member.template!, member.brain, policy);
      expect(voice.steps.some((step) => step.includes('claude'))).toBe(false);

      const resolved = elanBrain(
        { member: member.brain ?? null, template: null, agent: member.template! },
        policy,
        routes,
        families,
      );
      expect('refused' in resolved).toBe(false);
      if ('refused' in resolved) throw new Error(resolved.refused);
      expect(resolved.family).toBe('codex');
      expect(resolved.channel).toBe('native');
      expect(resolved.route).not.toContain('claude');

      // When codex is blocked, elanBrain must refuse rather than falling back to Claude.
      const blocked = elanBrain(
        { member: member.brain ?? null, template: null, agent: member.template! },
        policy,
        routes,
        families,
        new Set(['codex']),
      );
      expect('refused' in blocked).toBe(true);
    }
  });
});
