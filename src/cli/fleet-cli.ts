import { registerFleetUnion } from './fleet-union-cli.js';
import { parseRepairRecovery } from '../worker/repair-recovery.js';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { BatchGoal } from '../worker/fleet-batch.js';
import type { DecomposeSplit } from '../worker/fleet-decompose-batch.js';
import type { Command } from 'commander';
import * as ui from '../ui.js';
import { discoverCloudResources } from '../fleet/cloud-resource-discovery.js';
import { writeStdoutJson } from './stdout-json.js';

export async function fleetLaunchGoals(goals: readonly BatchGoal[], asOne: readonly BatchGoal[], split: DecomposeSplit | null) {
  if (!split) return goals;
  const { batchBrainEvidence } = await import('../worker/fleet-batch.js');
  const parents = new Map(goals.map(g => [g.cellId ?? g.id, g]));
  const children = (await split.launch).map(child => {
    // Existing routes keep their own supply. Fresh sub-cells inherit only the parent's lease.
    if (!child.parent || child.brainReceipt || child.brain) return child;
    const parent = parents.get(child.parent);
    if (!parent?.brainReceipt) return child;
    return { ...child, ...batchBrainEvidence(parent), brainEnv: parent.brainEnv };
  });
  return [...asOne, ...children];
}

/** Keep one capsule transition on one physical output line while the batch is still running. */
export function fleetBatchProgressLine(line: string): string {
  return `  ${line.split(/\r?\n/, 1)[0]}`;
}

