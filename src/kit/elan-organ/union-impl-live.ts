import { execFileSync } from 'node:child_process';
import { runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOrganSpec } from './spec.js';
import { decomposePrompt, parseDecomposition, projectContext } from './captain-decompose.js';
import { organCaptainVoice } from '../../loop-agent/v5/elan-organ-run.js';
import { parseCheck } from '../../copilot/goal.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from './brain.js';
import { loopVoicePolicy } from '../../loop-agent/role-llm.js';
import { captainFleetOpen, memberAutopsy } from './live-wiring.js';
import { liveCaptainCodeStart } from './captain-code.js';
import { liveAssignParts, goalCell } from '../../worker/assign.js';
import { releaseLease } from '../../nexus/cell-writer-lease.js';
import { thisHost } from '../brain-door/live.js';
import { appendReceiptRow } from '../receipt/index.js';
import { debug } from '../../debug/log.js';
import { liveRelayReviewPorts, relayElanBrain, relayReviewRoute, type RelayReviewPorts } from './union-relay.js';
import { acceptUnion } from './union-accept.js';
import { liveCaptainRoom } from './captain-readiness.js';
import { placeUnion } from './union-placement.js';
import { systemOwns } from '../../land-graph/train/system-share.js';
import type { UnionAcceptancePorts } from './union-accept.js';

/** Shared by the live entry and simulations: a request to land is necessary, but never bypasses the train's ownership share. */
export function liveUnionAccept(pr: number, head: string, options: Pick<UnionOptions, 'land'>,
  policy: { land_pr: boolean; timeout_ms: number }, share: () => number,
  ports: Omit<UnionAcceptancePorts, 'owns'>) {
  return acceptUnion(pr, head, { ...ports, owns: n => (options.land ?? policy.land_pr) === true && systemOwns(n, share()) }, policy.timeout_ms);
}
import type { LiveOrganDeps, LiveUnit } from './live.js';
import { loadFleetBatchPolicy } from '../../worker/fleet-batch.js';
import { unionImplPolicy, unionMemberBody, validateUnionUnits, assertUnionPaths, type UnionImplPorts } from './union-impl.js';
import { runObservedUnion } from './union-stage.js';

export interface UnionOptions { dryRun?: boolean; units?: readonly LiveUnit[]; hosts?: readonly string[]; avoid?: readonly string[]; paths?: string; body?: string;
  /** Also land the PR. The default is policy impl.land_pr, and the train's share of landings must cover the PR. */ land?: boolean }
export interface UnionLiveBodies {
  start?: (cwd: string, git: (args: readonly string[]) => string) => Promise<LiveOrganDeps['start']>;
  door?: UnionImplPorts['door'];
  brain?: UnionImplPorts['brain'];
  autopsy?: UnionImplPorts['autopsy'];
}
export function unionHostFilter(options: UnionOptions) {
  const policy = unionImplPolicy();
  return { hosts: options.hosts, avoid: options.avoid, excludeTags: policy.exclude_tags,
    minSpotHosts: policy.prefer_spots ? policy.min_hosts : undefined };
}
export function liveUnionPlan(options: UnionOptions = {}) {
  const policy = unionImplPolicy();
  const room = liveCaptainRoom(thisHost(), loadFleetBatchPolicy(), unionHostFilter(options));
  return { policy, hosts: Object.keys(room.slots), slots: room.slots, skipped: room.skipped };
}

/** The brain door picks the reviewer: a route for reviews that answers on a host with room, from another provider than the makers. */
export function unionReviewRoute(hosts: readonly string[], makers: ReadonlySet<string>, door?: Pick<import('../brain-door/live.js').BrainDoor, 'ask' | 'policy' | 'candidatesFor'>, relay?: RelayReviewPorts, asked?: string): { id: string; host: string } | { refused: string } {
  const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
  const d = door ?? live.liveBrainDoor(); const policy = d.policy().policy;
  const payer = (provider: string) => policy ? live.usageOf(policy, provider) : provider;
  const made = new Set([...makers].map(payer)); const why: string[] = [];
  const admit = (c: { readonly id: string; readonly provider: string }) => asked && c.id !== asked ? `the slice asks for ${asked}` : made.has(payer(c.provider)) ? 'this provider wrote the change' : null;
  const ports = relay ?? (door ? undefined : liveRelayReviewPorts(d as import('../brain-door/live.js').BrainDoor));
  for (const host of hosts) {
    // The ledger can call a brain usable on a host that has no login for it. The host's own answer decides.
    const pick = d.ask({ role: 'review', host, quiet: true, needs: { work: 'judge' }, admit: c => admit(c) ?? ports?.ready(host, c) ?? null });
    if (pick.ok) return { id: pick.id, host };
    why.push(`${host}: ${pick.refused}`);
  }
  const relayed = ports && relayReviewRoute(hosts, d, admit, ports);
  if (relayed && 'id' in relayed) return relayed;
  if (relayed?.refused) why.push(relayed.refused);
  return { refused: `No brain can review this union: ${why.join(' · ') || 'no host has room'}` };
}

