import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { boardingEnvelope, loadLandTrainPolicyFile, sh, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { checkLanded, postFailure } from '../../../land-graph/train/post-pregate.js';
import { opTickets } from '../../../land-graph/train/pregate-waiver.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CROWN-FAST-LANE-PREGATE-WAIVER-PROOF', title: 'OP deferral preserves combined checks and repairs forward',
  async run({ universeRoot: root, recorder, seed }) {
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root, 'flag');
    try {
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile()), timeoutMs = policy.check.timeoutSec * 1000;
      const git = async (...args: string[]) => (await sh('git', args, { cwd: root, timeoutMs })).out.trim();
      await git('init', '-q');
      writeFileSync(join(root, 'focus.test.ts'), "import { test, expect } from 'bun:test'; test('focused', () => expect(1).toBe(2));");
      await git('add', 'focus.test.ts');
      await git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'fixture');
      const head = await git('rev-parse', 'HEAD');
      await git('update-ref', 'refs/remotes/origin/main', head);
      const rr = join(root, 'review-results'), queue = fileQueueStore(join(root, 'queue'));
      mkdirSync(rr, { recursive: true });
      const info = { head, state: 'OPEN', draft: false, roundCap: false };
      for (const pr of [1, 3, 4, 5]) writeFileSync(join(rr, `opwaiver-${pr}-${head.slice(0, 12)}.json`),
        JSON.stringify({ pr, headCommit: head, waiver: { by: pr === 3 ? 'TC' : 'OP', pregate: 'post-land',
          headTestRun: { sha: pr === 4 ? 'stale' : head, fail: pr === 5 ? 1 : 0 } } }));
      const op = opTickets(root, policy.intake.opPostLand === true);
      const rows: Record<string, unknown>[] = [], ledger = (e: Record<string, unknown>) => { rows.push(e); };
      await createGreenIntake({ op, dir: join(root, 'GREEN'), queue, ledger, ledgerFile: join(root, 'ledger'),
        readCurrent: () => info, facts: async () => new Map([1,2,3,4,5].map(n => [n, info])) },
        { cap: policy.intake.greenReadmitCap!, tickMs: 1, windowMs: timeoutMs }).sweep();
      const board = (number: number) => boardingEnvelope(defaultLandDeps({ stateRoot: root, reviewHold: () => ({ admit: true, via: 'clear', why: 'reviewed' }) }),
        { repo: root } as LivePaths, { ...info, state: 'OPEN', number, base: 'main', title: 'fixture', author: 'OP', files: ['focus.test.ts'] }, { receipt: null });
      const admission = board(1);
      if (parseQueue(queue.snapshot()).map(c => c.pr).join() !== '1' || admission.lane !== 'board' || board(2).lane !== 'receipt')
        return { ok: false, diff: 'Expected only the OP exact-head waiver to board: ' + queue.snapshot() + admission.lane };
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! }, cells: string[] = [], order: string[] = [];
      const red = seed === 2;
      const result = await runLandTrain([{ pr: 1, head, receipt: admission.receipt, files: ['focus.test.ts'], changedLines: 1, priorRefusals: 0 }], {
        ledger, now: Date.now, main: async () => head, build: async (_, cars) => ({ commit: head, merged: [...cars], conflicts: [] }),
        verifyReceipt: async () => board(1).lane === 'board' ? { reviewRequired: false } : { why: 'missing waiver' },
        check: async (_, __, ___, opts) => { order.push(String(opts.isolation)); return { verdict: red ? 'red' : 'green', detail: 'fixture' }; },
        land: async (_, receipt) => { order.push(receipt.checks); return { landed: true, mergeSha: head, detail: 'merged' }; },
        deferredCheck: (car, sha) => checkLanded(car, sha, root, timeoutMs, async (cmd, args, opts) => {
          if (args.includes('core-proof')) return { rc: 0, out: 'contract-scene: CELL·land/SCENE' };
          if (args.includes('contract-scenes')) { order.push(args.at(-1)!); return { rc: 0, out: 'green' }; }
          const r = await sh(cmd, args, opts);
          if (args[0] === 'test' && r.rc === 1 && r.out.includes('focused')) order.push('focused-red');
          return r;
        }),
        deferredFailure: (car, detail) => postFailure(car, detail, { policy: loadRepairCellPolicy,
          board: () => ({ version: '0.4.22', ids: new Set() }), add: (_, item) => cells.push(item.id) }, io),
      }, policy, { root });
      const incidents = readIncidents(io).map(i => i.owner);
      const obs = { order, cells, incidents, landed: result.landed.length, rows: rows.filter(r => r.event === 'train.post-pregate') };
      recorder.event('train.waiver', obs);
      const ok = red ? order.length > 0 && order.every(v => v === 'true') && !obs.landed && !cells.length && !incidents.length
        : order.join() === 'true,ratchet+tsc+isolation,focused-red,CELL·land/SCENE' && obs.landed === 1 && cells.join() === 'POST-LAND-PREGATE-1'
          && incidents.join() === 'TRAIN-MANAGER' && rows.some(r => r.event === 'train.landed' && r.pregate === 'post-land');
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(obs) };
    } finally { if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
