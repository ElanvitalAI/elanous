import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

interface RunnerResult {
  status: string;
  runId: string;
  nodes?: Array<{ nodeId: string; ok: boolean; exit?: string; output?: string }>;
  unitCalls?: Array<{ nodeId: string; call: string; childRunId?: string; status?: string }>;
}

function seedBaselineUniverse(root: string, at: string, future24h: string, expiredIso: string, expired2h: string, seed: number): void {
  const dirs = [
    join(root, 'work-pull'),
    join(root, 'fed-state', 'snapshots'),
    join(root, 'loop-agents', 'dsp'),
    join(root, 'loop-agents', 'guardian'),
    join(root, 'host-registry'),
    join(root, 'res'),
    join(root, 'oauth'),
    join(root, 'els'),
    join(root, 'external'),
    join(root, 'elan', 'organs', 'fed-health-sweep'),
  ];
  for (const d of dirs) mkdirSync(d, { recursive: true });

  // 1. fed kpi & answerable block
  writeFileSync(join(root, 'work-pull', 'cell-blocks.jsonl'), `${JSON.stringify({
    cell: `BLOCK-CELL-${seed}`,
    version: '0.4.10',
    on: 'BRD',
    by: 'HAND-AGY-10',
    at: expiredIso,
    reason: 'stalled-receipt',
    answerable: true,
  })}\n`);
  writeFileSync(join(root, 'work-pull', 'block-answers.jsonl'), '');
  writeFileSync(join(root, 'fed-state', 'snapshots', 'latest.json'), JSON.stringify({ at, kpiRedCount: 0 }));

  // 2. stalled loop agent (>45m)
  writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: expiredIso, status: 'running' }));

  // 3. trigger/stage slots + 11. stale stage-clamp
  writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-slots.json'), JSON.stringify({
    stages: { land: { cap: 2, kpi: { waitP50: 8 } } },
  }));
  writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({
    clamps: [{ stage: 'pregate', expiresAt: expiredIso, setAt: expiredIso }],
  }));

  // 4. host registry: one spot ghost host (must retire) + one non-spot ghost host (must NOT auto-retire)
  writeFileSync(join(root, 'host-registry', 'hosts.json'), JSON.stringify({
    hosts: [
      { host: `spot-ghost-${seed}`, spot: true, status: 'ghost', providerState: 'missing' },
      { host: `perm-host-${seed}`, spot: false, status: 'ghost', providerState: 'missing' },
      { host: `healthy-spot-${seed}`, spot: true, status: 'active', providerState: 'running' },
    ],
  }));

  // 5. res pick capacity
  writeFileSync(join(root, 'res', 'capacity.json'), JSON.stringify({ availableHosts: 2, pendingJobs: 1, starved: false }));

  // 6. expired oauth lease & stale mirror
  writeFileSync(join(root, 'oauth', 'secret-leases.json'), JSON.stringify({
    leases: [{ id: `lease-msb-${seed}`, host: `msb${seed}`, expiresAt: expiredIso }],
    mirrorStaleHosts: [`aws-remote-${seed}`],
  }));

  // 7. grok < 4h expiry
  writeFileSync(join(root, 'oauth', 'grok-auth.json'), JSON.stringify({
    account: `grok-main-${seed}`,
    expiresAt: expired2h,
    renewable: true,
  }));

  // 8. host-baseline sanitize
  writeFileSync(join(root, 'loop-agents', 'guardian', 'host-baseline.json'), JSON.stringify({
    driftedHosts: [`drift-host-${seed}`],
  }));

  // 9. els pane vs federation.yaml
  writeFileSync(join(root, 'els', 'panes.json'), JSON.stringify({
    orphanPanes: [`orphan-pane-${seed}`],
    missingSeats: [],
  }));

  // 10. external gates: gh degraded (non-tailnet -> no HITL), npm ok, tailnet ok
  writeFileSync(join(root, 'external', 'probes.json'), JSON.stringify({
    gh: { ok: false, detail: 'rate-limit-warning' },
    npm: { ok: true },
    tailnet: { ok: true },
  }));
}