export async function liveUnionImplementation(root: string, cell: string, goal?: string, repo = process.cwd(),
  options: UnionOptions = {}, plan: (options?: UnionOptions) => { policy: ReturnType<typeof unionImplPolicy>; hosts: string[]; slots?: Readonly<Record<string, number>>; skipped?: readonly string[] } = liveUnionPlan,
  simulation?: { share: () => number; ports: Omit<UnionAcceptancePorts, 'owns'>; runnerPorts: Omit<UnionImplPorts, 'accept'>; branch: string },
  outside?: UnionLiveBodies) {
  let now = plan(options); const { policy } = now;
  let units = options.units ?? await decomposeUnion(cell, goal, repo, options.paths);
  validateUnionUnits(units);
  for (const unit of units) assertUnionPaths(unit.files, options.paths);
  const bodyOf = (role: string, nth: number, attempt = 0) => unionMemberBody(role, nth, attempt, options.body);
  const bodies = units.map((unit, i) => ({ unit: unit.id, body: bodyOf(unit.role!, units.slice(0, i).filter(u => u.role === unit.role).length) }));
  /** Each member's server, worked out before anything starts. A plan without room counts knows only the names, so each host takes any number. */
  const place = () => placeUnion(units, policy.waves, now.slots ?? Object.fromEntries(now.hosts.map(h => [h, units.length])), thisHost(), now.skipped);
  if (options.dryRun) { const { places, moved } = place(); return { ok: true, dryRun: true, captain: thisHost(), members: units.length, hosts: now.hosts,
    bodies, placement: places, ...(moved ? { moved } : {}), slices: units }; }
  if (policy.live_enabled !== true) throw Error('Union live execution is disabled by policy');
  // no host has room yet: poll the plan until one frees up or the policy's room wait runs out
  for (const until = Date.now() + policy.room_wait_ms; !now.hosts.length && Date.now() < until;) { await Bun.sleep(policy.room_poll_ms); now = plan(options); }
  if (!now.hosts.length) {
    const receipt = { kind: 'union-impl', cell, ok: false, status: 'QUEUED', next: 'queue', hosts: now.hosts, at: new Date().toISOString() };
    appendReceiptRow(join(root, 'union-receipts.jsonl'), receipt);
    debug.log('union', 'queued', receipt);
    return receipt;
  }
  const { units: open, places, moved } = place();
  units = [...open];
  debug.log('union', 'placement', { cell, places, moved });
  // Both the live runner and the simulated runner receive the exact same acceptance wiring.
  const bindAccept = (share: () => number, ports: Omit<UnionAcceptancePorts, 'owns'>): UnionImplPorts['accept'] =>
    (pr, head) => liveUnionAccept(pr, head, options, policy, share, ports);
  if (simulation) return runObservedUnion(root, cell, goal ?? cell, {
    ...simulation.runnerPorts, accept: bindAccept(simulation.share, simulation.ports),
  }, simulation.branch);
  const scratch = mkdtempSync(join(tmpdir(), 'union-impl-'));
  const cwd = join(scratch, 'worktree');
  const command = (tool: string, args: readonly string[], at = cwd) => execFileSync(tool, [...args], { cwd: at, encoding: 'utf8', env: process.env }).trim();
  const git = (args: readonly string[]) => command('git', args);
  try {
    command('git', ['worktree', 'add', '--detach', cwd, 'origin/main'], repo);
    const host = thisHost();
    const parts = outside?.door ? null : liveAssignParts();
    if (!outside?.door && !parts?.policy) throw Error('Missing fleet assignment policy');
    const start = outside?.start
      ? await outside.start(cwd, git)
      : await liveCaptainCodeStart(async () => ({ refused: 'Union units require remote CODE bodies', permanent: true }), cwd, host, false, unionHostFilter(options));
    return await runObservedUnion(root, cell, goal ?? cell, {
      git, start, autopsy: outside?.autopsy ?? (reason => memberAutopsy(root, reason)), hosts: () => plan(options).hosts,
      door: outside?.door ?? { open: captainFleetOpen({ policy: parts!.policy!, store: parts!.store, silenceMin: parts!.silenceMin, now: Date.now }, cell, s => s, host),
        release(_organ, lease) { const c = goalCell(lease); releaseLease(parts!.store, { version: c.version, cell: c.id, seat: cell, nowMs: Date.now() }); } },
      body: bodyOf,
      payer(provider) {
        const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
        const policy = live.liveBrainDoor().policy().policy;
        return policy ? live.usageOf(policy, provider) : provider;
      },
      brain: outside?.brain ?? ((role, _index, level = 0, makers = new Set<string>(), avoidHosts = [], asked) => {
        const reviewer = role === 'review' ? unionReviewRoute(plan(options).hosts.filter(h => !avoidHosts.includes(h)), makers, undefined, undefined, asked) : null;
        if (reviewer && 'refused' in reviewer) throw Error(reviewer.refused);
        const member = reviewer?.id ?? (level ? undefined : asked) ?? policy.bodies[Math.min(level, policy.bodies.length - 1)];
        const voices = loopVoicePolicy(), routes = liveRouteLookup(), families = loadBrainFamilies();
        const brain = relayElanBrain(member, policy.template, voices, routes, families) ?? elanBrain({ agent: policy.template, member }, voices, routes, families);
        if ('refused' in brain) throw Error(brain.refused);
        return reviewer ? { ...brain, host: reviewer.host } : brain;
      }),
      decompose: async () => units,
      async accept(pr, head) {
        const { cheapChecks } = await import('../gate-desk/cheap-check.js');
        const { liveDeskStore, loadJobKinds } = await import('../gate-desk/live.js');
        const { spawnElanousSync } = await import('../../instance/spawn-elanous.js');
        const { opsNumber } = await import('../ops-values/reader.js');
        const { SHARE_KEY } = await import('../../land-graph/train/system-share.js');
        const { livePaths, systemTakes } = await import('../../land-graph/train/live.js');
        // A PR that the system would not land now (its kind, the count, a red main) has no share here either.
        return bindAccept(() => systemTakes(livePaths(), pr, head) ? 0 : opsNumber(SHARE_KEY, root), {
          now: Date.now, wait: () => Bun.sleep(Math.min(60000, Math.max(100, policy.acceptance_poll_ms))),
          async view() {
            const result = await runGhCliWithResultAsync(['pr', 'view', String(pr), '--json', 'number,headRefOid,url,state,mergeCommit'], { cwd });
            if (!result.ok) throw Error(result.stderr.toString());
            return JSON.parse(result.stdout.toString());
          },
          async cheap() {
            git(['fetch', 'origin', 'main']);
            return cheapChecks(liveDeskStore(root), loadJobKinds(), git(['rev-parse', 'origin/main']), [{ pr, head }], Date.now());
          },
          async land() {
            const result = spawnElanousSync(['--config-dir', root, 'land', 'train', 'run', String(pr), '--json'],
              { cwd, bin: join(repo, 'bin/elanous.mjs'), stateDir: root, encoding: 'utf8', timeout: policy.timeout_ms });
            if (result.status !== 0) throw Error(String(result.stderr));
            return JSON.parse(String(result.stdout).trim().split('\n').at(-1)!);
          },
        })(pr, head);
      },
      async pr(branch, id, ask, note) {
        const body = join(scratch, 'pr.md');
        writeFileSync(body, `S: Union implementation requested.\nC: Work requires independent remote members.\nQ: Can the combined change pass verification and review?\nA: See union receipt for member commits and placement.${note ? `\n\n${note}` : ''}\n\n칸: ${id}\n세 얼굴: 관측 = union receipt; 판단 근거 = member CODE receipts; 수복과 인계 = autopsy.\n사용자에게 무엇: One reviewed implementation PR; captain never merges.`);
        const opened = await runGhCliWithResultAsync(['pr', 'create', '--base', 'main', '--head', branch, '--label', 'elanous:keep',
          '--title', `[OP] ${(goal ?? ask).split('\n')[0]!.slice(0, 100)} (${id})`, '--body-file', body], { cwd, singleAttempt: true });
        if (!opened.ok) throw Error(opened.stderr.toString());
        const url = opened.stdout.toString();
        return Number(url.match(/\/pull\/(\d+)/)?.[1]);
      },
    }, undefined, options.paths);
  } finally {
    try { command('git', ['worktree', 'remove', '--force', cwd], repo); } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}

async function decomposeUnion(cell: string, goal: string | undefined, repo: string, paths?: string) {
  const policy = unionImplPolicy();
  let ask = goal ?? cell;
  if (!goal) {
    const { boardVersion } = await import('../../release-loop/board-version.js');
    const { listChecklist } = await import('../../release-loop/checklist.js');
    const { readRemoteChecklist } = await import('../../cli/release-checklist-remote.js');
    const board = await readRemoteChecklist(boardVersion()) ?? listChecklist(boardVersion());
    const item = board.items.find(i => i.id === cell);
    if (!item) throw Error(`Cell ${cell} is absent from the current board; provide --goal`);
    goal = [item.title, item.body, item.doneCriterion, JSON.stringify(item.contract ?? {})].filter(Boolean).join('\n\n');
    ask = goal;
  }
  const voice = await organCaptainVoice(policy.profile, cell);
  const parsed = parseOrganSpec(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/_organs/dev-mission/organ.yaml'), 'utf8')).spec!;
  const spec = { ...parsed, members: Object.keys(policy.roles).map(role => ({ role, kind: 'task' as const, template: policy.template, duty: `${role} the union change`, max: policy.min_members })) };
  const context = projectContext(repo, voice.policy, ask);
  const prompt = decomposePrompt(`${ask}\n${paths ? `Every unit must declare explicit files within ${paths}; no other paths are allowed.` : ''} Plan at least ${policy.min_members} units including every role. Split make work into independent units. Research precedes make; verification and independent review follow the combined change.`, spec, context, voice.policy);
  const answer = await voice.complete(prompt.system, prompt.user);
  const d = parseDecomposition(answer.text, spec, context, voice.policy, () => 'code', parseCheck);
  if (d.refused.length || d.refusedCites.length) throw Error(`Captain refused: ${[...d.refused, ...d.refusedCites].join('; ')}`);
  return d.units;
}
