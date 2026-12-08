// BRAIN-HOLD-INVALID-SIGNAL — file observations through the quota reader, ledger and live brain door.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readQuotaSignalSnapshot, writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { debug } from '../../../debug/log.js';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import { loadBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-HOLD-INVALID-SIGNAL',
  title: 'Invalid quota observations leave healthy accounts eligible',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-07T12:00:00Z');
    const host = `${ctx.scenarioId.toLowerCase()}-reporter`;
    const reader = `${ctx.scenarioId.toLowerCase()}-reader`;
    const provider = loadBrainDoorPolicy().policy?.providers['openai-codex']?.usage;
    if (!provider) throw new Error('Codex usage provider missing from brain-door policy');
    const accounts = Array.from({ length: 3 }, (_, i) => `fixture-${i}`);
    const candidates = accounts.map(account => ({
      id: account, model: ctx.scenarioId, accounts: [account], provider, billing: 'subscription' as const, signin: null,
    }));
    const ledgerPath = join(root, 'brain-events.jsonl');
    const buildDoor = (used: readonly number[] = []) => new BrainDoor({
      ledgerPath,
      now: () => now,
      append: fact => recordBrainObservation(fact, ledgerPath),
      gradeSteps: () => [],
      buildFacts: () => ({
        usage: used.map((usedPercent, i) => ({ provider, account: accounts[i]!, status: 'ok', usedPercent })),
        caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {},
      }),
    });
    const reporter = buildDoor();
    const dir = join(root, 'budget');
    const signalPath = (home: string) => {
      const file = readdirSync(dir).map(name => join(dir, name)).find(path =>
        JSON.parse(readFileSync(path, 'utf8')).measuredHome === home);
      if (!file) throw new Error('Expected a persisted signal for the fixture home');
      return file;
    };
    const warnings: string[] = [];
    const unregister = debug.registerSink({ name: 'quota-observation-fixture', emit: entry => {
      if (entry.category === 'brain-door' && entry.event === 'observation error (no hold)' && entry.level === 'warn') {
        const data = entry.data as { reason: string };
        warnings.push(data.reason);
      }
    } });
    try {
      const reportRead = (candidate: typeof candidates[number], home: string) => {
        try { readQuotaSignalSnapshot(now, home, { root }); }
        catch (error) {
          if (!(error instanceof Error)) throw error;
          return reporter.report({ host, candidate: { ...candidate, account: candidate.id }, consumer: ctx.scenarioId,
            result: { ok: false, error: error.message } }).class;
        }
        return 'ok';
      };
      const classes = candidates.map(candidate => {
        const home = join(root, candidate.id);
        writeQuotaSignal(undefined, 17, home, { root });
        const file = signalPath(home);
        const state = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(file, JSON.stringify({ ...state, observedAt: '2026-12-07T13:00:00Z' }));
        return reportRead(candidate, home);
      });
      const askEach = (door: BrainDoor) => candidates.map(candidate =>
        door.ask({ role: 'review', host: reader, candidates: [candidate] }));
      const healthy = askEach(buildDoor());
      const capped = askEach(buildDoor([17, 95, 66]));
      const first = candidates[0]!;
      const home = join(root, first.id);
      writeFileSync(signalPath(home), '{"measuredHome":');
      const corrupt = reportRead(first, home);
      const after = askEach(buildDoor()).filter(choice => choice.ok).length;
      const eligible = healthy.filter(choice => choice.ok).length;
      const heldByCap = capped.flatMap(choice => choice.skipped.map(row => row.why));
      const warn = warnings.filter(reason => reason === 'file corrupt').length;
      ctx.recorder.event('quota-observation-verdict', { classes, eligible, heldByCap, corrupt, warn, after });
      const edges = [
        classes.join(',') === 'unknown,unknown,unknown' && eligible === 3,
        capped[0]?.ok === true && capped[1]?.ok === false && capped[2]?.ok === true &&
          heldByCap[0]?.endsWith('95% used ≥ cap 95%'),
        corrupt === 'unknown' && warn === 1 && after === 3,
      ];
      const completed = edges.filter(Boolean).length;
      ctx.recorder.event('simkit.metric', { tasks: 3, completed });
      return completed === 3 ? { ok: true } : { ok: false, diff: JSON.stringify({ classes, eligible, heldByCap, corrupt, warn, after }) };
    } finally {
      unregister();
    }
  },
}];