export function registerFleetCommands(program: Command, batchHost?: import('../worker/fleet-batch.js').BatchHost): void {
  // ── fleet (멀티 인스턴스 통합 뷰 · §10 Control Plane/Fleet) ──
  const fleetCmd = program.command('fleet')
    .description('멀티 elanous 인스턴스 통합 뷰(READ-ONLY 연합) — 등록 인스턴스·보유 스토어 매트릭스. `logs instances` 일반화(kubectl get nodes 등가). 연합 조회는 `session list --all-instances` 등.');

  registerFleetUnion(fleetCmd);

  fleetCmd
    .command('list', { isDefault: true })
    .description('등록 인스턴스 나열 — name·alive·repo·state-dir·보유 스토어(logs/sessions/tasks/memory)')
    .option('--json')
    .action(async (opts: { json?: boolean }) => {
      const { buildFleetView } = await import('../domains/fleet.js');
      const view = buildFleetView();
      if (opts.json) { await writeStdoutJson(JSON.stringify(view, null, 2) + '\n'); return; }
      ui.header(`Fleet (${view.length} instances · ${view.filter((v) => v.alive).length} alive)`);
      for (const i of view) {
        const flag = i.alive ? '●' : '○';
        const s = i.stores;
        const stores = [s.logs ? 'logs' : '', s.sessions ? 'sessions' : '', s.tasks ? 'tasks' : '', s.memory ? 'memory' : '', s.opsEvents ? 'ops' : '', s.schedules ? 'sched' : '', s.mandate ? 'mandate' : '', s.frame ? 'frame' : ''].filter(Boolean).join(',');
        const kindTag = i.kind === 'test' ? ui.dim(' [test]') : '';
        console.log(`  ${flag} ${i.name.padEnd(24)}${kindTag} ${(i.liveness === 'remote' ? `remote@${i.hostname ?? 'unknown'}` : i.alive ? `pid=${i.pid}` : 'dead').padEnd(11)} [${stores}]`);
        console.log(ui.dim(`      ${i.stateDir}${i.repoPath ? `  ← ${i.repoPath}` : ''}`));
      }
      ui.info(ui.dim('연합 조회: session list · ops status · self recall `--all-instances` · fleet screen `--all`(격리 test 기본 제외·--include-test 로 포함)'));
    });

  fleetCmd
    .command('resources')
    .description('Nexus 자원 inventory와 경보를 조회한다(read-only)')
    .option('--cost', '오늘 추정 비용과 누적 등록 비용을 출력한다')
    .option('--json', '구조화된 자원·경보를 출력한다')
    .action(async (opts: { cost?: boolean; json?: boolean }) => {
      const discovery = await discoverCloudResources();
      const { inspectInventory } = await import('../fleet/resource-inventory.js');
      const snapshot = inspectInventory(undefined, discovery.resources);
      if (opts.json) {
        await writeStdoutJson(JSON.stringify({ ...snapshot, discovery: discovery.providers,
          ...(opts.cost ? { cost: { today: snapshot.estimatedCostToday, cumulative: snapshot.estimatedCumulativeCost } } : {}) }, null, 2) + '\n');
        return;
      }
      ui.header('Fleet resources (' + snapshot.resources.length + ' registered · ' + snapshot.alerts.length + ' alerts)');
      for (const provider of discovery.providers) ui.info(`${provider.provider}: ${provider.status} · ${provider.resources} running`);
      for (const row of snapshot.resources) {
        const attrs = row.attrs;
        console.log('- ' + row.name + ' · ' + String(attrs.provider) + ' · ' + String(attrs.role) + ' · owner=' + String(attrs.ownerSeat) + ' · purpose=' + String(attrs.purpose || '(없음)') + (row.expired ? ' · EXPIRED' : ''));
      }
      for (const alert of snapshot.alerts) ui.warn(alert.reason + ': ' + alert.message);
      if (opts.cost) ui.info('오늘 추정 비용 $' + snapshot.estimatedCostToday.toFixed(4) + ' · 누적 기록 $' + snapshot.estimatedCumulativeCost.toFixed(4) + ' · 미산정 ' + snapshot.unpricedResources + '개');
    });

  fleetCmd
    .command('screen')
    .description('등록 elanous 인스턴스의 PTY 화면 프레임을 read-only로 조회한다')
    .option('--all', '등록 인스턴스 전체를 연합 조회한다(격리 test 기본 제외)')
    .option('--include-test', '--all 연합에 격리 test 인스턴스를 포함한다')
    .option('--json', '구조화된 프레임 행을 출력한다')
    .action(async (opts: { all?: boolean; includeTest?: boolean; json?: boolean }) => {
      const { existsSync } = await import('node:fs');
      const { homedir } = await import('node:os');
      const { join } = await import('node:path');
      const { instanceStorePaths, ptyManifestTargets } = await import('../domains/fleet.js');
      const { listPtyManifestAt } = await import('../pty-shell/pty-manifest.js');
      const { stripScreenAnsi } = await import('../harness/harness-screen.js');
      const currentStateDir = process.env.ELANOUS_STATE_DIR?.trim() || join(homedir(), '.elanous');
      const targets: Array<{ name: string; dbPath: string }> = [];
      if (opts.all) {
        // ⭐⭐ 열거는 `ptyManifestTargets`(SSOT) 한 곳이다 — `pty list --all` 과 **같은 함수**를 쓴다.
        //    ⛔ 여기서 따로 조립하면 두 창구가 조용히 갈린다(2026-07-30 리뷰 must-fix).
        targets.push(...ptyManifestTargets({ includeTest: opts.includeTest === true }));
      } else {
        targets.push({ name: process.env.ELANOUS_INSTANCE_NAME?.trim() || 'prod', dbPath: instanceStorePaths(currentStateDir).frame });
      }
      const rows = targets.flatMap((target) => existsSync(target.dbPath)
        ? listPtyManifestAt(target.dbPath).map((row) => ({ ...row, instance: row.instance || target.name }))
        : [])
        .sort((a, b) => a.frameAt - b.frameAt || a.startedAt - b.startedAt || a.id.localeCompare(b.id));
      if (opts.json) { await writeStdoutJson(JSON.stringify(rows, null, 2) + '\n'); return; }
      if (rows.length === 0) { console.log('(화면 프레임 없음)'); return; }
      for (const row of rows) {
        console.log(`── ${row.instance} · ${row.id} · ${row.kind} · ${new Date(row.frameAt).toISOString()} ──`);
        console.log(stripScreenAnsi(row.frame));
      }
    });

  fleetCmd.command('run-capsule <envelope>', { hidden: true })
    .action(async (wire: string) => {
      const { join } = await import('node:path');
      const { createWorkerFleet } = await import('../worker/fleet.js');
      const { createChildHarnessFleetDriver } = await import('../worker/fleet-child-harness.js');
      const { runRemoteFleetCapsule } = await import('../worker/fleet-batch-remote.js');
      const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
      const { nexusRootDir } = await import('../nexus/paths.js');
      const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
      try {
        const fleet = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver()] });
        const result = await runRemoteFleetCapsule(JSON.parse(wire), fleet, process.stdin);
        await writeStdoutJson(JSON.stringify({ reply: JSON.stringify(result) }) + '\n');
      } finally { store.close(); }
    });

  // CHILD-HARNESS-PARALLEL-BATCH — N goals as N capsules through the one fleet (src/worker/fleet-batch.ts).
  fleetCmd
    .command('batch')
    .description('Run N goals in parallel as isolated capsules — slots from host RAM/CPU (worker-fleet.yaml batch:) · goals sharing a file run in one serial lane · every capsule cleaned')
    .requiredOption('--goals-file <file>', 'Goals: a JSON array of {goal, files?, id?, cell?, pr?, deliverable?, completion?, verb?, contract?} (pr = the open PR the goal repairs on its own branch · deliverable/completion = what the goal makes · verb = one verb unit as the whole work · none = code) or one goal per line («-» = stdin)')
    .option('--kind <driver>', 'Fleet driver', 'child-harness')
    .option('--graph <path>', 'Graph declaration for a hand batch')
    .option('--hand-backend <id>', 'Configured ACP backend for the shared hand node')
    .option('--repo <abs>', 'Repo the capsules branch from (absolute · default: current directory)')
    .option('--llm-slots <n>', 'LLM calls that may run at once (default: not limiting)')
    .option('--brain <id>', 'Preferred brain for every capsule (an LLM catalog route name, or an ACP model ref «agy:<model>» / «claude:<model>») — a goal\'s own «brain» wins · the launch needs a brain receipt (seed ⊕ one-tool ping) or it is refused')
    .option('--local-only', 'Refuse placement outside this host')
    .option('--no-decompose', 'Launch every goal as one capsule — skip goal-decompose (a goal\'s own «indivisible: true» skips it for that goal)')
    .option('--dry-run', 'Print the plan (slots · lanes · placement) without spawning')
    .option('--json', 'Print the plan and the envelopes as JSON')
    .action(async (opts: { goalsFile: string; localOnly?: boolean; kind: string; graph?: string; handBackend?: string; repo?: string; llmSlots?: string; brain?: string; decompose?: boolean; dryRun?: boolean; json?: boolean }) => {
      const batchStartedAtMs = Date.now();
      // `eln logs` on this host must show the rows of a batch; without a sink they stay in a debug file nobody reads.
      await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('fleet-batch');
      (await import('../worker/work-limits.js')).logWorkLimits(`batch:${opts.kind}`);
      const { readFileSync } = await import('node:fs');
      const { join, resolve } = await import('node:path');
      const entry = process.argv[1];
      const startVersionRoot = entry && ['elanous.mjs', 'els.mjs'].includes(basename(entry))
        ? dirname(dirname(realpathSync(entry)))
        : realpathSync(resolve(import.meta.dir, '../..'));
      const batch = await import('../worker/fleet-batch.js');
      if (opts.kind === 'hand' ? !opts.graph || !opts.handBackend : opts.graph || opts.handBackend) {
        console.error('eln fleet batch: --kind hand requires --graph and --hand-backend');
        process.exitCode = 1;
        return;
      }
      const text = readFileSync(opts.goalsFile === '-' ? 0 : opts.goalsFile, 'utf8');
      let rawGoals: ReturnType<typeof parseGoalsText>;
      try { rawGoals = parseGoalsText(text); } catch (e) { console.error(`eln fleet batch: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; return; }
      if (rawGoals.length === 0) { console.error('eln fleet batch: no goals in the goals file'); process.exitCode = 1; return; }
      const repo = resolve(opts.repo ?? process.cwd());
      const { contractFromGoal } = await import('../kit/goal-contract/index.js');
      const { principlesDoor } = await import('../kit/principles-lint/live.js');
      const { testFileGap } = await import('../kit/goal-contract/test-file-gap.js');
      const refused: import('../worker/fleet-batch.js').BatchEnvelope[] = [];
      const goals = rawGoals.flatMap((goal, i) => {
        const id = goal.id?.trim() || `g${i + 1}`;
        const contract = contractFromGoal(goal);
        try {
          principlesDoor('launch', { subject: 'goal', id, evidenceTags: [], contract, goalText: goal.goal, targetPaths: goal.files, repoRoot: repo });
          if ('error' in contract) throw new Error(contract.error);
          // GOAL-LINT-TEST-FILE: whichever generator wrote it, a code goal with no declared *.test.* file never launches
          const gap = goal.deliverable || goal.verb ? null : testFileGap(goal.goal, goal.files ?? []);
          if (gap) throw new Error(`goal lint (test-file): ${gap}`);
        } catch (e) {
          refused.push({ id, goal: goal.goal, lane: 'launch', workerId: null, state: 'refused', summary: e instanceof Error ? e.message : String(e), left: [] });
          return [];
        }
        return [{ ...goal, id, contract: contract.value }];
      });
      const host = batchHost ?? batch.liveBatchHost();
      const { liveFleetIdentity, batchCensus } = await import('../worker/fleet-hq.js');
      // FLEET-BATCH-REMOTE-PLACEMENT r2: a batch HQ dispatched here (signal ⊕ HQ run id) runs local even when this worker cannot
      // verify the HQ alias — a worker that is itself the HQ ignores the signal (refuse rule as before) · one debug line each.
      const dispatch = (await import('../worker/fleet-batch-run-record.js')).acceptBatchDispatch(liveFleetIdentity(host.hostname),
        { env: process.env, executionHost: host.hostname.split('.')[0]!, goalIds: batch.goalIds(goals) });
      const { identity, honored: placedWorker } = dispatch;
      const { hqHost, hqIdentity } = identity;
      // Only an honored single-goal SSH dispatch can reuse HQ's supply receipt. Local goal files still require live supply.
      const wire = placedWorker && opts.goalsFile === '-' && goals.length === 1 && text.trimStart().startsWith('[')
        ? JSON.parse(text) : null;
      const receipt = wire?.length === 1 ? wire[0] : null;
      const suppliedByHq = typeof receipt?.brainReceipt === 'string' && receipt.brainReceipt.trim().length > 0
        && typeof receipt.brainEnv?.ELANOUS_LLM_MODEL === 'string' && receipt.brainEnv.ELANOUS_LLM_MODEL.trim().length > 0;
      if (suppliedByHq) Object.assign(goals[0]!, { brainEnv: receipt.brainEnv, brainReceipt: receipt.brainReceipt });
      // LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE · 대표 12-09): no capsule starts without a live brain receipt — one per
      // (shape · preferred brain) group: seed ⊕ one-tool ping, the next brain of the shape's ladder on a failed ping (same launch).
      // A goal HQ sent over the wire needs one for any body: the captain refuses a CODE slice whose brain has no receipt.
      if (!suppliedByHq && !opts.dryRun && (opts.kind === 'child-harness' || receipt) && goals.length > 0) {
        const supply = await import('../kit/brain-supply/index.js');
        const { liveBrainSupplyPort } = await import('../kit/brain-supply/live.js');
        const { hostname } = await import('node:os');
        const contract = supply.loadSupplyContract();
        const port = liveBrainSupplyPort();
        // FLEET-CHILD-RELAY-PIN-LOST: a batch the conductor placed with an HQ relay pin (hq:<backend> ⊕ URL ⊕ fallback in this env) keeps
        // that pin as its brain receipt — the ladder (→ codex on a spot) must not replace it. No pin = the ladder as before.
        const { liveInheritedRelayPin } = await import('../llm/brain-relay/body-door.js');
        const inherited = liveInheritedRelayPin(['spot-capsule', 'fleet-capsule']);
        const relayPin = inherited.env ? { env: inherited.env, backend: inherited.backend, why: inherited.why } : null;
        if (!opts.json && process.env.ELANOUS_LLM_MODEL?.startsWith('hq:')) console.error(`[brain-supply] relay pin ${relayPin ? 'kept' : 'not used'} · ${inherited.why}`);
        const { fleetBrainRequest } = await import('../kit/brain-supply/fleet.js');
        const lostRelay = !relayPin && process.env.ELANOUS_LLM_MODEL?.startsWith('hq:') ? `${process.env.ELANOUS_LLM_MODEL} was asked for and this host cannot use it: ${inherited.why}` : null;
        const groups = new Map<string, { request: ReturnType<typeof fleetBrainRequest>; goals: typeof goals }>();
        for (const g of goals) {
          const request = fleetBrainRequest(g, opts.brain, contract);
          const key = JSON.stringify(request);
          const group = groups.get(key) ?? { request, goals: [] };
          group.goals.push(g);
          groups.set(key, group);
        }
        const supplied: typeof goals = [];
        for (const { request, goals: group } of groups.values()) {
          const { shape } = request;
          // The launch asked for an HQ relay brain this host cannot reach: say so, unless a brain is named or the brain door sent the next ones.
          if (lostRelay && !('brain' in request) && !group.some(g => g.brains?.length)) {
            for (const g of group) refused.push({ id: g.id, goal: g.goal, lane: 'launch', workerId: null, state: 'refused', summary: `brain supply: ${lostRelay}`, left: [] }); continue;
          }
          const r = await supply.brainReceiptFor({ who: `fleet-batch@${hostname().split('.')[0]}#${process.pid}`, what: group.map((g) => g.id).join(','), ...request,
            how_many: group.length }, contract, port, relayPin);
          if (!r.ok) { for (const g of group) refused.push({ id: g.id, goal: g.goal, lane: 'launch', workerId: null, state: 'refused', brainAttempts: r.attempts, summary: `brain supply: ${r.refused}`, left: [] }); continue; }
          if (!opts.json) console.error(`[brain-supply] ${r.receipt.id} · ${shape} · ${r.receipt.brain.model} · ${group.length} goal(s) · expires ${r.receipt.expiresAt}${r.receipt.attempts.length > 1 ? ` · after ${r.receipt.attempts.filter((a) => !a.ok).map((a) => `${a.model}: ${a.reason}`).join(' · ')}` : ''}`);
          for (const g of group) supplied.push(batch.withBrainReceipt(g, r.receipt));
        }
        goals.splice(0, goals.length, ...supplied);
      }
      if (goals.length === 0) {
        if (opts.json) await writeStdoutJson(JSON.stringify({ envelopes: refused }) + '\n');
        else for (const e of refused) console.error(`[refused] ${e.id} · ${e.summary}`);
        process.exitCode = 1;
        return;
      }
      const { fakeBrainBatch, FAKE_BRAIN_REFUSAL } = await import('../worker/fleet-capsule-brain.js');
      if (fakeBrainBatch(opts.kind, process.env)) {
        await writeStdoutJson(JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: goals.map(g => ({ id: g.id, goal: g.goal, lane: 'launch', workerId: null, state: 'refused', summary: FAKE_BRAIN_REFUSAL, left: [] })) }) + '\n');
        process.exitCode = 1;
        return;
      }
      // TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ②: goals that carry their own wallclock run under it (the HQ and the worker both read it)
      let policy = (await import('../worker/fleet-batch-capacity.js')).batchGoalTimeout(batch.loadFleetBatchPolicy(), goals);
      const llmSlots = opts.llmSlots !== undefined && /^\d+$/.test(opts.llmSlots) ? Number(opts.llmSlots) : null;
      // ELAN-WORKDIR-CONTRACT: one run contract for the whole batch (universe · eln · env from this process, never PATH)
      const wd = await import('../worker/workdir-contract.js');
      const { loadWorkerFleetPolicy, workerFleetPolicyPath } = await import('../worker/fleet.js');
      const wpolicy = wd.loadElanWorkdirPolicy();
      const ch = loadWorkerFleetPolicy().drivers['child-harness'];
      const contract = wd.resolveCurrentElanWorkdir({ run: `batch-${process.pid}-${Date.now().toString(36)}`, repo,
        worktreeRoot: ch?.workspaceDir ?? null, salvageRoot: ch?.salvageDir ?? null }, wpolicy);
      // FLEET-BATCH-GOAL-DELIVERABLE: the kinds a goal may name (a goal naming none stays a code body)
      const bodyKinds = goals.some((g) => g.deliverable || g.completion || g.verb) ? await batch.loadBatchBodyKinds() : null;
      if (opts.kind === 'subagent') {
        const { subagentBatchPolicy } = await import('../worker/fleet-batch-capacity.js');
        const { loadFleetPoolPolicy } = await import('../worker/fleet-pool.js');
        policy = subagentBatchPolicy(policy, goals.some(g => { const body = batch.resolveBatchGoalBody(g, bodyKinds); return !body.ok || body.code; }), loadFleetPoolPolicy());
      }
      const onHq = hqIdentity === 'hq';
      const measureRemote = !placedWorker && opts.kind === 'child-harness' && contract.universe === 'prod'
        && ((onHq && policy.refuseLocalOnHq) || batch.batchSlots(host, policy).cpuSlots === 0);
      // REPAIR-PLACEMENT-NEEDS-PR-READ: prefer direct PR access. Only HQ can supply a bundle to a spot.
      const remoteMod = await import('../worker/fleet-batch-remote.js');
      const prAccess = remoteMod.batchNeedsPrAccess(goals);
      const prefer = remoteMod.batchPreferHost(goals);
      const avoid = remoteMod.batchAvoidHosts(goals);
      const facts = measureRemote ? (await import('../kit/resource-facts/index.js')).resourceFacts({ fresh: true }) : undefined;
      const readRoom = () => remoteMod.batchRemoteRoom(host.hostname, policy, { facts, repairViaHq: onHq, admit: identity.remote, prAccess, ...(prefer ? { prefer } : {}), ...(avoid.length ? { avoid } : {}) });
      const remoteRoom = measureRemote ? readRoom() : undefined;
      const byHost = remoteRoom || placedWorker ? {}
        : await batchCensus(identity, async () => (await (await import('../worker/census.js')).liveWorkerCensus()).kpi.byHost);
      const eligibleRemoteHosts = contract.universe === 'prod' && opts.kind === 'child-harness' && Object.keys(byHost).length > 0
        ? ((hands) => (prAccess ? remoteMod.prAccessHosts(hands) : hands))((await import('../kit/resource-facts/index.js')).hostsByTag('role:hand').filter(identity.remote))
        : undefined;
      // FLEET-BATCH-POOL-GATE: an agy:* brain burns the fleet-pool payer «agy» — its gate (concurrency × live pace) caps the capsules
      const payer = goals.map((g) => batch.batchGoalPayer(g, opts.brain)).find((p) => p !== null) ?? null;
      let accountGate: import('../worker/fleet-batch.js').BatchAccountGate | null = null;
      if (payer) {
        const { loadFleetPoolPolicy } = await import('../worker/fleet-pool.js');
        const { liveAccountGate } = await import('../worker/fleet-pool-live.js');
        accountGate = { payer, ...liveAccountGate(loadFleetPoolPolicy())(payer) };
      }
      // Both SSH entry points launch a local batch. A direct goals file has no HQ collector.
      const { isShipMode, loadShipToHqPolicy } = await import('../worker/capsule-ship-to-hq.js');
      const conductorBatch = process.env.FLEET_BATCH_WORK && opts.goalsFile === resolve(process.env.FLEET_BATCH_WORK, 'goals.json');
      const capsuleBody = (await import('../kit/hetero-body/contract.js')).loadHeteroBodyContract().codeSlice.includes(opts.kind);
      const dispatchedForHarvest = capsuleBody && !!(receipt || conductorBatch) && isShipMode(loadShipToHqPolicy(workerFleetPolicyPath()), process.env);
      const { batchFileDoor } = await import('../worker/fleet-file-lanes.js');
      const { snapshotOpenPrSource } = await import('../kit/work-pull/open-pr-pages.js');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      // HQ already checked the governed snapshot for dispatched workers (spot hosts have no GitHub access).
      // A slice opens no pull request; its captain opens one for the whole union. A host without GitHub access would wait for that list until its time is up.
      const slice = receipt?.deliverable === 'code' && typeof receipt.branch === 'string';
      const fileDoor = goals.some(g => g.files?.length) ? batchFileDoor(join(effectiveInstanceRoot(), 'fleet-file-lanes'),
        () => conductorBatch || dispatchedForHarvest || suppliedByHq || slice ? [] : snapshotOpenPrSource(repo)) : undefined;
      const common = { overlapRoot: effectiveInstanceRoot(), fileDoor, dispatchedForHarvest, remoteRoom, eligibleRemoteHosts, startVersionRoot, goals, kind: opts.kind, host, policy, llmSlots, hqHost, hqIdentity, byHost, accountGate,
        ...(capsuleBody ? { wallclockDeadlineAtMs: batchStartedAtMs + policy.goalTimeoutMin * 60_000 } : {}),
        params: { repo, ...(opts.graph ? { graph: resolve(opts.graph) } : {}) }, bodyKinds,
        ...(capsuleBody ? { workdir: { contract, policy: wpolicy } } : {}) };
      // CHILD-HARNESS-BATCH-REMOTE-SPAWN-8: the remote-batch-run rows this batch wrote (placed in prod only)
      const remoteRuns: import('../worker/fleet-batch-run-record.js').FleetBatchRemoteRunRecord[] = [];
      let result;
      if (opts.dryRun) result = await batch.runFleetBatch({ ...common, dryRun: true, fleet: { spawn: async () => ({ ok: false, refused: 'dry run', selection: null }), collect: async () => ({ refused: 'dry run' }), stop: async () => ({ ok: false, refused: 'dry run' }) } });
      else {
        const { createWorkerFleet } = await import('../worker/fleet.js');
        const { createChildHarnessFleetDriver } = await import('../worker/fleet-child-harness.js');
        const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
        const { nexusRootDir } = await import('../nexus/paths.js');
        const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
        const abort = new AbortController();
        const onSig = (): void => abort.abort();
        process.once('SIGINT', onSig);
        if (opts.kind === 'subagent') process.once('SIGTERM', onSig);
        const { watchLease } = await import('../worker/body-lease.js');
        const unwatchLease = conductorBatch ? watchLease(process.env.FLEET_BATCH_WORK!, why => abort.abort(why)) : () => {};
        try {
          const drivers: import('../worker/fleet.js').FleetDriver[] = [createChildHarnessFleetDriver()];
          if (opts.kind === 'subagent') drivers.push(await (await import('../worker/fleet-subagent-capsule.js')).liveSubagentCapsuleFleetDriver(goals.length > 1));
          if (opts.kind === 'mission') drivers.push((await import('../worker/fleet-mission.js')).createMissionFleetDriver());
          if (opts.kind === 'hand' && opts.handBackend) {
            const { createHandFleetDriver, elsSocketRequester } = await import('../worker/fleet-hand.js');
            const { createFleetAcpHand } = await import('../worker/fleet-hand-acp.js');
            const hand = createFleetAcpHand(opts.handBackend, repo, join(nexusRootDir(), 'hand-handoffs'));
            drivers.push(createHandFleetDriver(elsSocketRequester(), { hand }));
          }
          const fleet = createWorkerFleet({ store, drivers });
          const { createRemoteBatchFleet } = await import('../worker/fleet-batch-remote.js');
          const remoteFleet = (host: string) => createRemoteBatchFleet(host, { timeoutMs: 2 * policy.goalTimeoutMin * 60_000 });
          // FLEET-BATCH-CELL-CLAIM-DEDUPE — goals naming a cell claim it through the one assignment door (nexus lease ledger);
          // the door's stale-lease scan runs first so a batch that died holding a cell does not block it.
          let cellDoor: import('../worker/fleet-batch.js').BatchCellDoor | undefined;
          if (goals.some((g) => g.cellId)) {
            const { fleetDoor, liveAssignParts, releaseStale } = await import('../worker/assign.js');
            const parts = liveAssignParts();
            if (parts.policy) {
              let census = null;
              try { census = await (await import('../worker/census.js')).liveWorkerCensus(); } catch { /* census absence cannot establish that a worker is gone */ }
              releaseStale(parts.store, census, Date.now(), parts.policy);
              cellDoor = fleetDoor({ policy: parts.policy, store: parts.store, silenceMin: parts.silenceMin, now: () => Date.now() });
            }
          }
          const { hostname } = await import('node:os');
          // FLEET-GOAL-AUTO-DECOMPOSE — every goal walks graphs/work/goal-decompose.yaml first (where the batch runs here):
          // small / sub-cell → launched below · big → split and run as sub-cells · open questions → a decision card, no launch.
          const dec = await import('../worker/fleet-decompose.js');
          const decPolicy = dec.loadFleetDecomposePolicy();
          // FLEET-INDIVISIBLE-SKIP-DECOMPOSE — `--no-decompose` or a goal's «indivisible: true» launches it as one capsule, no walk
          const asOne = goals.filter((g) => opts.decompose === false || g.indivisible === true);
          const toWalk = goals.filter((g) => !asOne.includes(g));
          const planBeforeSplit = batch.planFleetBatch(common);
          const { placement } = planBeforeSplit;
          if (opts.localOnly && placement.mode !== 'local') throw new Error('Local batch placement unavailable');
          const split = toWalk.length > 0
            ? await batch.decomposeIfReady(planBeforeSplit, async () => {
              const { decomposeBatchGoals } = await import('../worker/fleet-decompose-batch.js');
              const { runGoalDecompose } = await import('../worker/fleet-decompose-graph.js');
              const { liveFleetDecomposePorts } = await import('../worker/fleet-decompose-live.js');
              const ports = await liveFleetDecomposePorts({ policy: decPolicy, repo, eln: contract.eln.argv, signal: abort.signal });
              // a non-code goal (or one refused for its kinds) is launched as is — its work graph is its plan, never a code split
              const asIs = (g: import('../worker/fleet-batch.js').BatchGoal): boolean => { const b = batch.resolveBatchGoalBody(g, bodyKinds); return !b.ok || !b.code; };
              return decomposeBatchGoals(toWalk, (g, onRouted) => runGoalDecompose(g, ports, { onRouted }), asIs);
            })
            : null;
          const launchGoals = await fleetLaunchGoals(goals, asOne, split);
          let remote: import('../worker/fleet-batch.js').BatchRemoteDispatch | undefined;
          const placedInProd = opts.kind === 'child-harness' && contract.universe === 'prod' && placement.mode === 'placed';
          if (placedInProd) {
            const { execFileSync } = await import('node:child_process');
            try {
              const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: repo, encoding: 'utf8' }).trim();
              remote = (await import('../worker/fleet-batch-run-record.js')).withRemoteBatchRunRecord(
                (await import('../worker/fleet-batch-remote.js')).liveBatchRemote(origin, policy.goalTimeoutMin * 60_000, {}, { runId: contract.run, repo, facts, shipSpots: onHq, bodyKinds }),
                { runId: contract.run, originHost: hostname().split('.')[0]!, onRecord: (r) => { remoteRuns.push(r); } });
            } catch { /* no verifiable repository or transport policy */ }
          }
          const [launched, handled] = await Promise.all([
            launchGoals.length > 0 || !split ? batch.runFleetBatch({ ...common, goals: launchGoals, fleet, remote, remoteFleet: placedInProd ? undefined : remoteFleet, owner: 'cli', signal: abort.signal,
              // stdout stays one JSON document; a wait is still named while it lasts, or the batch looks hung.
              onProgress: opts.json ? (line) => { if (line.startsWith('[waiting]')) console.error(line); } : (line) => { console.log(fleetBatchProgressLine(line)); },
              ...(cellDoor ? { cellDoor } : {}), claimSeat: `fleet-batch@${hostname().split('.')[0]}#${process.pid}` }) : null,
            split ? split.done : null,
          ]);
          const byId = new Map(goals.map(g => [g.id, g] as const));
          const envelopes = [
            ...(handled?.handled ?? []).map(e => ({ ...batch.batchBrainEvidence(byId.get(e.id)), ...e })),
            ...(launched?.envelopes ?? []),
          ];
          const plan = launched?.plan ?? batch.planFleetBatch({ ...common, goals: [] });
          result = { plan, envelopes, maxConcurrent: launched?.maxConcurrent ?? 0, worktreesLeft: launched?.worktreesLeft ?? 0,
            summary: (await import('../worker/fleet-batch-cli-summary.js')).fleetBatchCliSummary(goals.length, launched?.envelopes ?? [], launched?.summary ?? null, handled?.handled ?? [],
              (handled?.outcomes ?? []).filter((o) => o.terminal === 'indivisible').map((o) => o.goal)) };
          // the outcomes ledger the size node reads (past failures per cell)
          const { appendOutcomeRows } = await import('../worker/fleet-decompose-live.js');
          appendOutcomeRows(decPolicy, envelopes.flatMap((e) => {
            const g = byId.get(e.id);
            return g?.cellId && !e.lane.startsWith('decompose:') && (e.state === 'done' || e.state === 'failed' || e.state === 'timeout' || e.state === 'stopped')
              ? [{ cell: g.cellId, state: e.state, summary: e.summary, ...(g.parent ? { parent: g.parent } : {}) }] : [];
          }));
        } finally { unwatchLease(); process.off('SIGINT', onSig); if (opts.kind === 'subagent') process.off('SIGTERM', onSig); store.close(); }
      }
      result = { ...result, envelopes: [...refused, ...result.envelopes], summary: refused.length ? `${result.summary} · launch refused ${refused.length}` : result.summary };
      if (opts.json) { await writeStdoutJson(JSON.stringify({ ...result, runId: contract.run }, null, 2) + '\n'); }
      else {
        const s = result.plan.slots;
        console.log(`slots ${s.slots} (limited by ${s.limitedBy}) · ram ${s.ramSlots} (${Math.round(s.usableRamMb)} MiB ÷ ${s.perCapsuleMb}) · cpu ${s.cpuSlots} · llm ${s.llmSlots ?? '—'}`);
        for (const l of result.plan.lanes) console.log(`  ${l.serial ? 'serial' : 'single'} ${l.lane}: ${l.goals.join(' → ')}`);
        const { fleetBatchEnvelopeLines } = await import('../worker/fleet-batch-cli-summary.js');
        for (const line of fleetBatchEnvelopeLines(result.envelopes, measureRemote ? readRoom : undefined)) console.log(line);
        for (const r of remoteRuns) console.log(`[remote-batch-run] ${r.runId} ${r.originHost} → ${r.executionHost}`);
        console.log(result.summary);
      }
      if (result.envelopes.some((e) => e.state === 'failed' || e.state === 'refused' || e.state === 'timeout') || result.worktreesLeft > 0) process.exitCode = 1;
      // An in-process body may have started subscription workers. They outlive the call and would keep this command open.
      await (await import('../llm/acp-llm/route.js')).disposeAcpBrainPools().catch(() => {});
    });

  // MISSION-AUTO-HARVEST — the supervisor that launches an agent mission for a board cell registers it once; the fleet conductor's
  // harvest node adopts it and, when the mission ends, pushes · opens the cell PR · light-pregates · queues it (no supervisor needed).
  fleetCmd.command('mission-harvest').description('Supervisor missions the fleet conductor harvests (graphs/policies/mission-harvest.yaml)')
    .command('register')
    .description('Register a launched mission for its board cell (an inbox line — adopted on the next conductor tick) · again with --claim renews the claim')
    .requiredOption('--host <host>', 'the hand host the mission runs on').requiredOption('--mission <id>', 'the mission id `eln mission run` printed')
    .requiredOption('--cell <id>', 'the board cell it builds').requiredOption('--branch <ref>', 'the branch it commits on')
    .requiredOption('--checkout <path>', 'its work tree on the host (~/… or absolute)')
    .option('--board <version>', 'the board (default: the working board)').option('--base <ref>', 'the ref its work starts from (default: policy base · a parent branch = stacked)')
    .option('--seat <seat>', 'the supervisor seat (default: ELANOUS_TRACK or OP)').option('--claim', 'the supervisor keeps the harvest for claim_min').option('--json')
    .option('--goal <id>', 'the goal the mission builds when it is not the cell (named on its PR and on every harvest event)')
    .action(async (opts: { host: string; mission: string; cell: string; branch: string; checkout: string; board?: string; base?: string; seat?: string; claim?: boolean; json?: boolean; goal?: string }) => {
      const { loadMissionHarvestPolicy, registerSupervisorMission } = await import('../kit/fleet-conductor/mission-harvest.js');
      const { listChecklist } = await import('../release-loop/checklist.js');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      const board = opts.board ?? (await import('../release-loop/working-version.js')).liveWorkingVersion().version;
      let cell: { id: string; title: string; priority?: string | null } | undefined;
      try { cell = listChecklist(board).items.find(i => i.id === opts.cell); } catch { cell = undefined; }
      if (!cell) { console.error(`mission-harvest register: ${opts.cell} is not a cell of board ${board}`); process.exitCode = 2; return; }
      const policy = loadMissionHarvestPolicy();
      const dir = join(process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor');
      const r = registerSupervisorMission(dir, policy, { missionId: opts.mission, host: opts.host, cell: cell.id, version: board, priority: cell.priority ?? '',
        title: cell.title, branch: opts.branch, checkout: opts.checkout, base: opts.base ?? policy.base, seat: (opts.seat ?? process.env.ELANOUS_TRACK ?? 'OP').toUpperCase(), claim: opts.claim === true,
        ...(opts.goal && opts.goal !== cell.id ? { goal: opts.goal } : {}) }, new Date());
      if (!r.ok) { console.error(`mission-harvest register: ${r.why}`); process.exitCode = 2; return; }
      if (opts.json) { await writeStdoutJson(JSON.stringify(r.line) + '\n'); return; }
      console.log(`registered ${r.line.goal ? `${r.line.goal} (cell ${r.line.cell})` : r.line.cell} · mission ${r.line.missionId.slice(0, 8)} on ${r.line.host} · ${r.line.branch}${r.line.claim ? ` · claimed ${policy.claimMin} min` : ''} — the fleet conductor adopts it next tick`);
    });

  // UNIFIED-FLEET-POOL — one pool over every body (src/worker/fleet-pool.ts · live world src/worker/fleet-pool-live.ts).
  const poolCmd = fleetCmd.command('pool').description('One pool for every body — no count cap · bodies join/leave as world rows · preemptible leases');
  poolCmd
    .command('run')
    .description('Run step tasks or CLI goals ({id, prompt, workKind, payer?}) through the fleet pool')
    .requiredOption('--tasks <file>', 'JSON array of step tasks or CLI goals')
    .requiredOption('--hosts <list>', 'Worker hosts (comma-separated) with a child-harness body each')
    .option('--join-file <file>', 'YAML list of body rows re-read every tick (append a row to join a body mid-run)')
    .option('--no-local', 'No in-process body on this host')
    .option('--json', 'Print the report as JSON')
    .action(async (opts: { tasks: string; hosts: string; joinFile?: string; local?: boolean; json?: boolean }) => {
      const { readFileSync } = await import('node:fs');
      const { runFleetPool } = await import('../worker/fleet-pool-live.js');
      const tasks = JSON.parse(readFileSync(opts.tasks, 'utf8')) as import('../worker/fleet-pool-live.js').LivePoolTask[];
      const hosts = opts.hosts.split(',').map((h) => h.trim()).filter(Boolean);
      const r = await runFleetPool({ tasks, hosts, ...(opts.joinFile ? { joinFile: opts.joinFile } : {}), local: opts.local !== false,
        onEvent: (l) => { if (!opts.json) console.log(l); } });
      if (opts.json) { await writeStdoutJson(JSON.stringify(r, null, 2) + '\n'); }
      else {
        const s = r.snapshot;
        console.log(`tasks ${r.tasks} · wall ${r.wallSec}s (old fixed 11 ≥ ${r.oldCapWallSec}s) · peak ${s.peakLive} · delivered ${s.delivered} · failed ${s.failed} · redispatched ${s.redispatched} · resumed ${s.resumedFromCheckpoint} · duplicates ${s.duplicatesDropped} · leases left ${s.leases.length} · parent tokens ${JSON.stringify(s.parentTokens)}`);
      }
      if (r.snapshot.failed > 0 || r.snapshot.leases.length > 0) process.exitCode = 1;
    });

  fleetCmd.command('ws').description('Capsule workspace pool').command('ls')
    .description('List snapshot readiness and ledger-derived references').option('--json')
    .action(async () => {
      const { snapshotInventory } = await import('../worker/capsule-snapshot-pool.js');
      await writeStdoutJson(JSON.stringify(snapshotInventory(), null, 2) + '\n');
    });
}