async function execGraphScript(root: string, script: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    ELANOUS_STATE_DIR: root,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_ACTOR: 'GUARDIAN',
  };
  delete childEnv.ELANOUS_CONFIG_DIR;
  const child = Bun.spawn([process.execPath, '-e', script], {
    cwd: process.cwd(),
    env: childEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function runMainSweep(ctx: Parameters<SimWorldScenario['run']>[0]): ReturnType<SimWorldScenario['run']> {
  const root = ctx.universeRoot;
  const nowMs = Date.now();
  const at = new Date(nowMs).toISOString();
  const expiredIso = new Date(nowMs - 90 * 60_000).toISOString();
  const expired2h = new Date(nowMs + 2 * 3_600_000).toISOString();
  const future24h = new Date(nowMs + 24 * 3_600_000).toISOString();

  seedBaselineUniverse(root, at, future24h, expiredIso, expired2h, ctx.seed);

  const script = `
    import { runGraph } from './src/graph-runner/runner.ts';
    const r = await runGraph('graphs/triggers/federation-health-sweep.yaml', {
      quiet: true,
      deps: {
        root: process.env.ELANOUS_STATE_DIR,
        processStartMs: () => Date.now(),
        callLLM: async () => JSON.stringify({
          choice: 'execute-recover',
          rationale: 'All anomalies except permanent ghost host are safely auto-recoverable by GUARDIAN within policy.',
          confidence: 0.95,
        }),
      },
    });
    console.log(JSON.stringify(r));
  `;

  const res = await execGraphScript(root, script);
  if (res.exitCode !== 0) {
    return { ok: false, diff: `runner exited ${res.exitCode}: ${res.stderr}` };
  }
  const run = JSON.parse(res.stdout.trim().split('\n').at(-1)!) as RunnerResult;
  if (run.status !== 'done') {
    return { ok: false, diff: `expected done status, got ${run.status}: ${JSON.stringify(run)}` };
  }

  const visited = new Set((run.nodes ?? []).map(n => n.nodeId));
  if (!visited.has('observe') || !visited.has('triage-route') || !visited.has('llm-judge') || !visited.has('recover-unit') || !visited.has('verify') || !visited.has('done')) {
    return { ok: false, diff: `missing expected graph nodes in run: ${[...visited].join(',')}` };
  }
  if (visited.has('tailnet-console')) {
    return { ok: false, diff: 'tailnet-console HITL should NOT be entered when tailnet is healthy' };
  }

  // Assert observation covered all 11 checks
  const obs = JSON.parse(readFileSync(join(root, 'elan', 'organs', 'fed-health-sweep', 'observation.json'), 'utf8')) as {
    checkedCount: number;
    anomalyCount: number;
    actor: string;
  };
  if (obs.checkedCount !== 11) {
    return { ok: false, diff: `expected 11 checklist steps, observed ${obs.checkedCount}` };
  }

  // Assert spot-only retire vs non-spot kept
  const hosts = JSON.parse(readFileSync(join(root, 'host-registry', 'hosts.json'), 'utf8')) as {
    hosts: Array<{ host: string; spot: boolean; status: string; retiredBy?: string }>;
  };
  const spotGhost = hosts.hosts.find(h => h.host === `spot-ghost-${ctx.seed}`);
  const permHost = hosts.hosts.find(h => h.host === `perm-host-${ctx.seed}`);
  if (spotGhost?.status !== 'retired' || spotGhost.retiredBy !== 'GUARDIAN') {
    return { ok: false, diff: `spot ghost not retired by GUARDIAN: ${JSON.stringify(spotGhost)}` };
  }
  if (permHost?.status !== 'ghost') {
    return { ok: false, diff: `non-spot host must NOT be auto-retired: ${JSON.stringify(permHost)}` };
  }

  // TICK-RECORD-NO-CLOBBER: the stalled loop is WOKEN (wake.signal) and its last report is left as it was — a fake fresh stamp
  // ({status:'re-ticked'}) would hide the stall and erase the KPI the report carried
  const tick = JSON.parse(readFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), 'utf8')) as { at: string; status: string };
  if (tick.at !== expiredIso || tick.status !== 'running') {
    return { ok: false, diff: `stalled loop report overwritten (stall hidden): ${JSON.stringify(tick)}` };
  }
  const wake = existsSync(join(root, 'loop-agents', 'dsp', 'wake.signal')) ? readFileSync(join(root, 'loop-agents', 'dsp', 'wake.signal'), 'utf8') : '';
  if (!wake.includes('restart-tick by GUARDIAN')) {
    return { ok: false, diff: `stalled loop not woken: wake.signal=${JSON.stringify(wake)}` };
  }
  // the prescription ledger names the target and the door (review r1)
  const consumed = existsSync(join(root, 'coord-homeostasis', 'prescriptions-consumed.jsonl'))
    ? readFileSync(join(root, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { finding?: string; action?: string; via?: string })
    : [];
  if (!consumed.some(r => r.finding === 'loop-stalled:dsp' && r.action === 'restart-tick' && r.via === 'wake.signal')) {
    return { ok: false, diff: `restart-tick not recorded via wake.signal: ${JSON.stringify(consumed.filter(r => r.action === 'restart-tick'))}` };
  }

  // Assert expired oauth lease renewed & grok <4h refreshed
  const leases = JSON.parse(readFileSync(join(root, 'oauth', 'secret-leases.json'), 'utf8')) as {
    leases: Array<{ id: string; expiresAt: string; renewedBy?: string }>;
    mirrorStaleHosts: string[];
  };
  const renewed = leases.leases.find(l => l.id === `lease-msb-${ctx.seed}`);
  if (!renewed || Date.parse(renewed.expiresAt) <= nowMs + 12 * 3_600_000 || renewed.renewedBy !== 'GUARDIAN') {
    return { ok: false, diff: `oauth lease not renewed: ${JSON.stringify(renewed)}` };
  }
  if (leases.mirrorStaleHosts.length !== 0) {
    return { ok: false, diff: `stale mirror hosts remaining: ${leases.mirrorStaleHosts.join(',')}` };
  }

  const grok = JSON.parse(readFileSync(join(root, 'oauth', 'grok-auth.json'), 'utf8')) as { expiresAt: string; refreshedBy?: string };
  if (Date.parse(grok.expiresAt) <= nowMs + 12 * 3_600_000 || grok.refreshedBy !== 'GUARDIAN') {
    return { ok: false, diff: `grok session not refreshed: ${JSON.stringify(grok)}` };
  }

  // Assert answerable block answered & stale clamp removed
  const blockAnswers = readFileSync(join(root, 'work-pull', 'block-answers.jsonl'), 'utf8').trim();
  if (!blockAnswers.includes(`BLOCK-CELL-${ctx.seed}`) || !blockAnswers.includes('"actor":"GUARDIAN"')) {
    return { ok: false, diff: `answerable block not answered by GUARDIAN: ${blockAnswers}` };
  }
  const clamps = JSON.parse(readFileSync(join(root, 'loop-agents', 'guardian', 'stage-clamp.json'), 'utf8')) as { clamps: unknown[] };
  if (clamps.clamps.length !== 0) {
    return { ok: false, diff: `stale stage-clamp not pruned: ${JSON.stringify(clamps)}` };
  }

  // Assert signals routed to liaison owners & ledger written with actor GUARDIAN
  const sigLines = readFileSync(join(root, 'elan', 'signals', 'fed-health-sweep.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  const sigRecipients = new Set(sigLines.map(l => (JSON.parse(l) as { to: string }).to));
  if (!sigRecipients.has('RUN-DOCTOR') || !sigRecipients.has('BRD') || !sigRecipients.has('COS') || !sigRecipients.has('RELEASE-ROCKET')) {
    return { ok: false, diff: `missing expected liaison recipients: ${[...sigRecipients].join(',')}` };
  }

  const ledgerPath = join(root, 'loop-agents', 'guardian', 'fed-health-sweep.jsonl');
  const ledgerRows = readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { actor: string; checkedCount: number });
  if (ledgerRows.length === 0 || ledgerRows.at(-1)?.actor !== 'GUARDIAN' || ledgerRows.at(-1)?.checkedCount !== 11) {
    return { ok: false, diff: `guardian sweep ledger missing or wrong actor: ${JSON.stringify(ledgerRows)}` };
  }

  ctx.recorder.event('fed-health-sweep.complete', {
    checkedCount: obs.checkedCount,
    signalRecipients: [...sigRecipients].sort(),
    spotRetired: spotGhost.host,
    permSkipped: permHost.host,
    ledgerActor: ledgerRows.at(-1)?.actor,
  });
  return { ok: true };
}

async function runEdgesSweep(ctx: Parameters<SimWorldScenario['run']>[0]): ReturnType<SimWorldScenario['run']> {
  const root = ctx.universeRoot;
  const nowMs = Date.now();
  const at = new Date(nowMs).toISOString();
  const expiredIso = new Date(nowMs - 90 * 60_000).toISOString();
  const expired2h = new Date(nowMs + 2 * 3_600_000).toISOString();
  const future24h = new Date(nowMs + 24 * 3_600_000).toISOString();

  seedBaselineUniverse(root, at, future24h, expiredIso, expired2h, ctx.seed);
  // Inject tailnet console outage ONLY in this edge scenario -> must hit tailnet-console HITL and resume!
  writeFileSync(join(root, 'external', 'probes.json'), JSON.stringify({
    gh: { ok: true },
    npm: { ok: true },
    tailnet: { ok: false, needsConsoleAuth: true, detail: 'tailnet console auth expired' },
  }));

  const hitlScript = `
    import { runGraph, decideGraphApproval } from './src/graph-runner/runner.ts';
    const root = process.env.ELANOUS_STATE_DIR;
    const callLLM = async () => JSON.stringify({ choice: 'execute-recover', rationale: 'tailnet recovered; complete remaining sweep recoveries', confidence: 0.9 });
    const first = await runGraph('graphs/triggers/federation-health-sweep.yaml', {
      quiet: true,
      deps: { root, processStartMs: () => Date.now(), callLLM },
    });
    if (first.status !== 'awaiting-approval' || first.pending?.nodeId !== 'tailnet-console') {
      throw new Error('expected waiting at tailnet-console HITL, got ' + JSON.stringify(first));
    }
    decideGraphApproval('federation-health-sweep', first.runId, 'approved', 'CROWN', root);
    const resumed = await runGraph('graphs/triggers/federation-health-sweep.yaml', {
      quiet: true,
      resumeRunId: first.runId,
      deps: { root, processStartMs: () => Date.now(), callLLM },
    });
    // Also test autopsy path via missing callLLM after clearing tailnet HITL condition
    const fs = await import('node:fs');
    const pathMod = await import('node:path');
    fs.writeFileSync(pathMod.join(root, 'external', 'probes.json'), JSON.stringify({ gh: { ok: true }, npm: { ok: true }, tailnet: { ok: true } }));
    fs.writeFileSync(pathMod.join(root, 'oauth', 'grok-auth.json'), JSON.stringify({ account: 'g-edge', expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(), renewable: true }));
    const failedRun = await runGraph('graphs/triggers/federation-health-sweep.yaml', {
      quiet: true,
      deps: { root, processStartMs: () => Date.now() },
    });
    console.log(JSON.stringify({ firstStatus: first.status, resumedStatus: resumed.status, failedStatus: failedRun.status, failedNodes: failedRun.nodes?.map(n => n.nodeId) }));
  `;

  const res = await execGraphScript(root, hitlScript);
  if (res.exitCode !== 0) {
    return { ok: false, diff: `edge runner exited ${res.exitCode}: ${res.stderr}` };
  }
  const out = JSON.parse(res.stdout.trim().split('\n').at(-1)!) as {
    firstStatus: string;
    resumedStatus: string;
    failedStatus: string;
    failedNodes: string[];
  };
  if (out.firstStatus !== 'awaiting-approval' || out.resumedStatus !== 'done') {
    return { ok: false, diff: `tailnet HITL transition failed: ${JSON.stringify(out)}` };
  }
  if (out.failedStatus !== 'failed' || !out.failedNodes.includes('autopsy-unit') || !out.failedNodes.includes('autopsy-record')) {
    return { ok: false, diff: `autopsy path missing: ${JSON.stringify(out)}` };
  }
  if (!existsSync(join(root, 'loop-agents', 'guardian', 'autopsy.jsonl'))) {
    return { ok: false, diff: 'guardian autopsy.jsonl was not written' };
  }

  // Also verify read-failure, write-failure, and mid-sweep restart paths inside isolated sub-roots under ctx.universeRoot.
  const { loadFedHealthSweepPolicy, loadLiaisonRouting, observeFederationHealth, recoverFederationHealth, verifyFederationHealthSweep } =
    await import('../../../kit/fed-health-sweep/index.js');
  const policy = loadFedHealthSweepPolicy();
  const liaison = loadLiaisonRouting();
  const baseNow = new Date('2026-12-09T02:00:00.000Z');

  // 1) Read-failure injection -> owner signal + failure ledger row
  const readFailRoot = join(root, 'edge-read-fail');
  mkdirSync(join(readFailRoot, 'host-registry'), { recursive: true });
  writeFileSync(join(readFailRoot, 'host-registry', 'hosts.json'), '{corrupt');
  const readObs = observeFederationHealth(readFailRoot, baseNow, policy, liaison, 'GUARDIAN');
  const readRec = recoverFederationHealth(readFailRoot, readObs, 'execute-recover', baseNow, policy, 'GUARDIAN');
  if (!readRec.actions.some(a => a.action === 'read-failure-signal' && a.outcome === 'failed') || readRec.signals.length === 0) {
    return { ok: false, diff: `edge read-failure missing failure action/signal: ${JSON.stringify(readRec)}` };
  }

  // 2) Write-failure injection -> owner signal + failure ledger row without blocking clean findings
  const writeFailRoot = join(root, 'edge-write-fail');
  const grokRo = join(writeFailRoot, 'oauth', 'grok-auth.json');
  mkdirSync(join(writeFailRoot, 'oauth'), { recursive: true });
  writeFileSync(grokRo, JSON.stringify({ account: 'grok-edge', expiresAt: new Date(baseNow.getTime() + 2 * 3_600_000).toISOString(), renewable: true }));
  const writeObs = observeFederationHealth(writeFailRoot, baseNow, policy, liaison, 'GUARDIAN');
  chmodSync(grokRo, 0o444);
  const writeRec = recoverFederationHealth(writeFailRoot, writeObs, 'execute-recover', baseNow, policy, 'GUARDIAN');
  chmodSync(grokRo, 0o644);
  if (!writeRec.actions.some(a => a.action === 'recover-write-failed' && a.outcome === 'failed') || !writeRec.signals.some(s => s.topic.includes('write-failed'))) {
    return { ok: false, diff: `edge write-failure missing failure action/signal: ${JSON.stringify(writeRec)}` };
  }

  // 3) Reboot mid-sweep -> subsequent observe + recover succeeds cleanly
  const rebootRoot = join(root, 'edge-reboot');
  mkdirSync(join(rebootRoot, 'loop-agents', 'guardian'), { recursive: true });
  writeFileSync(join(rebootRoot, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({ clamps: [{ stage: 'edge-s', expiresAt: new Date(baseNow.getTime() - 90 * 60_000).toISOString() }] }));
  const rebootObs1 = observeFederationHealth(rebootRoot, baseNow, policy, liaison, 'GUARDIAN');
  recoverFederationHealth(rebootRoot, rebootObs1, 'escalate-only', baseNow, policy, 'GUARDIAN');
  const rebootNext = new Date(baseNow.getTime() + 60_000);
  const rebootObs2 = observeFederationHealth(rebootRoot, rebootNext, policy, liaison, 'GUARDIAN');
  recoverFederationHealth(rebootRoot, rebootObs2, 'execute-recover', rebootNext, policy, 'GUARDIAN');
  const rebootVerify = verifyFederationHealthSweep(rebootRoot, rebootNext.getTime() - 1_000);
  if (rebootVerify.outcome !== 'ok') {
    return { ok: false, diff: `edge reboot recovery did not verify ok: ${JSON.stringify(rebootVerify)}` };
  }
  rmSync(readFailRoot, { recursive: true, force: true });
  rmSync(writeFailRoot, { recursive: true, force: true });
  rmSync(rebootRoot, { recursive: true, force: true });

  ctx.recorder.event('fed-health-sweep.edges', { ...out, failurePathsVerified: true });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'FEDERATION-HEALTH-SWEEP', title: '11-step autonomous GUARDIAN health sweep recovers, signals liaison owners, and logs ledger rows', run: runMainSweep },
  { id: 'FEDERATION-HEALTH-SWEEP-EDGES', title: 'Tailnet-only HITL pause/resume and autopsy@1 failure path', run: runEdgesSweep },
];
