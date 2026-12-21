import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import { organsStateRoot, readOrganMemory, readOrganState } from '../../../kit/elan-organ/store.js';
import { triggerOrganWork } from '../../../kit/elan-organ/trigger-work.js';
import { missingOrgansPath } from '../../../kit/elan-resident/contract.js';

test('M5-RUN-ORGAN-WORK-LIVE-WIRE: one live split, one unlocked graph, one output; repeated empty generations escalate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-trigger-'));
  try {
    const row = loadOrgans(undefined, undefined, []).find(x => x.name === 'land-stage')!;
    const spec = { ...row.spec!, verbs: row.spec!.verbs.slice(0, 1) };
    const now = new Date();
    const facts = { pending: [{ id: 'observation', since: now.toISOString() }], members: { convener: 'up', doctor: 'up' }, hands: null } as const;
    const calls: string[] = [];
    const result = await triggerOrganWork(spec, root, facts, now, {
      runBash: async command => {
        calls.push(command.includes('verbs/watch.ts') ? 'collect' : 'unexpected');
        expect(existsSync(join(organsStateRoot(root), 'hand-board.lock'))).toBe(false);
        expect(readOrganState(root, spec.id)?.slots[0]?.status).toBe('running');
        await expect(triggerOrganWork(spec, root, facts, now)).rejects.toThrow('already in progress');
        return { exitCode: 0, stdout: JSON.stringify({ outcome: 'done', result: { met: true }, evidence: { method: 'sim' } }), stderr: '' };
      },
    });
    expect(calls).toEqual(['collect']);
    expect(result.moves.filter(m => m.kind === 'run').map(m => [m.slot, m.shadow])).toEqual([['slot-1', false]]);
    expect(readOrganMemory(root, spec.id).map(n => n.unitsDone)).toEqual([['observation']]);
    expect(result.note?.verbsRun).toEqual({ collect: 1 });

    const illegal = { work: () => calls.push('inline') };
    await expect(organTick(spec, null, facts, emptyBoard(), now, { ...illegal, undelivered: '' })).rejects.toThrow('outside the tick');
    expect(calls).toEqual(['collect']);
    const dir = join(root, 'graphs/loop-agents/_organs', spec.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'organ.yaml'), readFileSync(join(row.dir, 'organ.yaml'), 'utf8').replace('level: live', 'level: shadow'));
    expect(loadOrgans(root, undefined, [])[0]?.errors.join()).toContain('level: shadow');

    const broken = { ...spec, verbs: [{ ...spec.verbs[0]!, call: null }] };
    const first = await triggerOrganWork(broken, root, facts, now);
    expect(first.note?.unitsDone).toEqual([]);
    expect(first.missing.some(m => m.kpi === 'organ_output')).toBe(false);
    const second = await triggerOrganWork(broken, root, facts, now);
    expect(second.missing.find(m => m.kpi === 'organ_output')?.organ).toBe('run-doctor');
    expect(readFileSync(missingOrgansPath(root), 'utf8')).toContain('No output in generations 2 and 3');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