/** A goals file: a JSON array of {goal, files?, id?, cell?|cellId?, parent?, pr?, indivisible?, deliverable?, completion?} (or strings), else one goal
 *  per non-empty line (# = comment). */
export function parseGoalsText(text: string): { isolationLevel?: import('../worker/capsule-isolation.js').IsolationLevel; isolationTags?: string[]; expectedMinutes?: number; security4?: string; goal: string; files?: string[]; id?: string; cellId?: string; parent?: string; pr?: number; preferHost?: string; recovery?: import('../worker/repair-recovery.js').RepairRecovery; timeoutMin?: number; avoidHosts?: string[]; pastFailures?: number; indivisible?: boolean; deliverable?: string; completion?: string; verb?: string; base?: string; branch?: string; seat?: string; correlation?: string; askRunId?: string; brain?: string; brains?: string[]; difficulty?: string; priority?: string; contract?: unknown }[] {
  const t = text.trim();
  if (t.startsWith('[')) {
    const arr = JSON.parse(t) as unknown[];
    return arr.flatMap((x) => {
      if (typeof x === 'string') return x.trim() ? [{ goal: x.trim() }] : [];
      if (!x || typeof x !== 'object' || typeof (x as { goal?: unknown }).goal !== 'string') return [];
      const o = x as { isolationLevel?: unknown; isolationTags?: unknown; expectedMinutes?: unknown; security4?: unknown; goal: string; brains?: unknown; files?: unknown; id?: unknown; cell?: unknown; cellId?: unknown; parent?: unknown; pr?: unknown; preferHost?: unknown; recovery?: unknown; timeoutMin?: unknown; avoidHosts?: unknown; pastFailures?: unknown; indivisible?: unknown; deliverable?: unknown; completion?: unknown; verb?: unknown; base?: unknown; branch?: unknown; seat?: unknown; correlation?: unknown; askRunId?: unknown; brain?: unknown; difficulty?: unknown; priority?: unknown; contract?: unknown };
      // a named deliverable/completion that is not a non-empty word is refused before any claim or spawn — never silently a code goal
      const word = (v: unknown, field: string): string | undefined => {
        if (v === undefined) return undefined;
        if (typeof v === 'string' && v.trim()) return v.trim();
        throw new Error(`goals file: ${field} must be a non-empty string (goal: ${o.goal.slice(0, 60)})`);
      };
      const deliverable = word(o.deliverable, 'deliverable'); const completion = word(o.completion, 'completion'); const verb = word(o.verb, 'verb'); const brain = word(o.brain, 'brain');
      for (const [name, value] of [['base', o.base], ['branch', o.branch], ['seat', o.seat], ['correlation', o.correlation], ['askRunId', o.askRunId]] as const) {
        if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new Error(`goals file: ${name} must be a non-empty string`);
      }
      const cell = typeof o.cell === 'string' && o.cell.trim() ? o.cell.trim() : typeof o.cellId === 'string' && o.cellId.trim() ? o.cellId.trim() : undefined;
      if (o.isolationTags !== undefined && (!Array.isArray(o.isolationTags) || !o.isolationTags.every(t => typeof t === 'string'))) throw new Error('goals file: isolationTags must be strings');
      if (o.expectedMinutes !== undefined && (typeof o.expectedMinutes !== 'number' || !Number.isFinite(o.expectedMinutes) || o.expectedMinutes < 0)) throw new Error('goals file: expectedMinutes must be finite and nonnegative');
      if (o.isolationLevel !== undefined && !['L0', 'L1', 'L2a', 'L2b', 'L3'].includes(String(o.isolationLevel))) throw new Error('Invalid isolation level');
      return [{ isolationLevel: o.isolationLevel as import('../worker/capsule-isolation.js').IsolationLevel | undefined, isolationTags: o.isolationTags as string[] | undefined, expectedMinutes: o.expectedMinutes as number | undefined, security4: word(o.security4, 'security4'), goal: o.goal, ...(o.contract === undefined ? {} : { contract: o.contract }), ...(Array.isArray(o.files) ? { files: o.files.filter((f): f is string => typeof f === 'string') } : {}), ...(typeof o.id === 'string' ? { id: o.id } : {}),
        ...(typeof o.difficulty === 'string' ? { difficulty: o.difficulty } : {}),
        ...(typeof o.priority === 'string' ? { priority: o.priority } : {}),
        ...(cell ? { cellId: cell } : {}), ...(typeof o.parent === 'string' && o.parent.trim() ? { parent: o.parent.trim() } : {}),
        ...(typeof o.pr === 'number' && Number.isSafeInteger(o.pr) && o.pr > 0 ? { pr: o.pr } : {}),
        ...(o.recovery !== undefined ? { recovery: parseRepairRecovery(o.recovery) } : {}),
        ...(typeof o.preferHost === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(o.preferHost) ? { preferHost: o.preferHost } : {}),
        ...(typeof o.timeoutMin === 'number' && Number.isInteger(o.timeoutMin) && o.timeoutMin > 0 ? { timeoutMin: o.timeoutMin } : {}),
        ...(Array.isArray(o.avoidHosts) ? ((hs) => (hs.length ? { avoidHosts: hs } : {}))(o.avoidHosts.filter((h): h is string => typeof h === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(h))) : {}),
        ...(typeof o.pastFailures === 'number' && Number.isSafeInteger(o.pastFailures) && o.pastFailures > 0 ? { pastFailures: o.pastFailures } : {}),
        ...(o.indivisible === true ? { indivisible: true } : {}),
        ...(deliverable ? { deliverable } : {}), ...(completion ? { completion } : {}), ...(verb ? { verb } : {}), ...(brain ? { brain } : {}),
        ...(Array.isArray(o.brains) ? { brains: o.brains.filter((b): b is string => typeof b === 'string' && !!b.trim()) } : {}),
        ...(typeof o.base === 'string' ? { base: o.base } : {}), ...(typeof o.branch === 'string' ? { branch: o.branch } : {}), ...(typeof o.seat === 'string' ? { seat: o.seat } : {}),
        ...(typeof o.correlation === 'string' ? { correlation: o.correlation } : {}), ...(typeof o.askRunId === 'string' ? { askRunId: o.askRunId } : {}) }];
    });
  }
  return t.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((goal) => ({ goal }));
}
