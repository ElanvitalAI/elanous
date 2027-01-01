import { unionMember } from '../worker/union-member.js';
import { askRedTest, redProof, UNSTEADY } from '../worker/already-green.js';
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
import { loadClosedPart } from '../closed-folder.js';

export interface PaidBatchLease { batch: string; backend: string; pass: string; url: string }
/** proprietary/fleet/paid-batch: asks our own relay for a batch with a money limit. A copy without it refuses only `--paid-brain`. */
interface PaidBatchPart {
  openPaidBatch(route: string, limit: number, goals: unknown[], asker: string): Promise<PaidBatchLease>;
  closePaidBatch(lease: PaidBatchLease): Promise<void>;
}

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

  // HOST-MEMORY-LEDGER: the launch line of a hand tab asks for its memory seat before it becomes the agent.
  fleetCmd.command('hand-seat', { hidden: true }).requiredOption('--kind <runtime>').requiredOption('--mb <n>').requiredOption('--owner <seat>').requiredOption('--pid <n>')
    .action(async (o: { kind: string; mb: string; owner: string; pid: string }) => {
      const { handSeatRefusal } = await import('../worker/body-seat.js');
      const why = handSeatRefusal({ owner: o.owner, kind: o.kind, mb: Number(o.mb), pid: Number(o.pid) });
      if (why) { process.stdout.write(why + '\n'); process.exitCode = (await import('../kit/hand-spawn/index.js')).HAND_SEAT_FULL; }
    });

  // scripts/land/check-box.sh asks this before a landing or pregate check starts.
  fleetCmd.command('check-seat', { hidden: true }).requiredOption('--mb <n>').requiredOption('--owner <id>').requiredOption('--pid <n>').requiredOption('--wait-sec <n>').requiredOption('--poll-sec <n>')
    .action(async (o: { mb: string; owner: string; pid: string; waitSec: string; pollSec: string }) => {
      const { checkSeatRefusal } = await import('../worker/body-seat.js');
      const why = await checkSeatRefusal({ owner: o.owner, kind: 'land', mb: Number(o.mb), pid: Number(o.pid), waitMs: Number(o.waitSec) * 1000, tickMs: Number(o.pollSec) * 1000 });
      if (why) { process.stdout.write(why + '\n'); process.exitCode = (await import('../kit/hand-spawn/index.js')).HAND_SEAT_FULL; }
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
    .option('--paid-brain <route>', 'Named paid relay route (requires --paid-limit-usd)')
    .option('--paid-limit-usd <amount>', 'Maximum dollars for this paid subagent batch')
    .option('--local-only', 'Refuse placement outside this host')
    .option('--no-decompose', 'Launch every goal as one capsule — skip goal-decompose (a goal\'s own «indivisible: true» skips it for that goal)')
    .option('--dry-run', 'Print the plan (slots · lanes · placement) without spawning')
    .option('--json', 'Print the plan and the envelopes as JSON')
    .action(async (opts: { goalsFile: string; localOnly?: boolean; kind: string; graph?: string; handBackend?: string; repo?: string; llmSlots?: string; brain?: string; paidBrain?: string; paidLimitUsd?: string; decompose?: boolean; dryRun?: boolean; json?: boolean }) => {
      if (!!opts.paidBrain !== !!opts.paidLimitUsd) { console.error('A paid brain and its dollar limit must be given together.'); process.exitCode = 1; return; }
      if (opts.paidBrain && (opts.kind !== 'subagent' || opts.brain || !Number.isFinite(Number(opts.paidLimitUsd)) || Number(opts.paidLimitUsd) <= 0)) {
        console.error('A paid brain requires a positive dollar limit and the subagent kind.'); process.exitCode = 1; return;
      }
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
      if (opts.kind === 'hand' ? Boolean(opts.graph) !== Boolean(opts.handBackend) : opts.graph || opts.handBackend) {
        console.error('eln fleet batch: --kind hand graph jobs require both --graph and --hand-backend');
        process.exitCode = 1;
        return;
      }
      const text = readFileSync(opts.goalsFile === '-' ? 0 : opts.goalsFile, 'utf8');
      let rawGoals: ReturnType<typeof parseGoalsText>;
      try { rawGoals = parseGoalsText(text); } catch (e) { console.error(`eln fleet batch: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; return; }
      if (rawGoals.length === 0) { console.error('eln fleet batch: no goals in the goals file'); process.exitCode = 1; return; }
      const repo = resolve(opts.repo ?? process.cwd());
      const { preflightBatchGoal } = await import('../worker/fleet-batch-preflight.js');
      const snapshots = (await import('../worker/fleet-proof-snapshot.js')).createFleetProofSnapshots();
      // Resolve once before admission; the same immutable base is carried to each body.
      let proofBase: string | undefined;
      let proofRoot: string | undefined;
      let proofError: string | undefined;
      const needsMain = opts.kind === 'subagent' && rawGoals.some(g => !g.base && !g.pr)
        && !process.env.ELANOUS_UNIVERSE_HEAD_SHA && !process.env.ELANOUS_UNIVERSE_PATCH_HASH;
      if (needsMain) {
        try {
          const { freshCapsuleMain } = await import('../worker/fleet-child-harness-worktree.js');
          const { realChildHarnessHost } = await import('../worker/fleet-child-harness.js');
          proofBase = freshCapsuleMain(repo, realChildHarnessHost.git);
          proofRoot = snapshots.read(repo, proofBase);
        } catch { proofError = 'proof-main-unavailable: cannot read or prepare remote main'; }
      }
      const refused: import('../worker/fleet-batch.js').BatchEnvelope[] = [];
      const { accountRefusal, buildHas, judgeLaunch } = await import('../worker/launch-door.js');
      const installed = rawGoals.some(g => g.build) ? (await import('../version/build-stamp.js')).cliBuildIdentity().sha : '';
      const { spawnSync } = await import('node:child_process');
      const git = (args: readonly string[]) => spawnSync('git', [...args], { cwd: repo, stdio: 'ignore', timeout: 30_000 });
      const explicitRoots = new Map<string, { root: string; sha: string } | null>();
      const rootForBase = async (base: string): Promise<{ root: string; sha: string } | null> => {
        if (explicitRoots.has(base)) return explicitRoots.get(base) ?? null;
        try {
          const { ensureCapsuleCommit } = await import('../worker/fleet-child-harness-worktree.js');
          const { realChildHarnessHost } = await import('../worker/fleet-child-harness.js');
          ensureCapsuleCommit(repo, base, realChildHarnessHost.git);
          const sha = realChildHarnessHost.git(repo, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim();
          const root = snapshots.read(repo, sha);
          const pinned = { root, sha };
          explicitRoots.set(base, pinned);
          return pinned;
        } catch { explicitRoots.set(base, null); return null; }
      };
      if (opts.kind === 'subagent') for (const goal of rawGoals) if (goal.base && !goal.pr) await rootForBase(goal.base);
      const goals = (() => {
        try {
          return rawGoals.flatMap((goal, i) => {
            const id = goal.id?.trim() || `g${i + 1}`;
            const pinned = needsMain && !goal.base && !goal.pr;
            const explicit = opts.kind === 'subagent' && goal.base && !goal.pr ? explicitRoots.get(goal.base) : undefined;
            const { contract, error: lintError, warnings } = preflightBatchGoal({ ...goal, id }, pinned && proofRoot ? proofRoot : explicit?.root ?? repo);
            const unavailable = !!(pinned && proofError) || explicit === null;
            const error = pinned && proofError ? proofError : explicit === null ? 'proof-base-unavailable: cannot read the body base' : lintError;
            for (const warning of warnings) console.error(`⚠ ${warning}`);
            const no = judgeLaunch({ goal: goal.goal, ...(error ? { missing: error } : {}) });
            if (no || 'error' in contract) {
              refused.push({ id, goal: goal.goal, lane: 'launch', workerId: null, state: 'refused', summary: no?.why ?? 'the goal has no contract', refusal: unavailable ? 'main-unavailable' : no?.code ?? 'no-input', left: [] });
              return [];
            }
            // Keep the serialized contract in the prompt consistent with the admitted contract.
            const { contractFromDocument, contractDocumentBlock } = require('../kit/goal-contract/index.js') as typeof import('../kit/goal-contract/index.js');
            const embedded = contractFromDocument(goal.goal);
            const text = 'value' in embedded && 'value' in contract
              ? goal.goal.replace(/(^## CONTRACT[ \t]*\r?\n)\s*```ya?ml[ \t]*\r?\n[\s\S]*?^\s*```[ \t]*\r?$/m, contractDocumentBlock(contract.value))
              : goal.goal;
            return [{ ...goal, goal: text, id, ...(pinned && proofBase ? { base: proofBase } : explicit ? { base: explicit.sha } : {}), contract: 'value' in contract ? contract.value : undefined }];
          });
        } finally { snapshots.dispose(); }
      })();
      let paidPart: PaidBatchPart | null = null, paidLease: PaidBatchLease | undefined;
      let paidStop = false, paidAbort: AbortController | undefined, paidClosing: Promise<void> | undefined;
      const revokePaid = (): Promise<void> => {
        if (!paidLease) return Promise.resolve();
        return paidClosing ??= paidPart!.closePaidBatch(paidLease);
      };
      const onPaidStop = () => { paidStop = true; paidAbort?.abort(); if (paidLease) void revokePaid().catch(() => {}); };
      if (opts.paidBrain && !opts.dryRun) { process.once('SIGINT', onPaidStop); process.once('SIGTERM', onPaidStop); }
      try {
      if (opts.paidBrain && goals.length && !opts.dryRun) {
        if (goals.some(g => g.brain || g.brains?.length)) throw new Error('A paid batch cannot override individual brains.');
        paidPart = await loadClosedPart<PaidBatchPart>('fleet/paid-batch');
        if (!paidPart) throw new Error('This copy opens no paid batches.');
        paidLease = await paidPart.openPaidBatch(opts.paidBrain, Number(opts.paidLimitUsd), goals.map(g => ({ goal: g.goal, verb: g.verb, security4: g.security4, contract: g.contract })), `goal:${goals.map(g => g.id).join(',')}`.replace(/[^A-Za-z0-9._:,+-]/gu, '-').slice(0, 240));
        if (paidStop) throw new Error('The paid batch was stopped.');
        if (!opts.json) console.error(`Paid batch ${paidLease.batch}.`);
        for (const g of goals) Object.assign(g, { brainReceipt: `paid:${paidLease.batch}`, brainEnv: {
          ELANOUS_LLM_MODEL: `hq:${paidLease.backend}`, ELANOUS_BRAIN_RELAY_URL: paidLease.url, ELANOUS_BRAIN_RELAY_TOKEN: paidLease.pass,
        } });
      }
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
      // FLEET-LAUNCH-DOOR: who holds the cell, the build and the room are asked before a brain is paid or a goal is split. The host that runs the body
      // answers for its own build and room: a batch this host only sends on carries `build` in the goal, and that host asks again.
      const doorPolicy = batch.loadFleetBatchPolicy();
      const here = opts.kind !== 'child-harness' || !!opts.localOnly || placedWorker || !(hqIdentity === 'hq' && doorPolicy.refuseLocalOnHq) && batch.batchSlots(host, doorPolicy).cpuSlots > 0;
      const assigned = !opts.dryRun && goals.some(g => g.cellId) ? await liveCellDoor() : null;
      const room = here && !opts.dryRun && opts.kind === 'child-harness' && !doorPolicy.slotWait ? batch.batchSlots(host, doorPolicy) : null;
      goals.splice(0, goals.length, ...goals.filter(goal => {
        const holder = goal.cellId ? assigned?.held(goal.cellId) ?? undefined : undefined;
        const no = judgeLaunch({ goal: goal.goal, ...(holder !== undefined ? { holder: `cell ${goal.cellId} not claimed: ${holder}` } : {}),
          ...(here && goal.build ? { build: { needs: goal.build, has: buildHas(goal.build, installed, git) } } : {}),
          ...(room ? { room: { slots: room.slots, why: `no slot on ${host.hostname}: limited by ${room.limitedBy}` } } : {}) });
        if (no) refused.push({ id: goal.id, goal: goal.goal, lane: 'launch', workerId: null, state: 'refused', summary: no.why, refusal: no.code, left: [] });
        return !no;
      }));
      // MAIN-RED-ALREADY-GREEN: a goal that repairs one failing test asks the test first. Green three times = done, and neither a brain nor a body is asked.
      // A commit this server cannot fetch is not known to be red: the goal goes to another server.
      if (here && !opts.dryRun) for (const goal of goals.filter(g => g.redTest && !g.pr)) {
        const test = await askRedTest({ repo, file: goal.redTest!, goal: goal.id, ...(goal.base ? { base: goal.base } : {}), most: doorPolicy.goalTimeoutMin * 60 });
        // MAIN-REPAIR-HAS-ITS-OUTPUT: this server has just seen what the test prints. A body that got only its name asked for the same thing again (12-31: 73 of 73).
        // The cell of an unsteady test is about its reds. One more green is what it says already, and ends nothing.
        const steady = test.word === 'green' && goal.goal.includes(UNSTEADY);
        if (steady || (test.word !== 'green' && test.word !== 'no-commit')) goals.splice(goals.indexOf(goal), 1, { ...goal, goal: goal.goal + (steady ? '\nIt was green on this server just now, so the red does not come every time. Find what makes the same code give both answers.\n' : test.said) });
        if (steady || test.word !== 'green' && test.word !== 'no-commit') continue;
        goals.splice(goals.indexOf(goal), 1);
        refused.push({ id: goal.id, goal: goal.goal, lane: 'launch', workerId: null, summary: test.said, left: [], ...(test.word === 'green' ? { state: 'done' as const } : { state: 'refused' as const, refusal: 'main-unavailable' as const }) });
      }
      // LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE · 대표 12-09): no capsule starts without a live brain receipt — one per
      // (shape · preferred brain) group: seed ⊕ one-tool ping, the next brain of the shape's ladder on a failed ping (same launch).
      // A goal HQ sent over the wire needs one for any body: the captain refuses a CODE slice whose brain has no receipt. So does any
      // launch that names a brain: without a receipt an in-process body dropped the name and used the default brain, unsaid.
      if (!suppliedByHq && !opts.dryRun && (opts.kind === 'child-harness' || receipt || opts.brain || goals.some(g => g.brain)) && goals.length > 0) {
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
          if (!r.ok) { const no = accountRefusal(r.attempts); for (const g of group) refused.push({ id: g.id, goal: g.goal, lane: 'launch', workerId: null, state: 'refused', brainAttempts: r.attempts, summary: no ? no.why : `brain supply: ${r.refused}`, ...(no ? { refusal: no.code } : {}), left: [] }); continue; }
          if (!opts.json) console.error(`[brain-supply] ${r.receipt.id} · ${shape} · ${r.receipt.brain.model} · ${group.length} goal(s) · expires ${r.receipt.expiresAt}${r.receipt.attempts.length > 1 ? ` · after ${r.receipt.attempts.filter((a) => !a.ok).map((a) => `${a.model}: ${a.reason}`).join(' · ')}` : ''}`);
          for (const g of group) supplied.push(batch.withBrainReceipt(g, r.receipt));
        }
        goals.splice(0, goals.length, ...supplied);
      }
      if (goals.length === 0) {
        if (opts.json) {
          const { classifyCapsuleStage } = await import('../worker/capsule-stage.js');
          await writeStdoutJson(JSON.stringify({ envelopes: refused.map(e => ({ ...e, ...classifyCapsuleStage(e) })) }) + '\n');
        }
        else for (const e of refused) console.error(`[${e.state}] ${e.id} · ${e.summary}`);
        if (refused.some(e => e.state !== 'done')) process.exitCode = 1;
        return;
      }
      const { fakeBrainBatch, FAKE_BRAIN_REFUSAL } = await import('../worker/fleet-capsule-brain.js');
      if (fakeBrainBatch(opts.kind, process.env)) {
        await writeStdoutJson(JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: [...refused, ...goals.map(g => ({ id: g.id, goal: g.goal, lane: 'launch', workerId: null, state: 'refused', summary: FAKE_BRAIN_REFUSAL, left: [] }))] }) + '\n');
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
      const capacity = await import('../worker/fleet-batch-capacity.js');
      policy = capacity.probeBatchPolicy(capacity.wordsBatchPolicy(policy, goals.map(g => batch.resolveBatchGoalBody(g, bodyKinds))), goals);
      const onHq = hqIdentity === 'hq';
      const measureRemote = !placedWorker && opts.kind === 'child-harness' && contract.universe === 'prod'
        && ((onHq && policy.refuseLocalOnHq) || batch.batchSlots(host, policy).cpuSlots === 0);
      // REPAIR-PLACEMENT-NEEDS-PR-READ: prefer direct PR access. Only HQ can supply a bundle to a spot.
      const remoteMod = await import('../worker/fleet-batch-remote.js');
      const { probeHost } = await import('../guardian-agent/hosts.js');
      const prAccess = remoteMod.batchNeedsPrAccess(goals);
      const prefer = remoteMod.batchPreferHost(goals);
      const avoid = remoteMod.batchAvoidHosts(goals);
      const facts = measureRemote ? (await import('../kit/resource-facts/index.js')).resourceFacts({ fresh: true }) : undefined;
      const readRoom = () => remoteMod.batchRemoteRoom(host.hostname, policy, { facts, measure: probeHost, repairViaHq: onHq, admit: identity.remote, prAccess, ...(prefer ? { prefer } : {}), ...(avoid.length ? { avoid } : {}) });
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
      const fileDoor = goals.some(g => g.files?.length || g.pr != null) ? batchFileDoor(join(effectiveInstanceRoot(), 'fleet-file-lanes'),
        () => conductorBatch || dispatchedForHarvest || suppliedByHq || slice ? [] : snapshotOpenPrSource(repo)) : undefined;
      const { takeBodySeats } = await import('../worker/body-seat.js');
      const common = { bodySeats: takeBodySeats(), overlapRoot: effectiveInstanceRoot(), fileDoor, dispatchedForHarvest, remoteRoom, eligibleRemoteHosts, startVersionRoot, goals, kind: opts.kind, host, policy, llmSlots, hqHost, hqIdentity, byHost, accountGate,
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
        paidAbort = abort;
        if (paidStop) abort.abort();
        const onSig = (): void => abort.abort();
        process.once('SIGINT', onSig);
        if (opts.kind === 'subagent') process.once('SIGTERM', onSig);
        const { watchLease } = await import('../worker/body-lease.js');
        const unwatchLease = conductorBatch ? watchLease(process.env.FLEET_BATCH_WORK!, why => abort.abort(why)) : () => {};
        try {
          const { createRemoteBatchFleet } = await import('../worker/fleet-batch-remote.js');
          const remoteFleet = (host: string) => createRemoteBatchFleet(host, { timeoutMs: 2 * policy.goalTimeoutMin * 60_000 });
          // FLEET-BATCH-CELL-CLAIM-DEDUPE — goals naming a cell claim it through the one assignment door (nexus lease ledger);
          // the door's stale-lease scan runs first so a batch that died holding a cell does not block it.
          const cellDoor = assigned?.door;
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
              const ports = await liveFleetDecomposePorts({ policy: decPolicy, repo, eln: contract.eln.argv, signal: abort.signal, hqTakesSplit: !!conductorBatch });
              // a non-code goal (or one refused for its kinds) is launched as is — its work graph is its plan, never a code split
              const asIs = (g: import('../worker/fleet-batch.js').BatchGoal): boolean => { const b = batch.resolveBatchGoalBody(g, bodyKinds); return !b.ok || !b.code; };
              return decomposeBatchGoals(toWalk, (g, onRouted) => runGoalDecompose(g, ports, { onRouted }), asIs);
            })
            : null;
          const launchGoals = await fleetLaunchGoals(goals, asOne, split);
          const drivers: import('../worker/fleet.js').FleetDriver[] = [createChildHarnessFleetDriver()];
          if (opts.kind === 'subagent') drivers.push(await (await import('../worker/fleet-subagent-capsule.js')).liveSubagentCapsuleFleetDriver(launchGoals.length > 1));
          if (opts.kind === 'mission') drivers.push((await import('../worker/fleet-mission.js')).createMissionFleetDriver());
          if (opts.kind === 'ta') drivers.push((await import('../worker/fleet-ta.js')).createTaFleetDriver());
          if (opts.kind === 'hand') {
            if (opts.handBackend) {
              const { createHandFleetDriver, elsSocketRequester } = await import('../worker/fleet-hand.js');
              const { createFleetAcpHand } = await import('../worker/fleet-hand-acp.js');
              const hand = createFleetAcpHand(opts.handBackend, repo, join(nexusRootDir(), 'hand-handoffs'));
              drivers.push(createHandFleetDriver(elsSocketRequester(), { hand }));
            } else {
              const { createHandSliceFleetDriver } = await import('../worker/fleet-hand.js');
              drivers.push(createHandSliceFleetDriver());
            }
          }
          const fleet = createWorkerFleet({ store, drivers });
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
          const harvestDir = join(process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor');
          const spotHarvest: import('../worker/fleet-batch.js').RunFleetBatchInput['spotHarvest'] = async (goal, spotHostName) => {
            try {
              const [{ loadMissionHarvestPolicy, registerSupervisorMission, registrationRefusal }, { workingBoardVersion }, { listChecklist }] = await Promise.all([
                import('../kit/fleet-conductor/mission-harvest.js'), import('../release-loop/working-version.js'), import('../release-loop/checklist.js'),
              ]);
              const mp = loadMissionHarvestPolicy();
              const version = workingBoardVersion();
              const cell = goal.cellId?.trim() || goal.id?.trim() || '';
              let priority = '';
              try { priority = listChecklist(version).items.find(i => i.id === cell)?.priority ?? ''; } catch { priority = ''; }
              const seat = (goal.seat?.trim() || process.env.ELANOUS_TRACK || 'OP').toUpperCase();
              const branch = goal.branch?.trim() || `${seat}/spot-${crypto.randomUUID().slice(0, 8)}`;
              const base = goal.base?.trim() || mp.base;
              const registration = {
                missionId: crypto.randomUUID(), host: spotHostName, cell, version, priority, title: goal.goal, goalText: goal.goal,
                branch, checkout: repo, base, seat, claim: false,
                ...(goal.id?.trim() && goal.id.trim() !== cell ? { goal: goal.id.trim() } : {}),
                ...(goal.duplicateOverrideReason !== undefined ? { duplicateOverrideReason: goal.duplicateOverrideReason } : {}),
              };
              const refusal = registrationRefusal(registration);
              if (refusal) return { ok: false, refused: refusal };
              const { startSpotHarvestMission } = await import('../worker/spot-harvest-mission.js');
              const { contractFromDocument, contractDocumentBlock } = await import('../kit/goal-contract/index.js');
              const prompt = goal.contract && 'error' in contractFromDocument(goal.goal) ? `${goal.goal.trimEnd()}\n\n${contractDocumentBlock(goal.contract)}` : goal.goal;
              const started = await startSpotHarvestMission({ repo, dir: harvestDir, branch, base, prompt, registration });
              try {
                const reg = registerSupervisorMission(harvestDir, mp, { ...registration, ...started }, new Date());
                return reg.ok ? { ok: true, line: `envelope row queued · mission-harvest ${started.missionId}` } : { ok: false, refused: `started mission ${started.missionId} at ${started.checkout}, but registration failed: ${reg.why}` };
              } catch (e) {
                return { ok: false, refused: `started mission ${started.missionId} at ${started.checkout}, but registration failed: ${e instanceof Error ? e.message : String(e)}` };
              }
            } catch (e) {
              return { ok: false, refused: e instanceof Error ? e.message : String(e) };
            }
          };
          const [launched, handled] = await Promise.all([
            launchGoals.length > 0 || !split ? batch.runFleetBatch({ ...common, goals: launchGoals, fleet, remote, remoteFleet: placedInProd ? undefined : remoteFleet, owner: 'cli', signal: abort.signal, spotHarvest,
              // stdout stays one JSON document; a wait is still named while it lasts, or the batch looks hung.
              onProgress: opts.json ? (line) => { if (line.startsWith('[waiting]') || line.startsWith('[started]')) console.error(line); } : (line) => { console.log(fleetBatchProgressLine(line)); },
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
      const { nameOtherBrain } = await import('../worker/fleet-batch-cli-summary.js');
      result = { ...result, envelopes: nameOtherBrain(result.envelopes, id => goals.find(g => g.id === id)?.brain ?? opts.brain) };
      result = { ...result, envelopes: [...refused, ...result.envelopes], summary: refused.length ? `${result.summary} · launch refused ${refused.length}` : result.summary };
      if (opts.json) { await writeStdoutJson(JSON.stringify({ ...result, runId: contract.run, ...(paidLease ? { paidBatch: paidLease.batch } : {}) }, null, 2) + '\n'); }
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
      } finally {
        process.off('SIGINT', onPaidStop); process.off('SIGTERM', onPaidStop);
        if (paidLease) {
          try { await revokePaid(); }
          catch { console.error('The paid batch pass could not be revoked.'); process.exitCode = 1; }
        }
      }
      (await import('./cli-shutdown.js')).endAfterResult();
    });

  fleetCmd.command('bodies').description('What each body (mission · child harness · subagent) finished with each brain, from the conductor\'s batch records')
    .option('--hours <n>', 'length of the second table (default: the policy\'s yield window) · the first counts only runs of the installed version').option('--from <sha>', 'count the first table from this version\'s install on (default: the newest install)').option('--runs', 'every run instead of the table').option('--json')
    .action(async (opts: { hours?: string; from?: string; runs?: boolean; json?: boolean }) => {
      const { liveBodyRuns, liveInstall, renderBodyTable } = await import('../kit/fleet-conductor/body-record-live.js');
      const { bodyTable, runsOfInstall } = await import('../kit/fleet-conductor/body-record.js');
      const hours = opts.hours === undefined ? undefined : Number(opts.hours);
      if (hours !== undefined && !(hours > 0)) { console.error('fleet bodies: --hours needs a number above 0'); process.exitCode = 2; return; }
      const install = liveInstall(opts.from);
      if (opts.from && !install) { console.error(`fleet bodies: no install of ${opts.from} on file here`); process.exitCode = 2; return; }
      const all = liveBodyRuns(hours, install?.at); const since = all.since;
      const runs = all.runs.filter(r => r.endedAt >= since); const latest = install && runsOfInstall(all.runs, install);
      if (opts.json || opts.runs) {
        const rows = opts.runs ? (r: typeof runs) => r : bodyTable;
        await writeStdoutJson(JSON.stringify({ install, latest: latest && rows(latest), since, window: rows(runs) }, null, 2) + '\n'); return;
      }
      console.log(install ? renderBodyTable(bodyTable(latest!), `Since version ${install.shas[0]!.slice(0, 12)} was installed (${install.at})`, bodyTable(runs)) : 'Installed version: no install on file');
      console.log(`\n${renderBodyTable(bodyTable(runs), `For comparison, every version since ${since}`)}`);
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

  fleetCmd.command('runs').description('Every run on one page: goal, body, server, brain, step, last progress — with the servers, limits, checks and waiting goals beside it')
    .option('--json', 'Print JSON')
    .action(async (opts: { json?: boolean }) => {
      const { readGridRunTable: readRunTable } = await import('../kit/run-table/grids.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const t = readRunTable(elanousStateRoot(), new Date());
      if (opts.json) { await writeStdoutJson(JSON.stringify(t, null, 2) + '\n'); return; }
      ui.header(`Runs (${t.runs.length} running · ${t.waits.length} waiting · ${t.seats ?? '?'} free seats · read in ${t.tookMs} ms)`);
      for (const r of t.runs) ui.info(`${r.goal} · ${r.body} on ${r.host ?? '?'} · ${r.brain ?? 'brain unknown'} · ${r.step}${r.pr ? ` · #${r.pr}` : ''} · last progress ${r.progressAt ?? 'not measured'}${r.quiet ? ' · quiet' : ''}${r.alsoOnPr.length ? ` · same PR: ${r.alsoOnPr.join(', ')}` : ''}`);
      for (const s of t.emptySeats) ui.info(`${s.host} · ${s.seats} free seats · ${s.why}`);
      ui.header('Grids (HQ books)');
      for (const why of t.grids.unread) ui.info(why);
      for (const grid of t.grids.grids) {
        ui.info(`${grid.batch} · captain ${grid.captain} · ${grid.minutes === null ? 'minutes not measured' : `${grid.minutes} recorded minutes`} · ${grid.money === null ? 'money not measured' : `$${grid.money} recorded`}`);
        for (const piece of grid.pieces) ui.info(`${piece.state} · ${piece.work} · ${piece.id}${piece.why ? ` · ${piece.why}` : ''}`);
        for (const why of grid.unread) ui.info(why);
      }
      if (t.walks) {
        const share = Object.entries(t.walks.ended).map(([body, n]) => `${body} ${n.walked}/${n.all}`).join(' · ');
        ui.header(`Bodies that ended and walked their graph (${share || 'none'})`);
        for (const w of t.walks.rows) ui.info(`${w.at.slice(0, 16)} · ${w.goal} · ${w.body} on ${w.host} · ${w.end} at ${w.last} · sent back: ${w.back.map(b => `${b.step}/${b.code}${b.fixed ? '' : ' (stayed)'}`).join(', ') || 'never'} · ${w.repairs} repairs · ${w.pr ? `#${w.pr}${w.landed ? ' landed' : w.landed === null ? ' landing not read' : ''}` : 'no PR'} · ${w.minutes === null ? 'time not measured' : `${Math.round(w.minutes * 60)} s`}`);
        for (const r of t.walks.rates) ui.info(`${r.reason}: went on ${r.fixed} of ${r.times}${r.said.length ? ` · ${r.said.join(' | ')}` : ''}`);
      }
      for (const [name, part] of Object.entries(t.parts)) if (part.late) ui.info(ui.dim(`${name}: ${part.at ? `measured ${part.at}` : 'not measured'}${part.why ? ` · ${part.why}` : ''}`));
    });

  fleetCmd.command('park <server>').description('Empty a server now: its bodies save and stop, and their goals go on elsewhere from there. It gets no new work until --open')
    .option('--reason <text>', 'Why (needed to park)')
    .option('--minutes <n>', 'How long a body may take to save and stop', '5')
    .option('--open', 'Give the server work again')
    .action(async (server: string, opts: { reason?: string; minutes: string; open?: boolean }) => {
      const { elanousStateRoot } = await import('../autopilot/state-paths.js'), root = elanousStateRoot();
      if (opts.open) {
        const { endPark, spotDrain } = await import('../worker/spot-park.js'); endPark(root, server);
        const left = spotDrain(root, server);
        await writeStdoutJson(JSON.stringify({ outcome: left ? 'closed' : 'open', host: server, ...(left ? { why: left.signal } : {}) }) + '\n');
        if (left) process.exitCode = 1;
        return;
      }
      const minutes = Number(opts.minutes);
      if (!opts.reason?.trim() || !(minutes >= 1 && minutes <= 30)) { ui.error('Give --reason, and --minutes from 1 to 30'); process.exitCode = 2; return; }
      const { liveDeps } = await import('../kit/fleet-conductor/graph-nodes.js'), { parkServer } = await import('../kit/fleet-conductor/park-server.js');
      const fresh = () => liveDeps({ runId: `park-${process.pid}`, input: { vars: { stateRoot: root } } } as unknown as Parameters<typeof liveDeps>[0]);
      // an earlier park that was cut: its word comes off its server before this one starts
      { const d = fresh(), { takeBackDeadParks } = await import('../kit/fleet-conductor/park-word.js'); await takeBackDeadParks(d.dir, { tellServer: d.ports.tellServer ? host => d.ports.tellServer!(host, null) : undefined }).catch(() => []); }
      const r = await parkServer(fresh, root, fresh().policy.move, server, opts.reason, minutes);
      await writeStdoutJson(JSON.stringify(r) + '\n');
      if (r.outcome !== 'parked') process.exitCode = 1;
    });

  fleetCmd.command('goals').description('Read fleet goals and recovery goals whose source failure is closed')
    .option('--orphans', 'Only unfinished recovery goals linked to closed failures')
    .option('--run <number>', 'One asked goal: its state, server, folder, last progress and commit')
    .option('--json', 'Print JSON')
    .action(async (opts: { orphans?: boolean; run?: string }) => {
      const { fleetGoals, orphanRecoveryGoals } = await import('../kit/failure-inbox/recovery-goals.js');
      const { failures } = await import('../kit/failure-inbox/index.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const root = elanousStateRoot();
      if (opts.run) {
        const { askedState } = await import('../kit/fleet-conductor/ask-terms.js');
        const one = askedState(join(root, 'loop-agents', 'fleet-conductor'), opts.run, (await import('../kit/fleet-conductor/graph-nodes.js')).loadFleetConductorPolicy().placement.remoteWork);
        await writeStdoutJson(JSON.stringify(one ?? { runId: opts.run, status: 'unknown' }, null, 2) + '\n');
        if (!one) process.exitCode = 1;
        return;
      }
      const rows = opts.orphans ? orphanRecoveryGoals(root, failures(root)) : fleetGoals(root);
      await writeStdoutJson(JSON.stringify(rows, null, 2) + '\n');
    });
}

/** The one assignment door of this host's cells. The stale-lease scan runs first, so a batch that died holding a cell does not block it. */
async function liveCellDoor(): Promise<{ door: import('../worker/fleet-batch.js').BatchCellDoor | undefined; held(cell: string): string | null }> {
  const { fleetDoor, liveAssignParts, offerable, releaseStale } = await import('../worker/assign.js');
  const { policy, store, silenceMin } = liveAssignParts();
  if (!policy) return { door: undefined, held: () => null };
  let census = null;
  try { census = await (await import('../worker/census.js')).liveWorkerCensus(); } catch { /* census absence cannot establish that a worker is gone */ }
  releaseStale(store, census, Date.now(), policy);
  return { door: fleetDoor({ policy, store, silenceMin, now: () => Date.now() }), held: cell => {
    const got = offerable({ id: cell, version: 'fleet' }, { rows: store.read(), nowMs: Date.now(), silenceMin, policy });
    return got.ok ? null : got.detail;
  } };
}

/** A goals file: a JSON array of {goal, files?, id?, cell?|cellId?, parent?, pr?, indivisible?, deliverable?, completion?} (or strings), else one goal
 *  per non-empty line (# = comment). */
export function parseGoalsText(text: string): { step?: boolean; member?: import('../worker/union-member.js').UnionMember; isolationLevel?: import('../worker/capsule-isolation.js').IsolationLevel; isolationTags?: string[]; expectedMinutes?: number; expectedRamMb?: number; security4?: string; goal: string; files?: string[]; id?: string; cellId?: string; parent?: string; pr?: number; preferHost?: string; recovery?: import('../worker/repair-recovery.js').RepairRecovery; timeoutMin?: number; avoidHosts?: string[]; pastFailures?: number; indivisible?: boolean; probe?: boolean; redTest?: string; deliverable?: string; completion?: string; verb?: string; base?: string; start?: string; build?: string; branch?: string; duplicateOverrideReason?: string; seat?: string; correlation?: string; askRunId?: string; brain?: string; brains?: string[]; difficulty?: string; priority?: string; contract?: unknown }[] {
  const t = text.trim();
  if (t.startsWith('[')) {
    const arr = JSON.parse(t) as unknown[];
    return arr.flatMap((x) => {
      if (typeof x === 'string') return x.trim() ? [{ goal: x.trim() }] : [];
      if (!x || typeof x !== 'object' || typeof (x as { goal?: unknown }).goal !== 'string') return [];
      const o = x as { step?: unknown; member?: unknown; redTest?: unknown; isolationLevel?: unknown; isolationTags?: unknown; expectedMinutes?: unknown; expectedRamMb?: unknown; security4?: unknown; goal: string; brains?: unknown; files?: unknown; id?: unknown; cell?: unknown; cellId?: unknown; parent?: unknown; pr?: unknown; preferHost?: string; recovery?: unknown; timeoutMin?: unknown; avoidHosts?: unknown; pastFailures?: unknown; indivisible?: unknown; probe?: unknown; deliverable?: unknown; completion?: unknown; verb?: unknown; base?: unknown; start?: unknown; build?: unknown; branch?: unknown; duplicateOverrideReason?: unknown; seat?: unknown; correlation?: unknown; askRunId?: unknown; brain?: unknown; difficulty?: unknown; priority?: unknown; contract?: unknown };
      // a named deliverable/completion that is not a non-empty word is refused before any claim or spawn — never silently a code goal
      const word = (v: unknown, field: string): string | undefined => {
        if (v === undefined) return undefined;
        if (typeof v === 'string' && v.trim()) return v.trim();
        throw new Error(`goals file: ${field} must be a non-empty string (goal: ${o.goal.slice(0, 60)})`);
      };
      const deliverable = word(o.deliverable, 'deliverable'); const completion = word(o.completion, 'completion'); const verb = word(o.verb, 'verb'); const brain = word(o.brain, 'brain');
      for (const [name, value] of [['base', o.base], ['start', o.start], ['build', o.build], ['branch', o.branch], ['duplicateOverrideReason', o.duplicateOverrideReason], ['seat', o.seat], ['correlation', o.correlation], ['askRunId', o.askRunId]] as const) {
        if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new Error(`goals file: ${name} must be a non-empty string`);
      }
      const cell = typeof o.cell === 'string' && o.cell.trim() ? o.cell.trim() : typeof o.cellId === 'string' && o.cellId.trim() ? o.cellId.trim() : undefined;
      if (o.isolationTags !== undefined && (!Array.isArray(o.isolationTags) || !o.isolationTags.every(t => typeof t === 'string'))) throw new Error('goals file: isolationTags must be strings');
      if (o.expectedMinutes !== undefined && (typeof o.expectedMinutes !== 'number' || !Number.isFinite(o.expectedMinutes) || o.expectedMinutes < 0)) throw new Error('goals file: expectedMinutes must be finite and nonnegative');
      if (o.expectedRamMb !== undefined && (typeof o.expectedRamMb !== 'number' || !Number.isFinite(o.expectedRamMb) || o.expectedRamMb < 0)) throw new Error('goals file: expectedRamMb must be finite and nonnegative');
      if (o.isolationLevel !== undefined && !['L0', 'L1', 'L2a', 'L2b', 'L3'].includes(String(o.isolationLevel))) throw new Error('Invalid isolation level');
      return [{ isolationLevel: o.isolationLevel as import('../worker/capsule-isolation.js').IsolationLevel | undefined, isolationTags: o.isolationTags as string[] | undefined, expectedMinutes: o.expectedMinutes as number | undefined, ...(o.expectedRamMb !== undefined ? { expectedRamMb: o.expectedRamMb as number } : {}), security4: word(o.security4, 'security4'), goal: o.goal, ...(o.member === undefined ? {} : { member: unionMember(o.member) }), ...(o.contract === undefined ? {} : { contract: o.contract }), ...(Array.isArray(o.files) ? { files: o.files.filter((f): f is string => typeof f === 'string') } : {}), ...(typeof o.id === 'string' ? { id: o.id } : {}),
        ...(typeof o.difficulty === 'string' ? { difficulty: o.difficulty } : {}),
        ...(typeof o.priority === 'string' ? { priority: o.priority } : {}),
        ...(cell ? { cellId: cell } : {}), ...(typeof o.parent === 'string' && o.parent.trim() ? { parent: o.parent.trim() } : {}), ...(o.step === true ? { step: true } : {}),
        ...(typeof o.pr === 'number' && Number.isSafeInteger(o.pr) && o.pr > 0 ? { pr: o.pr } : {}),
        ...(o.recovery !== undefined ? { recovery: parseRepairRecovery(o.recovery) } : {}),
        ...(typeof o.preferHost === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(o.preferHost) ? { preferHost: o.preferHost } : {}),
        ...(typeof o.timeoutMin === 'number' && Number.isInteger(o.timeoutMin) && o.timeoutMin > 0 ? { timeoutMin: o.timeoutMin } : {}),
        ...(Array.isArray(o.avoidHosts) ? ((hs) => (hs.length ? { avoidHosts: hs } : {}))(o.avoidHosts.filter((h): h is string => typeof h === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(h))) : {}),
        ...(typeof o.pastFailures === 'number' && Number.isSafeInteger(o.pastFailures) && o.pastFailures > 0 ? { pastFailures: o.pastFailures } : {}),
        ...(o.indivisible === true ? { indivisible: true } : {}), ...(o.probe === true ? { probe: true } : {}), ...(redProof(o.redTest) ? { redTest: redProof(o.redTest)! } : {}),
        ...(deliverable ? { deliverable } : {}), ...(completion ? { completion } : {}), ...(verb ? { verb } : {}), ...(brain ? { brain } : {}),
        ...(Array.isArray(o.brains) ? { brains: o.brains.filter((b): b is string => typeof b === 'string' && !!b.trim()) } : {}),
        ...(typeof o.base === 'string' ? { base: o.base } : {}), ...(typeof o.start === 'string' ? { start: o.start } : {}), ...(typeof o.build === 'string' ? { build: o.build } : {}), ...(typeof o.branch === 'string' ? { branch: o.branch } : {}), ...(typeof o.duplicateOverrideReason === 'string' ? { duplicateOverrideReason: o.duplicateOverrideReason.trim() } : {}), ...(typeof o.seat === 'string' ? { seat: o.seat } : {}),
        ...(typeof o.correlation === 'string' ? { correlation: o.correlation } : {}), ...(typeof o.askRunId === 'string' ? { askRunId: o.askRunId } : {}) }];
    });
  }
  return t.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((goal) => ({ goal }));
}
