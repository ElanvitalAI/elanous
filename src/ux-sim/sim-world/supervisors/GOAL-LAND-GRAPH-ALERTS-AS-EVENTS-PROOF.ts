// LAND-GRAPH-ALERTS-AS-EVENTS: real train triggers through the live mail door into an isolated message store.
import { strict as assert } from 'node:assert';
import { appendFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { liveNoSpin } from '../../../land-graph/no-spin/live.js';
import { strikeLoop, fileQueueStore } from '../../../land-graph/train/queue.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const alertProof: SimWorldScenario = {
  id: 'GOAL-LAND-GRAPH-ALERTS-AS-EVENTS-PROOF', title: 'Repeated land failures and review caps emit informational events',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const ns = liveNoSpin({ stateRoot: ctx.universeRoot, repo: ctx.universeRoot });
      const rows: Record<string, unknown>[] = [];
      const failures: string[] = [];
      const measurements: string[] = [];
      const measure = (label: string, expected: unknown, run: () => void) => {
        try { run(); } catch (error) {
          const observed = error instanceof assert.AssertionError ? error.actual : String(error);
          measurements.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
        }
      };
      const ledgerFile = join(ctx.universeRoot, 'train.jsonl');
      const ledger = (row: Record<string, unknown>) => { rows.push(row); appendFileSync(ledgerFile, JSON.stringify(row) + '\n'); };
      const deps = { breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner, ledger };
      const read = () => {
        const db = new Database(join(ctx.universeRoot, 'msg', 'messages.db'), { readonly: true });
        try { return db.query('SELECT sender, recipient, kind, intent, needs_ack, correlation_id FROM msg_messages ORDER BY id').all(); }
        finally { db.close(); }
      };
      const t = Date.UTC(2026, 11, 9);
      strikeLoop(deps, 7, 'failure', t);
      strikeLoop(deps, 7, 'failure', t + 1);
      assert.equal(rows.filter(r => r.event === 'train.loop-card').length, 0);
      strikeLoop(deps, 7, 'failure', t + 2);
      measure('C1 message count after the third matching failure', 1, () => assert.equal(read().length, 1));
      strikeLoop(deps, 7, 'failure', t + 3);
      measure('C1 loop-card ledger count after the fourth matching failure', 1, () => assert.equal(rows.filter(r => r.event === 'train.loop-card').length, 1));
      measure('C1 message count after the fourth matching failure', 1, () => assert.equal(read().length, 1));
      // A changed cause resets the streak; two more occurrences are not three consecutive failures.
      strikeLoop(deps, 8, 'first', t);
      strikeLoop(deps, 8, 'second', t + 1);
      strikeLoop(deps, 8, 'second', t + 2);
      measure('E1 message count after a change of cause', 1, () => assert.equal(read().length, 1));
      const head = 'cccccccccccccccccccccccccccccccccccccccc';
      const dir = join(ctx.universeRoot, 'GREEN');
      const receipt = '9-cccccccccccc-sim';
      writePregateReceipt(join(dir, receipt), { pr: 9, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, receipt, 'receipt.json'), t / 1000, t / 1000);
      const roundVerdict = { pr: 9, head, verdict: 'split' as const, why: 'scope', findings: [],
        facts: { round: 6, findings: 1, new: 1, resolved: 1, repeated: 0, diffGrowth: null, diffGrown: false, reviewerDrift: false, mainTouchPerFile: null, classes: { core: 0, edge: 1, scope: 0, 'over-strict': 0, security4: 0, stale: 0 } },
        prescription: { actor: 'BRD', door: 'child cell', dueMin: 30, due: '2026-12-09T00:30:00.000Z', verify: 'child cell on the board' } };
      const pr = { head, state: 'OPEN', draft: false, roundCap: true, roundVerdict };
      const intakeDeps = { dir, queue: fileQueueStore(join(ctx.universeRoot, 'queue')), ledgerFile, now: () => t, readCurrent: () => pr,
        facts: async () => new Map([[9, pr]]), ledger, card: ns.card, loopOwner: ns.loopOwner };
      const limits = { cap: 2, tickMs: 1000, windowMs: 86400000 };
      await createGreenIntake(intakeDeps, limits).sweep();
      await createGreenIntake(intakeDeps, limits).sweep();
      const messages = read();
      ctx.recorder.event('land-alert-events', { messages });
      const check = (label: string, correlation: string, requestOnly = false) => {
        const row = (messages as Record<string, unknown>[]).find(m => m.correlation_id === correlation);
        const observed = requestOnly ? Object.entries({ kind: row?.kind, intent: row?.intent, 'waits for an answer': row?.needs_ack }).filter(([, value]) => value === 'request' || value === 1) : row && { kind: row.kind, intent: row.intent, needs_ack: row.needs_ack };
        const expected = requestOnly ? [] : { kind: 'event', intent: 'info', needs_ack: 0 };
        if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
      };
      for (const [name, correlation] of [['car 7', 'land-no-spin:car:7'], ['round cap 9', 'land-no-spin:round-cap:9:cccccccccccc']]) {
        const sent = (messages as Record<string, unknown>[]).filter(m => m.correlation_id === correlation).length;
        if (sent !== 1) failures.push(`U1 letters sent for ${name}: expected 1, observed ${sent}.`);
      }
      const unanswered = (messages as Record<string, unknown>[]).filter(m => m.needs_ack === 1).length;
      if (unanswered) failures.push(`E1 letters left waiting for an answer: expected 0, observed ${unanswered}.`);
      check('C1 kind, intent and acknowledgement flag for car 7', 'land-no-spin:car:7');
      check('E1 fields that ask for an answer, letter for car 7', 'land-no-spin:car:7', true);
      check('U1 kind, intent and acknowledgement flag for car 7', 'land-no-spin:car:7');
      check('C1 kind, intent and acknowledgement flag for round cap 9', 'land-no-spin:round-cap:9:cccccccccccc');
      check('E1 fields that ask for an answer, letter for round cap 9', 'land-no-spin:round-cap:9:cccccccccccc', true);
      check('U1 kind, intent and acknowledgement flag for round cap 9', 'land-no-spin:round-cap:9:cccccccccccc');
      try { assert.deepEqual(messages, [
        { sender: 'LAND-GRAPH', recipient: 'TRAIN-MANAGER', kind: 'event', intent: 'info', needs_ack: 0, correlation_id: 'land-no-spin:car:7' },
        { sender: 'LAND-GRAPH', recipient: 'BRD', kind: 'event', intent: 'info', needs_ack: 0, correlation_id: 'land-no-spin:round-cap:9:cccccccccccc' },
      ]); } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(`whole result: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.`);
      }
      try { assert.equal(rows.filter(r => r.event === 'train.round-cap-verdict').length, 1); } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(`C1 round-cap verdict ledger count after two sweeps: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.`);
      }
      if (failures.length || measurements.length) return simWorldFailure([...failures, ...measurements].join('\u2028'), 'Land alert delivery mismatch');
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(`C1 loop-card ledger count after two matching failures: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.`, 'Land alert delivery mismatch');
      throw error;
    } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [alertProof];
