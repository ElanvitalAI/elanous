import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { judgeButlerTickWith, liveJudgeButlerIo } from '../../../loop-agent/v3/kind-runners.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers, triggerDeclDefaults } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-THINK-LANE-STARVED',
  title: 'Judge-butler launches while all ordinary think children remain active',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const end = Date.parse('2026-12-20T08:06:00Z');
    // Each unclassified child starts in the short lane, then ages into the ordinary lane.
    const now = new Date(end - 6 * 91_000);
    const judge = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
    const started: string[] = [];
    let judgeResult: unknown;
    const head = '01'.repeat(20);
    const cell = { id: 'SIM-1', title: 'SIM-1', status: 'yellow', owner: 'SIM-H-01', evidence: '#43801 merged', doneCriterion: 'focused tests pass on the landed head', updatedAt: now.toISOString(), updatedBy: 'SIM-H-01' };
    const facts = new Map([[43801, { pr: 43801, merged: true, landedHead: head, files: ['src/f43801.ts', 'src/f43801.test.ts'], securityFindings: [], binding: { declared: ['SIM-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/43801-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
    const deps = tickDeps({
      now: () => now, isolate: null, postCard: async () => 'card',
      launcher: {
        root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
        async start(row) {
          started.push(row.graphId);
          if (row.graphId === judge.graphId) {
            const io = await liveJudgeButlerIo();
            judgeResult = await judgeButlerTickWith({
              ...io, nowMs: () => now.getTime(), processStartMs: () => now.getTime(),
              liveContext: () => ({
                view: { now, version: '0.4.21', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: null },
                ports: {
                  memory: fileMemory(ctx.universeRoot), merged: new Set([43801]), clockMs: () => now.getTime(),
                  readCell: () => cell, freshFacts: () => facts,
                  sign: (_id: string, evidence: string, expected: typeof cell, attribution: { decidedBy: string }) => {
                    if (cell.status !== expected.status || cell.evidence !== expected.evidence) throw Error('snapshot moved');
                    Object.assign(cell, { status: 'green', evidence, updatedBy: attribution.decidedBy });
                  },
                  decomposeCriterion: async (_id: string, text: string) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
                  judgeCriterion: async (input: { requirements: { id: string }[]; evidence: { id: string }[] }) => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
                  expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
                },
                stateRoot: ctx.universeRoot, inbox: null, store: null, close() {},
              }) as never,
              voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null,
              inboxPass: (async () => null) as never, beat() {}, liveWaitCells: async () => null, journalRollup: async () => {},
            })({ stateRoot: ctx.universeRoot });
          }
          return { pid: 1000 + started.length, pidStartedAt: now.toISOString() };
        },
      },
    }, repo, ctx.universeRoot);
    const configuredLimit = deps.tickLimit;
    // Replay the incident's six ordinary slots; current policy reserves additional shares.
    deps.tickLimit = 6;
    deps.vars.seatState = ctx.universeRoot;
    const db = openTriggerRegistry(ctx.universeRoot);
    async function fire(graphId: string) {
      const { row } = registerTrigger(db, graphId === judge.graphId ? judge : { ...judge, graphId, owner: graphId, group: graphId }, { now, packageRoot: repo });
      if (row.stage !== 'live') throw Error(`Expected ${graphId} stage live, observed ${row.stage}.`);
      requestFire(db, graphId, now);
      const events = await tickTriggers(db, deps, { only: graphId });
      ctx.recorder.event('trigger.tick', { graphId, events });
      return events;
    }
    try {
      if (judge.lane === 'reflex') return { ok: false, diff: 'Expected judge think lane, observed reflex.' };
      if (deps.tickLimit !== 6) return { ok: false, diff: `Expected six ordinary slots, observed ${deps.tickLimit}.` };
      for (let i = 0; i < 6; i++) {
        const events = await fire('ordinary-' + i);
        if (started[i] !== 'ordinary-' + i) return { ok: false, diff: `Expected ordinary-${i} to launch, observed ${started[i] ?? 'no launch'}.\n${JSON.stringify(events)}` };
        now.setTime(now.getTime() + 91_000);
      }
      // The promise is the judge stage share, not a lucky launch while ordinary is full. Observe the
      // actual admission input and prove that removing that product input makes the same tick red.
      const judgeStage = deps.tickStages?.get(judge.graphId);
      if (!judgeStage || judgeStage.name !== 'judge' || judgeStage.max !== 1)
        return { ok: false, diff: `Expected judge stage share max 1 before admission, observed ${JSON.stringify(judgeStage)}.` };
      // Use a clean registry for the removal control: the production retry/forced-start state from
      // the green pass must not hide the ordinary-cap refusal.
      const redRoot = join(ctx.universeRoot, 'without-judge-share');
      const redDb = openTriggerRegistry(redRoot);
      const redStarted: string[] = [];
      const redDeps = tickDeps({
        now: () => now, isolate: null, postCard: async () => 'card',
        launcher: {
          root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
          async start(row) { redStarted.push(row.graphId); return { pid: 3000 + redStarted.length, pidStartedAt: now.toISOString() }; },
        },
      }, repo, redRoot);
      redDeps.tickLimit = 6;
      redDeps.tickShort = undefined;
      const redStages = new Map(redDeps.tickStages);
      redStages.delete(judge.graphId);
      redDeps.tickStages = redStages;
      redDeps.vars.seatState = redRoot;
      async function redFire(graphId: string) {
        const { row } = registerTrigger(redDb, graphId === judge.graphId ? judge : { ...judge, graphId, owner: graphId, group: graphId }, { now, packageRoot: repo });
        if (row.stage !== 'live') throw Error(`Expected ${graphId} stage live, observed ${row.stage}.`);
        requestFire(redDb, graphId, now);
        return tickTriggers(redDb, redDeps, { only: graphId });
      }
      try {
        for (let i = 0; i < 6; i++) {
          const events = await redFire('ordinary-' + i);
          if (redStarted[i] !== 'ordinary-' + i)
            return { ok: false, diff: `Expected control ordinary-${i} launched, observed ${JSON.stringify(events)}.` };
        }
        const withoutJudgeShare = await redFire(judge.graphId);
        const refusal = withoutJudgeShare.find(e => e.event === 'deferred');
        if (!refusal?.detail?.includes('run_concurrency.tick_spawn: 6/6 children'))
          return { ok: false, diff: `Expected removing judge stage share to defer at ordinary tick_spawn 6/6, observed ${JSON.stringify(withoutJudgeShare)}.` };
      } finally { redDb.close(); }
      // A long judge run cannot accidentally take the short lane if its dedicated share is removed.
      db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, ended_at, timeout_sec, status, input_json)
        VALUES ('old-judge', 'judge-butler', ?, 1, 'old-judge', 'g', ?, ?, 1800, 'done', '{}')`)
        .run('2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', '2026-12-19T00:02:00.000Z');
      const events = await fire(judge.graphId);
      if (started[6] !== judge.graphId || !events.some(e => e.event === 'launched'))
        return { ok: false, diff: `Expected judge launch at 6/6, observed ${started[6] ?? 'no launch'}.\n${JSON.stringify(events)}` };
      let report: { signed?: unknown; budget?: { phases?: unknown } };
      try { report = JSON.parse(readFileSync(judge.goal.path.replace('{stateRoot}', ctx.universeRoot), 'utf8')); }
      catch (error) { return { ok: false, diff: `Expected a real judge report at 6/6, observed no report.\n${String(error)}\n${JSON.stringify(judgeResult)}` }; }
      if (JSON.stringify(report.signed) !== '["SIM-1"]' || cell.status !== 'green' || !report.budget?.phases)
        return { ok: false, diff: `Expected SIM-1 signed green with budget phases, observed cell ${cell.status} and report ${JSON.stringify(report)}.` };
      // The overflow is another long ordinary job, not an unseen short job.
      db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, ended_at, timeout_sec, status, input_json)
        VALUES ('old-overflow', 'overflow', ?, 1, 'old-overflow', 'g', ?, ?, 1800, 'done', '{}')`)
        .run('2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', '2026-12-19T00:02:00.000Z');
      const overflow = await fire('overflow');
      if (started.length !== 7 || !overflow.some(e => e.event === 'deferred' && e.detail?.includes('run_concurrency.tick_spawn: 6/6 children')))
        return { ok: false, diff: `Expected ordinary overflow deferred at 6/6 with seven starts, observed ${started.length} starts.\n${JSON.stringify(overflow)}` };
    } finally { db.close(); }

    // Independently saturate the actual configured limit, not the incident override.
    if (!Number.isInteger(configuredLimit) || configuredLimit! <= 0)
      return { ok: false, diff: `Expected a positive configured tickLimit, observed ${configuredLimit}.` };
    const limit = configuredLimit!;
    const configuredRoot = join(ctx.universeRoot, 'configured-limit');
    const configuredDb = openTriggerRegistry(configuredRoot);
    const configuredStarted: string[] = [];
    const configuredDeps = tickDeps({
      now: () => now, isolate: null, postCard: async () => 'card',
      launcher: {
        root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
        async start(row) {
          configuredStarted.push(row.graphId);
          return { pid: 2000 + configuredStarted.length, pidStartedAt: now.toISOString() };
        },
      },
    }, repo, ctx.universeRoot);
    configuredDeps.vars.seatState = ctx.universeRoot;
    async function configuredFire(graphId: string) {
      const { row } = registerTrigger(configuredDb, graphId === judge.graphId ? judge : { ...judge, graphId, owner: graphId, group: graphId }, { now, packageRoot: repo });
      if (row.stage !== 'live') throw Error(`Expected ${graphId} stage live, observed ${row.stage}.`);
      requestFire(configuredDb, graphId, now);
      const events = await tickTriggers(configuredDb, configuredDeps, { only: graphId });
      ctx.recorder.event('trigger.tick.configured', { graphId, events });
      return events;
    }
    try {
      for (let i = 0; i < limit; i++) {
        const events = await configuredFire('ordinary-' + i);
        if (configuredStarted[i] !== 'ordinary-' + i)
          return { ok: false, diff: `Failed to fill configured ordinary slot ${i + 1}/${limit}: ${JSON.stringify(events)}` };
        now.setTime(now.getTime() + 91_000);
      }
      // Mark judge and overflow as long jobs so neither can bypass the ordinary cap via the short lane.
      for (const graphId of [judge.graphId, 'overflow']) {
        configuredDb.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, ended_at, timeout_sec, status, input_json)
          VALUES (?, ?, ?, 1, ?, 'g', ?, ?, 1800, 'done', '{}')`)
          .run(`old-${graphId}`, graphId, '2026-12-19T00:00:00.000Z', `old-${graphId}`, '2026-12-19T00:00:00.000Z', '2026-12-19T00:02:00.000Z');
      }
      const judgeEvents = await configuredFire(judge.graphId);
      if (configuredStarted[limit] !== judge.graphId || !judgeEvents.some(e => e.event === 'launched'))
        return { ok: false, diff: `Expected judge launch at configured ${limit}/${limit}: ${JSON.stringify(judgeEvents)}` };
      const overflow = await configuredFire('overflow');
      if (configuredStarted.length !== limit + 1 || !overflow.some(e => e.event === 'deferred' && e.detail?.includes(`run_concurrency.tick_spawn: ${limit}/${limit} children`)))
        return { ok: false, diff: `Expected overflow deferred at configured ${limit}/${limit}: ${JSON.stringify(overflow)}` };
    } finally { configuredDb.close(); }

    // #48804: the admission cap is per supervisor group, independent of owner.
    const groups = openTriggerRegistry(join(ctx.universeRoot, 'group-admission'));
    try {
      const cap = loadRunTimeoutPolicy().startRate!.groups!.sizeWarn;
      const cron = (graphId: string, group: string) => ({ ...triggerDeclDefaults(), graphId, file: 'graphs/triggers/sim.yaml', owner: 'OP', supervisor: 'guardian', group, cron: '0 0 * * *', timeZone: 'UTC', goal: { kind: 'file-mtime' as const, path: join(ctx.universeRoot, graphId) } });
      for (let i = 0; i < cap; i++) registerTrigger(groups, cron(`base-${i}`, 'GUARDIAN'));
      let rejection = '';
      try { registerTrigger(groups, cron('too-many', 'GUARDIAN')); } catch (error) { rejection = String(error); }
      if (!rejection.includes('TriggerGroupFull')) return { ok: false, diff: `Expected group member ${cap + 1} rejected with TriggerGroupFull, observed ${rejection || 'registration accepted'}.` };
      const separate = registerTrigger(groups, cron('other-group', 'GUARDIAN/world'));
      if (!separate.created || separate.row.stage !== 'live') return { ok: false, diff: `Expected separate group registration live, observed ${JSON.stringify(separate)}.` };
    } finally { groups.close(); }
    return { ok: true };
  },
}];
