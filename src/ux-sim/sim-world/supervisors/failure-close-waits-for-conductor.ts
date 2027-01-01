// FAILURE-CLOSE-WAITS-FOR-CONDUCTOR — Closing a fixed failure record waits for the conductor's ledger instead of failing
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { closeFailure, failures, recordFailure, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { closeQueueFiles } from '../../../kit/fleet-conductor/close-queue.js';
import { conductorDir } from '../../../kit/failure-inbox/close-evidence.js';
import { dropConductorLock, takeConductorLock } from '../../../kit/fleet-conductor/conductor-lock.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const failureFile = 'test/failure-close.test.ts';
const readOriginMain = (): { commit?: string; failure?: string } => {
  const result = spawnSync('git', ['rev-parse', 'origin/main'], { cwd: process.cwd(), encoding: 'utf8' });
  const commit = result.status === 0 && typeof result.stdout === 'string' ? result.stdout.trim() : '';
  if (/^[0-9a-f]{40}$/i.test(commit)) return { commit };
  const detail = result.error ? String(result.error) : typeof result.stderr === 'string' ? result.stderr.trim() : '';
  return { failure: detail || `git rev-parse origin/main failed (status ${String(result.status)})` };
};
const makeRecord = (root: string, receipts: string, tag: string, now: number, main: string) =>{
  const ref = `${failureFile} > ${tag} case`;
  const receipt = join(receipts, `${tag}.json`);
  writeFileSync(receipt, JSON.stringify([{ file: failureFile, host: 'sim-host', main, cases: { [ref]: 'pass' } }]));
  const id = recordFailure(`Failure in ${tag} test`, {
    kind: 'test', ref, by: 'sim-scene', head: main, evidence: 'reproduced failure',
  }, root, now);
  return { id, proof: `test green ${receipt}` };
};

const runReceiptChecks = async (ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> => {
  const dir = mkdtempSync(join(ctx.universeRoot, 'failure-close-waits-'));
  const errors: string[] = [];
  const check = (id: string, name: string, expected: string, observed: string) => {
    const ok = expected === observed;
    ctx.recorder.event('failure-close-check', { id, name, expected, observed, ok });
    if (!ok) errors.push(`${id} ${name}: expected ${expected}, observed ${observed}`);
  };
  try {
    const mainResult = readOriginMain();
    const main = mainResult.commit ?? '';
    if (!main) return simWorldFailure(mainResult.failure ?? 'fixture main commit unavailable', 'fixture main commit unavailable');
    const now = Date.now();
    const receiptDir = join(dir, 'receipts');
    mkdirSync(receiptDir);
    const root = (name: string) => join(dir, name);
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register: () => {} };
    const apply = async (name: string, duplicate = false) => {
      const state = root(name);
      const item = makeRecord(state, receiptDir, name, now, main);
      const ledger = conductorDir(state);
      const runId = `sim-conductor-${name}`;
      const held = takeConductorLock({ dir: ledger, runId, now: new Date(now), staleMin: 60, pid: process.pid });
      if (!held.ok) throw new Error(`could not hold conductor fixture lock: ${held.holder}`);
      const attempts: string[] = [];
      try {
        for (let i = 0; i < (duplicate ? 2 : 1); i++) {
          try {
            const git: GitRun = () => ({ status: 0, stdout: '', stderr: '' });
            const row = await closeFailure(item.id, item.proof, state, now, { git });
            attempts.push(row.pendingClose || row.pendingProof ? 'waiting' : row.closed === undefined ? 'open' : 'closed');
          } catch (error) {
            attempts.push(`refused: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      } finally { dropConductorLock(ledger, runId); }
      return { state, item, attempts };
    };

    // C1: one close requested while the tick owns the ledger is applied by the next sweep, with no second close command.
    const c1 = await apply('single-request');
    await sweepFailures(c1.state, now + 1_000, helpers);
    const c1Row = failures(c1.state).find(row => row.id === c1.item.id);
    check('C1', 'one waiting close applied by next run', 'closed with original proof',
      c1Row?.closed !== undefined && c1Row.proof === c1.item.proof && !c1Row.pendingClose
        ? 'closed with original proof'
        : c1.attempts[0] === 'waiting' ? 'not applied by next run' : c1.attempts[0] ?? 'no close result');

    // E1: a new occurrence changes the evidence fingerprint; the queued request is refused with a durable reason.
    const edge = await apply('changed-record');
    recordFailure('Failure in changed-record test', {
      kind: 'test', ref: `${failureFile} > changed-record case`, by: 'sim-scene', head: main, evidence: 'updated failure evidence',
    }, edge.state, now + 1);
    nodeHarvest({ dir: conductorDir(edge.state), now: new Date(now + 1_000), policy: loadFleetConductorPolicy(), runId: 'edge-harvest', ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts });
    const refused = failures(edge.state).find(row => row.id === edge.item.id);
    check('E1', 'changed record refused with reason', 'refused',
      refused?.closed === undefined && refused?.error?.includes('Record changed while waiting to close') ? 'refused' : refused?.error ?? 'not refused');

    // U1: two requests for one record remain one close after the lock is released and a single sweep runs.
    const duplicate = await apply('duplicate-request', true);
    await sweepFailures(duplicate.state, now + 1_000, helpers);
    const finalRow = failures(duplicate.state).find(row => row.id === duplicate.item.id);
    const closeRevisions = readFileSync(join(duplicate.state, 'failure-inbox.jsonl'), 'utf8').split('\n').filter(line => {
      if (!line) return false;
      const row = JSON.parse(line) as { id: string; closed?: number; proof?: string };
      return row.id === duplicate.item.id && row.closed !== undefined && row.proof === duplicate.item.proof;
    }).length;
    check('U1', 'two requests produce one close', 'one close revision',
      finalRow?.closed !== undefined && !finalRow.pendingClose && closeRevisions === 1
        ? 'one close revision'
        : `${closeRevisions} close revisions`);

    return errors.length ? simWorldFailure(errors.join('\n'), 'close-waits-for-conductor contract') : { ok: true };
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAILURE-CLOSE-WAITS-FOR-CONDUCTOR',
    title: "Closing a fixed failure record waits for the conductor's ledger instead of failing",
    async run(ctx) {
      const root = ctx.universeRoot;
      try {
        const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        const lock = join(dir, 'conductor.lock');
        const t0 = Date.now();
        const receiptDir = mkdtempSync(join(ctx.universeRoot, 'failure-close-receipts-'));
        const mainResult = readOriginMain();
        const main = mainResult.commit;
        if (!main) throw Error(mainResult.failure ?? 'fixture main commit unavailable');
        const testGit: GitRun = () => ({ status: 0, stdout: '', stderr: '' });
        const writeReceipt = (name: string, tag: string): void => writeFileSync(join(receiptDir, name), JSON.stringify([{
          file: tag === 'writer-worker' ? 'test/writer-close.test.ts' : failureFile, host: 'sim-host', main, cases: { [`${tag === 'writer-worker' ? 'test/writer-close.test.ts' : failureFile} > ${tag} case`]: 'pass' },
        }]));
        const closeWithReceipt = async (id: string, name: string, tag: string, at: number) => {
          writeReceipt(name, tag);
          const cwd = process.cwd();
          process.chdir(receiptDir);
          try { return await closeFailure(id, `test green ${name}`, root, at, { git: testGit }); }
          catch (error) { console.error(`closeWithReceipt ${name}:`, error); throw error; }
          finally { process.chdir(cwd); }
        };
        const hold = (at: number): void => {
          mkdirSync(dir, { recursive: true });
          writeFileSync(lock, JSON.stringify({ run: 'conductor-tick', at: new Date(at).toISOString() }));
        };
        const helpers = { brain: async () => 'P0 medium STRUCTURAL', register: () => {}, mainGit: testGit };
        const row = (id: string) => failures(root).find(r => r.id === id)!;
        const goals = () => readLedger({ dir }).goals;
        const harvest = (at: number): void => {
          nodeHarvest({
            dir,
            now: new Date(at),
            policy: loadFleetConductorPolicy(),
            runId: 'conductor-next',
            ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts,
          });
        };

        // C1 + Live: close asked during a conductor tick waits, then is applied by the next run without a second command
        const a = await submitFailure('Export worker stalled', { kind: 'test', ref: `${failureFile} > export-worker case` }, root, t0);
        await sweepFailures(root, t0 + 100, helpers);
        const goalA = row(a.id).goalId!;
        assert.equal(goals()[goalA]?.status, 'verified');

        hold(t0 + 200);
        const pendingA = await closeWithReceipt(a.id, 'receipt-a', 'export-worker', t0 + 300);
        assert.equal(pendingA.closed, undefined);
        assert.equal(pendingA.pendingProof, 'test green receipt-a');
        assert.equal(row(a.id).error, 'conductor run conductor-tick holds the ledger');
        assert.equal(goals()[goalA]?.status, 'verified');
        assert.equal(closeQueueFiles(dir), 1);

        rmSync(lock);
        harvest(t0 + 400);
        assert.equal(row(a.id).status, 'closed');
        assert.equal(row(a.id).proof, 'test green receipt-a');
        assert.equal(row(a.id).pendingProof, undefined);
        assert.equal(row(a.id).error, undefined);
        assert.equal(goals()[goalA]?.status, 'done');
        assert.equal(goals()[goalA]?.summary, 'test green receipt-a');
        assert.equal(closeQueueFiles(dir), 0);
        ctx.recorder.event('c1.applied', { id: a.id, goal: goalA });

        // E1: the record changed in between (failure repeated) -> refused with the reason
        const b = await submitFailure('Parser worker stalled', { kind: 'test', ref: `${failureFile} > parser-worker case` }, root, t0 + 500);
        await sweepFailures(root, t0 + 600, helpers);
        const goalB = row(b.id).goalId!;

        hold(t0 + 700);
        await closeWithReceipt(b.id, 'receipt-b', 'parser-worker', t0 + 800);
        await submitFailure('Parser worker stalled', { kind: 'test', ref: `${failureFile} > parser-worker case` }, root, t0 + 900);
        assert.equal(row(b.id).count, 2);

        rmSync(lock);
        harvest(t0 + 1000);
        assert.equal(row(b.id).closed, undefined);
        assert.equal(row(b.id).pendingProof, undefined);
        assert.match(row(b.id).error ?? '', /Record changed while waiting to close/u);
        assert.equal(goals()[goalB]?.status, 'verified');
        assert.equal(closeQueueFiles(dir), 0);
        ctx.recorder.event('e1.refused', { id: b.id, error: row(b.id).error });

        // U1: two requests for the same record while the ledger is held -> applied once cleanly
        const c = await submitFailure('Writer worker stalled', { kind: 'test', ref: 'test/writer-close.test.ts > writer-worker case' }, root, t0 + 1100);
        await sweepFailures(root, t0 + 1200, helpers);
        const goalC = row(c.id).goalId!;

        hold(t0 + 1300);
        await closeWithReceipt(c.id, 'receipt-c-1', 'writer-worker', t0 + 1400);
        await closeWithReceipt(c.id, 'receipt-c-2', 'writer-worker', t0 + 1500);
        assert.equal(closeQueueFiles(dir), 2);

        rmSync(lock);
        harvest(t0 + 1600);
        assert.equal(row(c.id).status, 'closed');
        assert.equal(row(c.id).proof, 'test green receipt-c-2');
        assert.equal(row(c.id).error, undefined);
        assert.equal(goals()[goalC]?.status, 'done');
        assert.equal(goals()[goalC]?.summary, 'test green receipt-c-2');
        assert.equal(closeQueueFiles(dir), 0);
        ctx.recorder.event('u1.deduped', { id: c.id, goal: goalC });

        const receiptChecks = await runReceiptChecks(ctx);
        if (!receiptChecks.ok) return simWorldFailure(receiptChecks.diff ?? 'receipt checks failed', receiptChecks.reason);
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'FAILURE-CLOSE-WAITS-FOR-CONDUCTOR failed');
      }
    },
  },
];
