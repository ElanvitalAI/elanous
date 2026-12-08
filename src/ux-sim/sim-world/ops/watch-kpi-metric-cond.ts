import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgRequirementCommands } from '../../../cli/msg-requirement-cli.js';
import { registerMsgWaitForCommands } from '../../../cli/msg-wait-for-cli.js';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { defaultWaitProbes } from '../../../msg/self-timer-watch.js';
import { emptyStore, readStore, requirementStorePath, seedRequirements, writeStore } from '../../../op-requirements/requirement-loop.js';
import type { SimWorldScenario } from '../types.js';

const metric = 'idle_hands_with_ready_cells';
const condition = `kpi:${metric}<=0`;
const seat = 'SIM-OP';

const kpiWaitScenario: SimWorldScenario = {
  id: 'WATCH-KPI-METRIC-COND',
  title: 'A KPI wait closes its commitment once with measured zero and tick evidence',
  async run(ctx) {
    const root = ctx.universeRoot;
    const armedAt = '2026-12-07T00:00:01.000Z';
    const observedAt = '2026-12-07T00:00:02.000Z';
    const now = () => new Date(armedAt);
    const reqPath = requirementStorePath(root, seat);
    const store = emptyStore();
    seedRequirements(store, { directives: [{ turnId: 'idle-hands', text: 'Resolve idle hands with ready cells', refs: [`metric:${metric}`] }] }, armedAt);
    writeStore(reqPath, store);
    const errors: string[] = [];
    const notices: string[] = [];
    const output: string[] = [];
    const out = { log: (line: string) => output.push(line), error: (line: string) => errors.push(line) };
    const program = new Command().exitOverride();
    const msg = program.command('msg');
    registerMsgRequirementCommands(msg, { out, stateRoot: () => root, now, setExitCode: code => errors.push(`exit ${code}`) });
    const ledgerRoot = join(root, 'commitments');
    const ledger = new CommitmentLedger({ root: ledgerRoot, emit: () => {}, now });
    registerMsgWaitForCommands(msg, { out, setExitCode: code => errors.push(`exit ${code}`), timer: {
      ledger, root: join(ledgerRoot, 'wakers'), now: () => new Date(observedAt), probes: defaultWaitProbes(root),
      emit: () => {}, postNotice: async (_seat, body) => notices.push(body),
    } });
    const run = (...args: string[]) => program.parseAsync(['node', 'eln', 'msg', ...args]);
    await run('req', 'wait', 'ceo:idle-hands', '--seat', seat, '--condition', condition);
    const wait = readStore(reqPath).requirements[0]?.waitFor;
    if (errors.length || wait?.condition !== 'kpi:idle_hands_with_ready_cells<=0') return { ok: false, diff: `KPI wait was not armed: ${errors.join(', ')}` };
    await run('wait-for', condition, '--notify', seat, '--commitment', wait.commitmentId, '--arm-only', '--json');
    if (errors.length || JSON.parse(output.at(-1) ?? '{}').outcome !== 'merged') {
      return { ok: false, diff: 'wait-for should accept the KPI condition and reuse the armed wait' };
    }
    const initial = ledger.get(seat, wait.commitmentId);
    if (initial?.status !== 'open') return { ok: false, diff: 'Commitment should start open' };

    const home = join(root, 'loop-agents', 'dsp');
    mkdirSync(home, { recursive: true });
    const sample = (value: number | null, at: string) => {
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ id: 'dsp', at, kpi: value, level: 'live' }));
      ctx.recorder.event('kpi-sample', { metric, value, at });
    };
    await run('wait-tick', '--seat', seat);
    sample(0, '2026-12-07T00:00:00.000Z');
    await run('wait-tick', '--seat', seat);
    sample(null, observedAt);
    await run('wait-tick', '--seat', seat);
    sample(1, observedAt);
    await run('wait-tick', '--seat', seat);
    if (ledger.get(seat, wait.commitmentId)?.status !== 'open' ||
        output.filter(line => line.startsWith('pending ')).length !== 4) {
      return { ok: false, diff: 'Missing, stale, unknown, and above-target KPI samples must leave the commitment pending' };
    }

    sample(0, observedAt);
    await run('wait-tick', '--seat', seat);
    await run('wait-tick', '--seat', seat);
    const closed = ledger.get(seat, wait.commitmentId);
    ctx.recorder.event('kpi-commitment', { status: closed?.status, evidence: closed?.doneEvidence, notices: notices.length });
    const evidence = 'KPI idle_hands_with_ready_cells = 0 (target <= 0; loop:dsp/last-tick.json, 2026-12-07T00:00:02.000Z)';
    if (errors.length || closed?.status !== 'done' || !closed.doneEvidence?.includes(evidence) || notices.length !== 1) {
      return { ok: false, diff: `Expected one evidenced closure, got ${JSON.stringify({ closed, notices, errors })}` };
    }
    return { ok: true };
  },
};

export const simWorldScenarios = [kpiWaitScenario];
