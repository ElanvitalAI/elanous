import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerTarget, liveContext } from '../../../judge-butler/live.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { judgeCell, type PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import * as store from '../../../release-loop/feature-store.js';
import { decideJudgeStage } from '../../../kit/judge-queue/stage-owner.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SEES-LANDED-YELLOW',
  title: 'After the cut the judge follows the moved cells, and waiting cells always ask for bodies',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-board'), hq = join(root, 'hq');
    const [now, next] = ['0.9.1', '0.9.2'];
    const target = () => { const t = butlerTarget({ hqRoot: hq, ledgerRoot: root }); return [t.version, t.actable]; };
    const file = (version: string, name: string, body: unknown) => {
      mkdirSync(join(root, 'release', version), { recursive: true });
      writeFileSync(join(root, 'release', version, name), JSON.stringify(body));
    };
    try {
      mkdirSync(hq, { recursive: true });
      setBoard({ to: now, by: 'SIM', cause: 'start', ledgerRoot: root });
      writeSchedule(now, { cutAt: '2026-01-01T00:00:00.000Z' }, 'SIM', root);
      assert.deepEqual(target(), [now, true], 'a passed cut time without a cut keeps the board');
      writeSchedule(next, { cutAt: '2999-01-01T00:00:00.000Z' }, 'SIM', root);
      { const observed = target(); assert.deepEqual(observed, [now, true], `without cut evidence with a next board expected ${now}, observed ${JSON.stringify(observed)}`); }
      // Preserve the original no-next assertion in its own isolated ledger below.
      const noNextRoot = join(root, 'no-next');
      mkdirSync(join(noNextRoot, 'release', now), { recursive: true });
      setBoard({ to: now, by: 'SIM', cause: 'start', ledgerRoot: noNextRoot });
      writeSchedule(now, { cutAt: '2026-01-01T00:00:00.000Z' }, 'SIM', noNextRoot);
      writeFileSync(join(noNextRoot, 'release', now, 'cut.json'), JSON.stringify({ sha: 'a'.repeat(40) }));
      file(now, 'cut.json', { sha: 'a'.repeat(40) });
      { const t = butlerTarget({ hqRoot: hq, ledgerRoot: noNextRoot }); assert.deepEqual([t.version, t.actable], [now, true], 'no later board is scheduled'); }
      writeSchedule(next, { cutAt: '2999-01-01T00:00:00.000Z' }, 'SIM', root);
      assert.deepEqual(target(), [next, true], 'the cut moved the cells to the next board');
      setBoard({ to: next, by: 'SIM', cause: 'published', ledgerRoot: root });
      assert.deepEqual(target(), [next, true], 'the flip at publish changes nothing');
      file(next, 'release.json', { version: next, publishedAt: '2026-01-02T00:00:00.000Z' });
      assert.deepEqual(target(), [next, false], 'a published board is never acted on');

      // Exercise the shipped board loader and tick, not a reconstructed target/view.
      const home = join(ctx.universeRoot, 'tick-home'), ledger = join(home, '.elanous');
      const saved = { HOME: process.env.HOME, state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE,
        config: getElanousConfigDirOverride(), configSource: getElanousConfigDirOverrideSource() };
      try {
        process.env.HOME = home;
        process.env.ELANOUS_STATE_DIR = ledger;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        resetEffectiveInstanceRoot();
        setElanousConfigDir(ledger);
        mkdirSync(join(home, 'elanous-hq'), { recursive: true });
        setBoard({ to: now, by: 'SIM', cause: 'start', ledgerRoot: ledger });
        writeSchedule(now, { cutAt: '2999-01-01T00:00:00.000Z' }, 'SIM', ledger);
        writeSchedule(next, { cutAt: '2999-01-02T00:00:00.000Z' }, 'SIM', ledger);
        const head = 'b'.repeat(40), pr = 99999, id = 'SIM-LANDED';
        store.add(now, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`,
          updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'SIM' }, now, next);
        const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files: ['docs/example.md'], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: null, grade: 'L0', focusedExit: null } }]]);
        const tick = async (label: string, expectedVersion: string, expectedActable: boolean, expectedSigned: string[]) => {
          const live = liveContext(new Date());
          try {
            const loaded = live.view.cells.map(c => c.id);
            assert.deepEqual([live.view.version, live.view.actable, loaded], [expectedVersion, expectedActable, [id]],
              `${label}: expected board ${expectedVersion}, actable ${expectedActable}, cells [${id}], observed ${JSON.stringify([live.view.version, live.view.actable, loaded])}`);
            let cell = live.view.cells[0]!;
            const offered: string[] = [];
            const ports: ButlerPorts = { memory: fileMemory(join(ledger, `memory-${label}`)), merged: new Set([pr]),
              readCell: () => cell, freshFacts: () => facts,
              sign: (name, evidence) => { offered.push(name); cell = { ...cell, status: 'green', evidence }; },
              expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
            const result = await runTick({ ...live.view, prFacts: facts, holds: [], blocks: [], hands: [] }, ports, { signOnly: id });
            const judged = result.signRefused.map(r => r.cell);
            assert.deepEqual([offered, result.signed, judged], [[], [], expectedSigned],
              `${label}: expected signing assessment ${JSON.stringify(expectedSigned)} and no writes, observed ${JSON.stringify([judged, offered, result.signed])}; verdict ${JSON.stringify(judgeCell(cell, facts))}; report ${JSON.stringify(result)}`);
            if (expectedActable) {
              const why = result.signRefused.map(r => r.why);
              const expected = ['no completion rows: write C1, E1 and U1 with a scene that measures them'];
              assert.deepEqual(why, expected, `${label}: expected signing assessment reason ${JSON.stringify(expected)}, observed ${JSON.stringify(why)}`);
            }
            if (!expectedActable) {
              const cases = ports.memory.cases(20).map(c => ({ kind: c.kind, subject: c.subject, why: c.why }));
              const expected = [{ kind: 'off-target', subject: now, why: `${now} is already published` }];
              assert.deepEqual([result.planned, cases], [0, expected],
                `${label}: expected zero planned and ${JSON.stringify(expected)}, observed ${JSON.stringify([result.planned, cases])}`);
            }
            ctx.recorder.event('judge-tick', { label, version: live.view.version, actable: live.view.actable, loaded, signed: result.signed, notSigned: result.notSigned, refused: result.signRefused });
          } finally { live.close(); }
        };
        await tick('before-cut', now, true, [id]);
        writeSchedule(now, { cutAt: '2026-01-01T00:00:00.000Z' }, 'SIM', ledger);
        await tick('passed-cut-no-evidence', now, true, [id]);
        mkdirSync(join(ledger, 'release', now), { recursive: true });
        writeFileSync(join(ledger, 'release', now, 'cut.json'), JSON.stringify({ sha: 'a'.repeat(40) }));
        store.rolloverMoveYellow(now, next, 'SIM', 'cut', now, next);
        await tick('after-cut', next, true, [id]);
        // A new yellow on the published old board is deliberately not carried to the next board.
        store.move(id, next, now, 'SIM', now, next);
        store.set(now, id, { status: 'red' }, 'SIM', now, next);
        writeFileSync(join(ledger, 'release', now, 'release.json'), JSON.stringify({ version: now, publishedAt: '2026-01-02T00:00:00.000Z' }));
        store.set(now, id, { status: 'yellow' }, 'SIM', now, next);
        await tick('published-old', now, false, []);
      } finally {
        if (saved.HOME === undefined) delete process.env.HOME; else process.env.HOME = saved.HOME;
        if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
        if (saved.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = saved.source;
        resetEffectiveInstanceRoot();
        if (saved.config) setElanousConfigDir(saved.config, saved.configSource); else resetElanousConfigDir();
      }

      const per = opsNumber('judge-butler-shards.yaml#work_per_body'), max = opsNumber('judge-butler-shards.yaml#body_max');
      const bodies = (waitingCells: number) => decideJudgeStage({ waitingCells, evidenceBacklog: 0, cacheHitRatio: 1,
        availableBodies: max, busyBodies: 0, costLastHour: null }, new Date(0).toISOString()).bodyLimit;
      assert.deepEqual([0, 1, per * 3, per * max * 2].map(bodies), [0, 1, Math.min(3, max), max], 'bodies follow the waiting cells');
      ctx.recorder.event('judge-board', { now, next });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) {
        return { ok: false, reason: 'judge board or bodies', diff: `${error.message.split('\n')[0]}: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.` };
      }
      return { ok: false, reason: 'judge board or bodies', diff: `The scene expected a completed tick, observed ${String(error).replaceAll('\n', ' ')}.` };
    }
  },
}];
