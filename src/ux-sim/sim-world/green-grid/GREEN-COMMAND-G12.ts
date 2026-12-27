import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-G12', title: 'A new installed build resumes the interrupted chunk', async run(ctx) {
  try {
    const repo = resolve(import.meta.dir, '../../../..'), source = join(repo, 'src/kit/fleet-conductor'), builds = ['before', 'after'].map(name => {
      const kit = join(ctx.universeRoot, name, 'src/kit'), dir = join(kit, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      symlinkSync(join(repo, 'src/kit/grid'), join(kit, 'grid'), 'dir');
      for (const entry of readdirSync(source, { withFileTypes: true })) if (entry.name !== 'lend-chunk.ts') symlinkSync(join(source, entry.name), join(dir, entry.name), entry.isDirectory() ? 'dir' : 'file');
      const file = join(dir, 'lend-chunk.ts'); copyFileSync(join(source, 'lend-chunk.ts'), file); appendFileSync(file, `\nexport const sceneBuild = '${name}';\n`); return file;
    });
    const rules = parse(readFileSync(join(repo, 'graphs/policies/green-command.yaml'), 'utf8')) as { hq_load: number; hour_usd: number; day_usd: number; share: number; door_concurrency: number; door_attempts: number; door_min: number; door_cells: number; steps: Record<string, { chunks: number; cells: number; sample: number }> };
    const script = join(ctx.universeRoot, 'install-child.ts'), fixture = join(repo, 'src/ux-sim/sim-world/fleet/CONDUCTOR-LENDS-A-CHUNK.ts'), graph = join(repo, 'src/kit/grid/green-command.ts'), live = join(repo, 'src/kit/fleet-conductor/lend-chunk-live.ts');
    writeFileSync(script, `import { readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
import { world } from ${JSON.stringify(fixture)}; import { runGreenCommand } from ${JSON.stringify(graph)}; import { liveLend } from ${JSON.stringify(live)};
const [phase, build, root, raw] = process.argv.slice(2); const rules = JSON.parse(raw); const mod = await import(build); const q = world(root, 'install', i => i < 2 ? { settled: 'agreed' } : null, { resume: phase === 'after' }); const state = join(root, 'install'), mark = join(root, 'install-mark.json');
if (phase === 'before') { const steps = Object.entries(rules.steps).map(([n,s]) => ({ step: Number(n), chunks: s.chunks, cells: s.cells, hqLoad: rules.hq_load })); const names = ['CELL-0','CELL-1'];
  await runGreenCommand({ root: state, now: () => q.w.now, state: () => ({ at: q.w.now, main: 'main', yellow: names.length, cells: names.map(cell => ({ cell, branch: 'find-lines', why: 'work', organ: 'test', parts: 1, proven: 0 })), tookMs: 0, unavailable: [] }), ended: () => [], doors: { dir: join(state,'doors'), now: () => q.w.now, hosts: () => [], start: () => {}, answer: () => 'gone', store: () => {} }, doorPolicy: { doors: rules.door_concurrency, attempts: rules.door_attempts, doorMs: rules.door_min * 60000, cells: rules.door_cells }, history: { step: 1, changedAt: q.w.now, outcomes: [], lowered: [], lost: [] }, policy: { sample: rules.steps['1'].sample, share: rules.share, stepMax: steps.length }, steps, width: 1, taken: { running: [], measuring: [], make: cells => ({ cells, omitted: [] }) }, startFacts: branch => ({ stepMax: steps.length, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: rules.hour_usd, dayLimit: rules.day_usd, hqLoad: 0, maxLoad: rules.hq_load, brainRoom: true, branch, falseAtFloor: false, cause: null }) });
  q.w.onRound = () => { if (q.w.begun.length) { writeFileSync(mark, JSON.stringify({ pid: process.pid, now: q.w.now, begun: q.w.begun, build: mod.sceneBuild })); process.kill(process.pid, 'SIGKILL'); } };
} else { const saved = JSON.parse(readFileSync(mark, 'utf8')); q.w.now = saved.now + 60000; q.w.begun.push(...saved.begun); }
Object.assign(q.p, { plan: liveLend(q.d).plan });
for (let i = 0; i < 40; i++) { await mod.lendLoop(q.d, q.p); if (q.rows().some(r => r.end)) break; q.w.now += 60000; }
console.log(JSON.stringify({ pid: process.pid, build: mod.sceneBuild, rows: q.rows(), begun: q.w.begun, starts: q.events('chunk-start').length }));`);
    const env = { ...process.env, ELANOUS_STATE_DIR: join(ctx.universeRoot, 'install'), ELANOUS_STATE_DIR_SOURCE: 'explicit' }, args = (phase: string, build: string) => [script, phase, build, ctx.universeRoot, JSON.stringify(rules)];
    const before = spawnSync(process.execPath, args('before', builds[0]!), { encoding: 'utf8', env }); assert.equal(before.signal, 'SIGKILL', before.stderr);
    const mark = JSON.parse(readFileSync(join(ctx.universeRoot, 'install-mark.json'), 'utf8')) as { pid: number; build: string };
    const after = spawnSync(process.execPath, args('after', builds[1]!), { encoding: 'utf8', env }); assert.equal(after.status, 0, after.stderr);
    const result = JSON.parse(after.stdout.trim().split('\n').at(-1)!) as { pid: number; build: string; rows: { goals: Record<string, string>; end?: { results: number } }[]; begun: unknown[]; starts: number };
    assert.notEqual(result.pid, mark.pid); assert.equal(mark.build, 'before'); assert.equal(result.build, 'after'); assert.equal(result.rows.length, 1); assert.equal(result.starts, 1);
    assert.equal(new Set(Object.keys(result.rows[0]!.goals)).size, 2); assert.equal(result.rows[0]!.end?.results, 2); assert.equal(result.begun.length, 1);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'install did not resume the chunk', diff: saw(error) }; }
} }];
