import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createClassifyFailureHandler } from '../../../graph-runner/classify-failure-handler.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { registerNextMissingOrgan } from '../../../kit/elan-organ/dev-task.js';
import { runOrganWork } from '../../../kit/elan-organ/graph.js';
import { loadOrgans, organsDir, parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { readOrganMemory, runOrganTick } from '../../../kit/elan-organ/store.js';
import { readMissingOrgans } from '../../../kit/elan-resident/contract.js';

test('elan-organ/M5-DEV-MISSION-SHADOW-REMOVE', async () => {
  const dir = organsDir();
  const yaml = readFileSync(join(dir, 'dev-mission/organ.yaml'), 'utf8');
  const template = parse(readFileSync(join(dir, '../_templates/dev-mission/agent.yaml'), 'utf8'));
  expect(template.levels).toEqual({ start: 'live', values: ['live', 'off'] });
  expect(parseOrganSpec(yaml.replace('level: live', 'level: shadow')).spec).toBeNull();
  const spec = loadOrgans().find(o => o.name === 'dev-mission')!.spec!;
  expect(spec.level).toBe('live');
  const root = mkdtempSync(join(tmpdir(), 'mission-live-'));
  try {
    const now = new Date('2026-12-19T12:00:00Z');
    const facts = { pending: [{ id: 'part-a', since: now.toISOString() }],
      members: { convener: 'up', doctor: 'up' }, hands: null } as const;
    const report = { ...facts, stages: { 'slot-1': 'done' } } as const;
    const trigger = await runOrganTick(spec, root, facts, now);
    expect(trigger.moves.some(m => m.kind === 'split' && !m.shadow)).toBe(true);
    const stale = await runOrganTick(spec, root, report, now);
    expect(stale.state.slots[0]?.verb).toBe(0);

    const outputs: string[] = [];
    const out = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: '' });
    // M5-RUN-ORGAN-WORK-LIVE-WIRE: organ work runs outside the tick; the next tick reads its result.
    const running = stale.state.slots.find(s => s.status === 'running')!;
    const slot = running.id, units = running.units;
    const work = await runOrganWork({
        spec, root, catalog: shippedVerbCatalog().catalog, runId: `mission-${slot}`,
        input: { ask: 'Repair the part', context: { units } }, now: () => now, supervisorUp: true,
        classify: createClassifyFailureHandler(), recover: async () => { throw Error('unexpected recovery'); },
        handlers: {
          'make-code-harness-say': async () => ({ ok: true, outcome: 'launched', result: { childRunId: 'child-a' }, evidence: { method: 'sim' } }),
          'ta-remember': async () => {
            outputs.push(...units);
            return { ok: true, outcome: 'done', result: { remembered: true }, evidence: { method: 'sim' } };
          },
        },
        runBash: async command => {
          if (command.includes('verify-envelope')) return out({ outcome: 'gate', worktree: root,
            'changed-files': ['part.ts'], diff: '+part', 'review-intent': 'sim', 'must-fix': [], 'gate-log': '' });
          if (command.includes('verify-stage.ts" gate')) return out({ outcome: 'pass', passed: true, 'gate-log': 'ok' });
          if (command.includes('verify-stage.ts" review')) return out({ outcome: 'pass', verdict: 'pass', 'must-fix': [] });
          if (command.includes('verify-output')) return out({ result: { verified: true }, evidence: { method: 'sim' } });
          throw Error('unexpected shell step');
        },
    });
    const result = await runOrganTick(spec, root, { ...report, workResults: { [slot]: work } }, now);
    expect(result.moves.filter(m => m.kind === 'run').map(m => m.shadow)).toEqual([false]);
    expect(outputs).toEqual(['part-a']);
    expect(readOrganMemory(root, spec.id)).toMatchObject([{ unitsDone: ['part-a'], verbsRun: { make: 1, verify: 1, remember: 1 } }]);

    // Idle requests a progress check, not dissolution; two empty wall-expired generations still reach the supervisor.
    let start = now;
    for (const repeated of [false, true]) {
      const pending = { ...facts, pending: [{ id: 'part-a', since: start.toISOString() }] };
      await runOrganTick(spec, root, pending, start);
      const idle = new Date(start.getTime() + spec.dissolve.idleMin * 60_000 + 1);
      const check = await runOrganTick(spec, root, pending, idle);
      expect(check.note).toBeNull();
      expect(check.state.phase).toBe('active');
      expect(check.moves.some(m => m.kind === 'progress-check')).toBe(true);
      const expired = new Date(start.getTime() + spec.budget.wallMin * 60_000 + 1);
      const end = await runOrganTick(spec, root, pending, expired);
      expect(end.note?.unitsDone).toEqual([]);
      start = new Date(expired.getTime() + 1);
      const gaps = readMissingOrgans(root).filter(g => g.organ === spec.supervisor.ref);
      expect(gaps.length).toBe(repeated ? 1 : 0);
      if (repeated) {
        const cells: string[] = [];
        registerNextMissingOrgan(gaps, { has: () => false, add: cell => { cells.push(cell.title); } });
        expect(cells).toEqual(['Restore run-doctor for organ:dev-mission']);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // not-policy: real graph test timeout
