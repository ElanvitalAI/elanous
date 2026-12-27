// Partial formation proof: goal posts resolve and gaps reach genesis, including interrupted writes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { appendGenesisRequest, genesisRequestRow, loadActorResolvePolicy, loadElanCaps, resolveActor } from '../../../kit/actor-resolve/index.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SWARM-TF-FORMATION-PROOF',
  title: 'Goal posts resolve roles and preserve genesis gaps',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'swarm-caps');
    const agent = join(root, 'broken');
    mkdirSync(agent, { recursive: true });
    writeFileSync(join(agent, 'agent.yaml'), 'identity: { id: broken, address: BROKEN }\ncapabilities:\n  - { verbs: [judge], domains: [semis], kpis: [regime] }\n');
    const policy = loadActorResolvePolicy();
    const caps = loadElanCaps(root);
    const result = resolveActor({ role: 'regime-judge', goal: 'semis regime', kpis: ['regime'], verbs: ['judge'], domains: ['semis'] }, caps.elans, () => ({ health: null, load: null }), policy);
    if (!result.gap || result.candidates.length || !caps.errors.length) return { ok: false, reason: 'invalid-declaration-recruited', diff: JSON.stringify({ result, errors: caps.errors }) };
    const row = genesisRequestRow(result, new Date('2026-12-09T10:00:00Z'), policy);
    appendGenesisRequest(ctx.universeRoot, row, policy);
    const lines = readFileSync(join(ctx.universeRoot, policy.ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { key?: string; routes?: string[] });
    if (lines.filter(line => line.key === row.key && line.routes?.includes(policy.genesis.route)).length !== 1) return { ok: false, reason: 'gap-not-written', diff: JSON.stringify(lines) };
    // A process interrupted while appending left an incomplete tail; the next genesis request must remain readable.
    const interrupted = join(ctx.universeRoot, 'interrupted');
    const ledger = join(interrupted, policy.ledger);
    mkdirSync(join(ledger, '..'), { recursive: true });
    writeFileSync(ledger, '{\"t\":\"signal\"');
    appendGenesisRequest(interrupted, row, policy);
    const firstWrite = readFileSync(ledger, 'utf8').split('\n').some(line => {
      try { return (JSON.parse(line) as { key?: string }).key === row.key; } catch { return false; }
    });
    if (!firstWrite) return { ok: false, reason: 'interrupted-genesis-first-write-lost', diff: readFileSync(ledger, 'utf8') };
    appendGenesisRequest(interrupted, row, policy);
    const recovered = readFileSync(ledger, 'utf8').split('\n').flatMap(line => {
      try { return [JSON.parse(line) as { key?: string }]; } catch { return []; }
    }).filter(line => line.key === row.key);
    if (recovered.length !== 1) return { ok: false, reason: 'interrupted-genesis-not-recovered', diff: JSON.stringify(recovered) };
    // The real recruitment CLI consumes a synthetic goal post and writes its decisions and genesis gap.
    const state = join(ctx.universeRoot, 'goal-post');
    const goalLedger = join(state, policy.ledger);
    mkdirSync(join(goalLedger, '..'), { recursive: true });
    const goal = { t: 'signal', topic: 'goal-post', key: 'synthetic-goal', at: '2026-12-09T10:00:00Z',
      receptor: 'goal-post', entity: 'landing', change: 'land throughput', severity: 'info', confidence: 1,
      evidence_url: null, published: null, routes: ['OP'], goal: 'land throughput',
      kpi: { name: 'lands_per_hour', target: 30 }, deadline: '2099-01-01T00:00:00Z',
      roles: [{ role: 'captain', verbs: ['land'], domains: ['land.train'], kpis: ['lands_per_hour'], doors: ['apply-pin'] },
        { role: 'missing-role', verbs: ['missing-test-verb'], domains: ['test-domain'], kpis: ['test-kpi'] }] };
    writeFileSync(goalLedger, `${JSON.stringify(goal)}\n`);
    const cli = resolve(import.meta.dir, '../../../kit/actor-resolve/index.ts');
    const run = () => spawnSync(process.execPath, [cli, 'recruit', '--state-root', state], { encoding: 'utf8' });
    const first = run(); const second = run();
    if (first.status !== 0 || second.status !== 0) return { ok: false, reason: 'goal-recruit-entry', diff: `${first.stderr} ${second.stderr}` };
    const posted = readFileSync(goalLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { topic?: string; entity?: string; recruitment?: { actor?: string } });
    const recruits = posted.filter(line => line.topic === 'goal-recruitment');
    const gaps = posted.filter(line => line.topic === policy.genesis.topic && line.entity === 'missing-role');
    if (recruits.length !== 1 || recruits[0]?.recruitment?.actor !== 'TRAIN-MANAGER' || gaps.length !== 1)
      return { ok: false, reason: 'goal-recruitment-or-gap', diff: JSON.stringify({ recruits, gaps }) };
    // The scheduled signal entry point processes the same goal without calling an external adapter.
    const tickRoot = join(ctx.universeRoot, 'scheduled-goal');
    const tickLedger = join(tickRoot, policy.ledger);
    mkdirSync(join(tickLedger, '..'), { recursive: true });
    writeFileSync(tickLedger, `${JSON.stringify(goal)}\n`);
    const signalCli = resolve(import.meta.dir, '../../../kit/signal-receptors/index.ts');
    const tick = spawnSync(process.execPath, [signalCli, 'tick', '--only', 'synthetic-no-adapter', '--state-root', tickRoot], { encoding: 'utf8' });
    if (tick.status !== 0) return { ok: false, reason: 'scheduled-recruit-entry', diff: tick.stderr };
    const scheduled = readFileSync(tickLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { topic?: string });
    if (scheduled.filter(line => line.topic === 'goal-recruitment').length !== 1 || scheduled.filter(line => line.topic === policy.genesis.topic).length !== 1)
      return { ok: false, reason: 'scheduled-recruitment-or-gap', diff: JSON.stringify(scheduled) };
    // At the deadline no KPI measurement has been supplied; OP must receive one real Rx, even after a retry.
    const overdueRoot = join(ctx.universeRoot, 'overdue-goal');
    const overdueLedger = join(overdueRoot, policy.ledger);
    mkdirSync(join(overdueLedger, '..'), { recursive: true });
    writeFileSync(overdueLedger, `${JSON.stringify({ ...goal, deadline: '2020-01-01T00:00:00Z' })}\n`);
    const overdue = () => spawnSync(process.execPath, [cli, 'recruit', '--state-root', overdueRoot], { encoding: 'utf8' });
    const once = overdue(); const retry = overdue();
    if (once.status !== 0 || retry.status !== 0) return { ok: false, reason: 'deadline-entry', diff: `${once.stderr} ${retry.stderr}` };
    const ledgerPolicy = loadElanLedgerPolicy();
    const rx = readRx(rxPath(overdueRoot, 'op', {}, ledgerPolicy));
    if (rx.length !== 1 || rx[0]?.actor !== ledgerPolicy.rx.successionTail[0] || rx[0]?.status !== 'open' || !rx[0]?.symptom.includes('unmeasured'))
      return { ok: false, reason: 'deadline-unmeasured-not-escalated', diff: JSON.stringify(rx) };
    return { ok: true };
  },
}];
