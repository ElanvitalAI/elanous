// CAPTAIN-MIXES-BODIES — each piece begins with the lightest body. When that kind ends without a result, the next kind goes on from what it saved, and the reason is kept.
// The world is the one of CAPTAIN-SPREADS-GRIDS: real job, captain, places and HQ round; servers in folders and made-up bodies.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bodyFor } from '../../../kit/grid/captain-live.js';
import { runJob } from '../../../kit/grid/job.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { runMixedBodyJob, type MixedBodyDevice } from '../../../worker/mixed-body-execution.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function mixes(root: string, seed: number): Promise<unknown> {
  const names = ['x', 'y', 'z'].map((_, i, all) => `src/${all[(i + seed) % 3]!}.txt`), work = names.map(f => piece(f, `make ${f}`)), [light, heavy] = captainBodies() as [string, string], hard = names[seed % 3]!;
  const play = async (name: string, end: 'fails' | 'refuses the heavy one') => {
    const ran: { file: string; kind: string; base: string; stop?: number }[] = []; let half = '';
    const one = world(join(root, name), { desk: 'local' }, { act: async (b, w, goal, how) => {
      ran.push({ file: b.file, kind: how!.kind, base: goal.base, ...(how!.stopAfterMs ? { stop: how!.stopAfterMs } : {}) });
      if (b.file !== hard || ran.filter(r => r.file === hard).length > 1 && end === 'fails') return true;
      if (half) return true;
      // The light body did half of it and was stopped: its branch holds the work, and no receipt.
      const at = join(root, `${name}-half`), repo = w.repo(b.host); git(repo, 'worktree', 'add', '-q', '-b', goal.id, at, goal.base); writeFileSync(join(at, 'src/half.txt'), 'half\n'); git(at, 'add', '.'); git(at, 'commit', '-qm', 'half of it'); half = git(at, 'rev-parse', 'HEAD'); git(repo, 'worktree', 'remove', '--force', at);
      return false;
    } });
    const row = await runJob({ ...jobOf(name, one.w.base, work, 1), elans: 4, bodies: [light, heavy], ...(names[0] === hard ? { stopFirstAfterMin: 5 } : {}) }, one.p);
    await one.over();
    return { one, row, ran, half };
  };
  // C1: every piece begins with the light body, and only the piece whose body ended without a result gets the heavy one.
  const a = await play('hard', 'fails');
  assert.deepEqual([a.row.ok, a.row.ended, a.row.doubled], [true, 3, 0], JSON.stringify(a.row.pieces));
  assert.deepEqual(a.ran.filter(r => r.file !== hard).map(r => r.kind), [light, light]); assert.deepEqual(a.ran.filter(r => r.file === hard).map(r => r.kind), [light, heavy]);
  assert.equal(a.ran.find(r => r.file === hard)!.stop, names[0] === hard ? 5 * 60_000 : undefined);
  // C2: the heavy one begins at the commit the light one left, and that work is in the result.
  assert.equal(a.ran.filter(r => r.file === hard)[1]!.base, a.half); assert.equal(spawnSync('git', ['show', `${a.row.head}:src/half.txt`], { cwd: a.one.w.repo('hq'), encoding: 'utf8' }).stdout, 'half\n');
  // C3: HQ has the change of the body with its reason.
  assert.equal(a.row.moves?.length, 1, JSON.stringify(a.row.moves)); assert.deepEqual([a.row.moves![0]!.from, a.row.moves![0]!.to], [light, heavy]); assert.match(a.row.moves![0]!.why, /promoted to .*could not do it/u);
  // E1: with one kind only, that kind is asked again. With every kind passed over, the last one is.
  assert.deepEqual([bodyFor([light], 3, 'x').kind, bodyFor([light, heavy], 9, 'x').kind, bodyFor([light, heavy], 0, 'x').kind], [light, heavy, light]);
  return { moves: a.row.moves };
}
async function mixedBodyPromises(): Promise<void> {
  // The gate proves both different bodies have started before either can finish.
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const device = (kind: MixedBodyDevice['kind'], weight: number, tools: string[], run: MixedBodyDevice['run']): MixedBodyDevice => ({ kind, weight, tools, available: true, run });
  const concurrent = (kind: string): MixedBodyDevice['run'] => async ({ jobId, part, savedWork }) => {
    assert.equal(jobId, 'parallel'); assert.equal(savedWork, null);
    started.push(kind);
    if (started.length === 2) release();
    // Avoid hanging the whole scene if scheduling regresses to serial execution.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([gate, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('bodies did not start side by side')), 2000); })]); }
    finally { clearTimeout(timer); }
    return { ok: true, output: `${kind}:${part.id}` };
  };
  const parallel = await runMixedBodyJob({ jobId: 'parallel', parts: [{ id: 'small', requiredTools: ['small'] }, { id: 'large', requiredTools: ['large'] }], bodies: [device('subagent', 1, ['small'], concurrent('subagent')), device('child-harness', 2, ['large'], concurrent('child-harness'))] });
  assert.deepEqual(started.slice().sort(), ['child-harness', 'subagent']);
  assert.deepEqual(parallel, { schema: 'mixed-body-job@1', jobId: 'parallel', checked: true, complete: true, parts: [
    { id: 'small', status: 'done', body: 'subagent', output: 'subagent:small', attempts: ['subagent'], handoffs: [] },
    { id: 'large', status: 'done', body: 'child-harness', output: 'child-harness:large', attempts: ['child-harness'], handoffs: [] },
  ] });

  const saved = { commit: 'saved-work', content: 'partial result' }; let received: unknown;
  const handoff = await runMixedBodyJob({ jobId: 'handoff', parts: [{ id: 'tool-work', requiredTools: ['build'] }], bodies: [
    device('subagent', 1, ['build'], async () => ({ ok: false, output: '', missingTool: 'linker', savedWork: saved })),
    device('child-harness', 2, ['build'], async context => { received = context.savedWork; return { ok: true, output: 'finished from partial result' }; }),
  ] });
  assert.deepEqual(received, saved);
  assert.equal(handoff.checked, true); assert.equal(handoff.complete, true);
  const part = handoff.parts[0]!;
  assert.deepEqual([part.id, part.status, part.body, part.output, part.attempts], ['tool-work', 'done', 'child-harness', 'finished from partial result', ['subagent', 'child-harness']]);
  assert.deepEqual(part.handoffs, [{ from: 'subagent', to: 'child-harness', reason: 'missing tool: linker', savedWork: saved }]);

  const ran: string[] = [];
  const refused = await runMixedBodyJob({ jobId: 'refused', disallowedBodies: ['subagent'], parts: [{ id: 'reassigned', requiredTools: ['shared'] }, { id: 'stranded', requiredTools: ['exclusive'] }, { id: 'rest', requiredTools: ['other'] }], bodies: [
    device('subagent', 1, ['shared', 'exclusive'], async () => { throw new Error('globally refused body ran'); }),
    device('child-harness', 2, ['shared', 'other'], async ({ part }) => { ran.push(part.id); return { ok: true, output: `done:${part.id}` }; }),
  ] });
  assert.equal(refused.checked, true); assert.equal(refused.complete, true);
  assert.deepEqual(ran.sort(), ['reassigned', 'rest']);
  assert.deepEqual(refused.parts.map(p => [p.id, p.status, p.body, p.output, p.attempts]), [
    ['reassigned', 'done', 'child-harness', 'done:reassigned', ['child-harness']],
    ['stranded', 'stuck', null, null, []],
    ['rest', 'done', 'child-harness', 'done:rest', ['child-harness']],
  ]);
  assert.match(refused.parts[1]!.reason!, /no available body has the required tools/u);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CAPTAIN-MIXES-BODIES', title: 'A piece whose light body ended without a result goes on with a heavier one, from what was saved', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await mixes(ctx.universeRoot, ctx.seed) }); await mixedBodyPromises(); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'the bodies are not mixed as promised'); }
} }];
