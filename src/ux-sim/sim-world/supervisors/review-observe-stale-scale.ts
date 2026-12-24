// REVIEW-OBSERVE-STALE-SCALE: independently read the real dump, list and wait-split paths.
// PRODUCT GAP C1.1/U1.1: the dump scale line prints stale numbers without age.
// PRODUCT GAP C1.2/U1.2: the shipped list shows the v2 review_waiting KPI, not the scale KPI.
// PRODUCT GAP C1.3/U1.3: pipeline-check's probe does not measure reviewable wait age.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { listedRow } from '../../../loop-agent/v3/listed.js';
import { runLoopDump } from '../../../loop-agent/v3/loop-dump-cli.js';
import { reviewWaitingOf } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-OBSERVE-STALE-SCALE', title: 'Review scale observations expire',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'review-loop');
    mkdirSync(home, { recursive: true });
    const c = lintAgentDir('graphs/loop-agents/review-loop', { triggersDir: 'graphs/triggers' }).compiled;
    if (!c) return { ok: false, reason: 'review agent unavailable', diff: 'review agent did not compile' };
    const now = Date.parse('2026-12-14T18:36:00Z');
    const staleAt = '2026-12-06T18:36:00Z';
    const scale = { capsules: 3, maxParallel: 8, byHost: { worker: 3 }, queued: 5, oldestQueueAgeMin: 4.2, targetMin: 10, cardsOwed: 0, successRatio: 0 };
    const saveScale = (at: string) => writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ ...scale, at }));
    const saveSplit = (at: string) => writeFileSync(join(home, 'review-loop.json'), JSON.stringify({ kpi: { at, review_waiting: 2, running: 0, cap: 8, split: { supply: 2, blocked: 0, supplySince: ['2026-12-14T18:06:00Z', '2026-12-14T18:31:00Z'] } } }));
    const readKpi = () => listedRow(c, ctx.universeRoot, 'OP', now).kpis.find(k => k.name === 'review_capsule_success_ratio');
    // Observe the shipped doors as well as the internal-reader controls below. Known product gaps are
    // recorded, not inverted into passing assertions: the handoff table holds expected versus observed.
    saveScale(staleAt);
    const instant = Date.now();
    writeFileSync(join(home, 'review-loop.json'), JSON.stringify({ kpi: { at: new Date(instant).toISOString(), review_waiting: 2, running: 0, cap: 8,
      split: { supply: 2, blocked: 0, supplySince: [new Date(instant - 30 * 60_000).toISOString(), new Date(instant - 5 * 60_000).toISOString()] } } }));
    const dump = await runLoopDump({ agent: 'review-loop', stateRoot: ctx.universeRoot, write: false, logs: false, seats: false });
    ctx.recorder.event('review-scale.shipped-dump', { scale: dump.loops.find(x => x.identity.id === 'review-loop')?.scale ?? null });
    const cli = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, ['bin/elanous.mjs', `--test=${ctx.universeRoot}`, ...args, '--json'], {
        env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, timeout: 90_000, maxBuffer: 8 * 1024 * 1024,
      });
      return JSON.parse(stdout) as Record<string, unknown>;
    };
    const list = await cli('loop', 'agent', 'list');
    const agents = Array.isArray(list.agents) ? list.agents as Array<{ id?: string }> : [];
    ctx.recorder.event('review-scale.shipped-list', { reviewRows: agents.filter(a => a.id === 'review-loop') });
    const pipeline = await cli('pipeline', 'check', '--state-root', ctx.universeRoot);
    ctx.recorder.event('review-scale.shipped-pipeline', { status: pipeline.status, path: pipeline.path, measures: pipeline.measures });
    type Case = { part: string; event: () => Promise<unknown> | unknown; expect: unknown };
    const staleExpected = { value: null, ok: null, line: 'review_capsule_success_ratio ? 비율 (목표 ≥ 0.8) 모름 (stale 11520m)' };
    const cases: Case[] = [
      { part: 'C1.2 Stale list KPI', event: () => { saveScale(staleAt); const k = readKpi(); return k && { value: k.value, ok: k.ok, line: k.line }; }, expect: staleExpected },
      { part: 'E1.1 Fresh scale file', event: async () => { saveScale(new Date().toISOString()); const r = await runLoopDump({ agent: 'review-loop', stateRoot: ctx.universeRoot, write: false, logs: false, seats: false }); return r.loops.find(x => x.identity.id === 'review-loop')?.scale ?? null; }, expect: 'scale capsules 3/8 · hosts worker:3 · queue 5 · oldest 4.2m / 10m' },
      { part: 'E1.2 Stale wait split', event: () => { saveSplit('2026-12-14T17:35:00Z'); return reviewWaitingOf(ctx.universeRoot, now, null, 60); }, expect: null },
      { part: 'U1.2 List KPI with the specified files', event: () => { saveScale(staleAt); saveSplit('2026-12-14T18:36:00Z'); const k = readKpi(); return k && { value: k.value, ok: k.ok, line: k.line }; }, expect: staleExpected },
      // Preserve the original fresh KPI assertion independently of the fresh dump assertion.
      { part: 'E1.1 Fresh list KPI', event: () => { saveScale('2026-12-14T18:36:00Z'); const k = readKpi(); return k && { value: k.value, ok: k.ok }; }, expect: { value: 0, ok: false } },
      { part: 'E1.2 Fresh wait split control', event: () => { saveSplit('2026-12-14T18:36:00Z'); return reviewWaitingOf(ctx.universeRoot, now, null, 60); }, expect: 2 },
    ];
    const failures: string[] = [];
    for (const row of cases) {
      try {
        const observed = await row.event();
        ctx.recorder.event('review-scale.case', { part: row.part, observed });
        if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
      } catch (e) { failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed error ${String(e)}`); }
    }
    if (failures.length) return { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') };
    return { ok: true };
  },
}];
