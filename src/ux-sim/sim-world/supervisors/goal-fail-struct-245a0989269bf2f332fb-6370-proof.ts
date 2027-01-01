// Prove the shipped canary diagnostics through synthetic worker events and real harvestCanary.
import { simWorldScenarios as diagnosticScenarios } from './goal-case-repair-245a0989-6370-1-proof.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { loadRailPolicy, openRequest, closeRequest } from '../../../kit/stage-ledger/rail.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { harvestCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-245A0989269BF2F332FB-6370-PROOF',
  title: 'Fleet canary head mismatch preserves actionable diagnostics',
  async run(ctx) {
    const checks: string[] = [];
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data: Record<string, unknown>) {
        if (kind === 'canary.diagnostic') checks.push(String(data.check));
        ctx.recorder.event(kind, data);
      },
    };
    const result = await diagnosticScenarios[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const expected = ['existing-draft-verified-commit', 'harvested-parent', 'harvested-changed-paths', 'non-done-preserved'];
    if (JSON.stringify(checks) !== JSON.stringify(expected)) {
      return simWorldFailure(`expected diagnostic checks ${JSON.stringify(expected)}`, JSON.stringify(checks));
    }
    const root = join(ctx.universeRoot, ctx.engine, 'remote-delivery');
    mkdirSync(root, { recursive: true });
    let d!: CapsuleDevice;
    await capsule(root, 'implement', 'bash', '', { ready: device => { d = device; } });
    git(d.hq, ['config', 'user.name', 'SimKit']);
    git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
    git(d.hq, ['commit', '--allow-empty', '-qm', 'new installation']);
    git(d.hq, ['push', 'origin', 'main']);
    const installSha = git(d.hq, ['rev-parse', 'HEAD']).trim();
    const worker = d.seams.policy!.placement.remoteRepo;
    let absent = false;
    try { git(worker, ['cat-file', '-e', `${installSha}^{commit}`]); } catch { absent = true; }
    if (!absent) return simWorldFailure('worker initially lacks installation commit', 'commit already present');
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!opened.ok) return simWorldFailure('rail request opens', opened.reason);
    if (!closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: installSha })) {
      return simWorldFailure('rail installation recorded', 'close failed');
    }
    let branch = '';
    const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }),
      hosts: [{ host: d.host, preemptible: false, source: 'ledger', roles: ['hand'],
        readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
        hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null }] } as unknown as Ports['facts'];
    await harvestCanary(root, opened.id, { facts, observe: async () => {}, sleep: async () => {},
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      device: () => ({ repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch,
        head: git(d.origin, ['rev-parse', branch]).trim(), base: installSha, crossRepository: false }) },
        gh: args => { if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/99'; } return ''; } }) });
    const db = canaryLedger(root);
    let row: { stage: string; reason: string; sha?: string; pr?: number } | undefined;
    try { const raw = db.query("SELECT row FROM results WHERE installSha=? AND coalesce(json_extract(row, '$.observed'), 0)=0").get(installSha) as { row: string } | null;
      if (raw) row = JSON.parse(raw.row); } finally { db.close(); }
    let received = false;
    try { received = git(worker, ['rev-parse', '--verify', `${installSha}^{commit}`]).trim() === installSha; } catch { /* missing is not success */ }
    const observed = [absent, received, row?.stage, row?.reason, !!row?.sha, row?.pr];
    const wanted = [true, true, 'S10', 'ok', true, 99];
    ctx.recorder.event('canary.remote-delivery', { observed });
    if (JSON.stringify(observed) !== JSON.stringify(wanted)) return simWorldFailure(`expected ${JSON.stringify(wanted)}`, JSON.stringify(observed));
    ctx.recorder.event('canary.scene-proof', { checks: 5 });
    return { ok: true };
  },
}];
