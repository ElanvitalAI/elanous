import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { finisherDesk } from '../../../land-graph/finisher-desk.js';
import { jobKey, readBook, runFinisher, writeBook } from '../../../land-graph/finisher.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import * as birth from '../../../worker/capsule-pregate.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-PR-BIRTH-PREGATE-PROOF';
const head = 'a'.repeat(40);
const next = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'PR doors submit by head and one land tick supplies ten missing receipts',
  async run(ctx) {
    const root = join(ctx.universeRoot, id);
    mkdirSync(root, { recursive: true });
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = loadJobKinds();
    const submit = (pr: number, sha: string) => birth.submitPregateBirth(pr, sha, { store, kinds });
    let number = 0;
    let draft = false;
    let existing = false;
    let sha = head;
    const url = () => `https://github.com/joosung80/elanous-agent/pull/${number}`;
    const runner: CmdRunner = (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return { ok: true, out: url() };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { ok: true, out: existing ? url() : '' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return {
        ok: true, out: JSON.stringify({ number, state: 'OPEN', isDraft: draft, headRefOid: sha }),
      };
      return { ok: true, out: '' };
    };
    const manager = makePrManager(runner, undefined, undefined, submit);
    const upsert = () => manager.upsertPr({
      branch: `hand/${number}`, title: 'Synthetic hand PR', body: 'Proof', commitMessage: 'Proof', worktreePath: root,
    });
    const handTurn = () => birth.pregateHandTurnEnd(root, {
      readPr: async () => ({ number, state: 'OPEN', isDraft: draft, headRefOid: sha }),
      enqueue: submit,
    });
    for (number = 1; number < 5; number++) {
      const result = upsert();
      if (!result.ok) return { ok: false, reason: 'PR door refused', diff: JSON.stringify(result) };
    }
    await handTurn();
    const birthCount = store.list().length;
    number = 5;
    await handTurn();
    const repeatCount = store.list().length;
    number = 6;
    draft = true;
    if (!upsert().ok) return { ok: false, reason: 'draft PR door refused', diff: '' };
    await handTurn();
    const draftCount = store.list().length;
    number = 1;
    existing = true;
    draft = false;
    sha = next;
    await handTurn();
    if (!upsert().ok || !upsert().ok) return { ok: false, reason: 'head update refused', diff: '' };
    const headCount = store.list().length;
    sha = head;
    await handTurn();
    const staleCount = store.list().length;
    const newHead = store.list().find(job => job.params.pr === '1' && job.params.head === next);

    const prs: PrInfo[] = Array.from({ length: 10 }, (_, i) => ({
      number: 101 + i, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic PR', author: 'TC', files: ['src/x.ts'],
    }));
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const rehome = rehomeDesk(store, kinds, kinds.desk.submitPerTickMax, () => ({ stranded: false, why: '' }));
    let legacyLaunches = 0;
    const deps: LandDeps = {
      stateRoot: root, now: () => new Date('2026-12-11T00:00:00Z'), mode: 'live', slots: 2, org: { path: org },
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable',
      security: () => [], land: async () => ({ rc: 0, text: '' }), record: () => {}, post: () => {}, rehome,
      finisherDesk: finisherDesk(store, kinds, () => Date.parse('2026-12-11T00:00:00Z'), root),
      finisher: { alive: () => false, launchPregate: () => { legacyLaunches++; return { ok: false, why: 'unexpected legacy pregate' }; }, refresh: () => ({ result: 'busy' }) },
    };
    const tick = await tickLand(deps);
    const jobs = store.list();
    const finisherCount = jobs.filter(j => j.kind === 'pregate-light' && Number(j.params.pr) >= 101).length;
    const old = jobs.find(j => j.params.pr === '1' && j.params.head === head);
    const metrics = { birthCount, repeatCount, draftCount, headCount, staleCount, finisherCount, legacy: legacyLaunches, finisher: tick.finisher?.filter(x => x.kind === 'pregate' && x.state === 'queued').length ?? 0, old: old?.status };
    if (birthCount !== 5 || repeatCount !== 5 || draftCount !== 5 || headCount !== 6 || staleCount !== 6 || newHead?.status !== 'queued' || old?.status !== 'cancelled' || finisherCount !== 10 || metrics.legacy !== 0 || metrics.finisher !== 0) {
      return { ok: false, reason: 'PR birth or land tick job counts', diff: JSON.stringify(metrics) };
    }
    ctx.recorder.event('pregate-birth-counts', metrics);
    const finisherRoot = join(root, 'prior-pass-finisher');
    mkdirSync(finisherRoot, { recursive: true });
    const priorPassPr: PrInfo = {
      number: 201, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic prior-pass PR', author: 'TC', files: ['src/x.ts'],
    };
    const priorKey = jobKey(priorPassPr.number, priorPassPr.head, 'pregate');
    writeBook(finisherRoot, {
      jobs: {
        [priorKey]: {
          pr: priorPassPr.number,
          head: priorPassPr.head,
          kind: 'pregate',
          state: 'pass',
          at: '2026-12-10T23:00:00Z',
          settledAt: '2026-12-10T23:10:00Z',
          why: 'prior pass',
        },
      },
    }, Date.parse('2026-12-11T00:00:00Z'));
    const loadedBook = readBook(finisherRoot);
    let priorPassLaunches = 0;
    const finisherOutcomes = runFinisher(
      loadedBook,
      [{ pr: priorPassPr, kind: 'pregate', need: 'receipt' }],
      {
        stateRoot: finisherRoot,
        now: () => new Date('2026-12-11T00:00:00Z'),
        launchPregate: () => { priorPassLaunches++; return { ok: true, pid: 4242 }; },
        alive: () => false,
        hasReceipt: () => null,
        refresh: () => ({ result: 'busy' }),
      },
      true,
    );
    const priorOutcome = finisherOutcomes[0];
    if (priorPassLaunches !== 1 || priorOutcome?.state !== 'queued' || priorOutcome?.cached === true || loadedBook.jobs[priorKey]?.state !== 'running') {
      return {
        ok: false,
        reason: 'finisher did not relaunch prior-pass PR with missing receipt',
        diff: JSON.stringify({
          expected: { launches: 1, state: 'queued', cached: undefined, bookState: 'running' },
          observed: { launches: priorPassLaunches, state: priorOutcome?.state, cached: priorOutcome?.cached, bookState: loadedBook.jobs[priorKey]?.state },
        }),
      };
    }
    ctx.recorder.event('finisher-prior-pass-missing-receipt', {
      launches: priorPassLaunches,
      state: priorOutcome.state,
      bookState: loadedBook.jobs[priorKey]?.state,
    });
    return { ok: true };
  },
}];
