// Failed obligation-ledger reads must remain unknown, even after a successful previous observation.
import { mkdirSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W5',
  title: 'Failed obligation ledger reads remain unmeasured',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const home = agentHome(stateRoot, 'admin');
    const ledger = join(ctx.universeRoot, 'ledger.yaml');
    mkdirSync(home, { recursive: true });
    writeFileSync(ledger, 'version: 0\nitems:\n  - { id: SIM-LATE, due: "2026-12-30", status: todo }\n');
    writeFileSync(join(home, 'instance.yaml'), `obligations_ledger: ${ledger}\n`);
    const card = loadCard('admin');
    const env = { stateRoot, card };
    const post = () => null;
    const body = createObligationBody(env, { ...liveObligationDeps(env), land: undefined, post });
    const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'admin', card.supervisor), post, beat: () => {} };
    const tick = async () => (await supervisorTick(card, body, ports, new Date('2027-01-01T01:00:00Z'))).report;
    const before = await tick();
    renameSync(ledger, `${ledger}.saved`);
    mkdirSync(ledger); // exists, but readFileSync fails with EISDIR
    const failed = await tick();
    const repeated = await tick();
    rmdirSync(ledger);
    renameSync(`${ledger}.saved`, ledger);
    const recovered = await tick();
    const state = join(home, 'obligations.json');
    renameSync(state, `${state}.saved`);
    symlinkSync(home, state); // the state path exists, but the required read fails
    const failedState = await tick();
    unlinkSync(state);
    renameSync(`${state}.saved`, state);
    const stateRecovered = await tick();
    const observed = { kpi: [before.kpi, failed.kpi, repeated.kpi, recovered.kpi, failedState.kpi, stateRecovered.kpi], failedActions: [failed.acted, repeated.acted, failedState.acted] };
    ctx.recorder.event('obligation-ledger-read-failure', observed);
    const expected = { kpi: [1, null, null, 1, null, 1], failedActions: [[], [], []] };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure('obligation-read-not-unknown', JSON.stringify({ observed, expected }));
    return { ok: true };
  },
}];
