// SPOT-SHIP-VIA-HQ (0.4.5 P0 · 12-04 live: spot capsule batch fc-202612041328-1spot passed implement · gate · judge on its OpenRouter
// brain, then its open-pr node died «gh: command not found» — the spot image has no gh and no GitHub login, and GitHub credentials
// are never leased or copied between hosts).
//
// S: a capsule on a preemptible (spot) host runs the same graph runtime as a permanent host — it pushes and opens its own PR.
// C: a spot host has no GitHub access by design, so every spot capsule ended blocked at open-pr with its verified work stranded.
// Q: how does a spot capsule hand its work over without ever touching GitHub?
// A: the fleet conductor launches it with `ship_to_hq.env` (resource fact `preemptible` — never a host name). The capsule then runs
//    the no-PR graph runtime, and at its end the parent commits what is left and points a LOCAL branch `<branch_prefix><id>` at the
//    work — no push, no gh. A done end names it with one line (`CAPSULE_SHIP <goal> branch=<b> head=<sha>`); the HQ conductor fetches
//    that branch over ssh, pushes it and opens the draft PR with HQ's own gh (graphs/policies/fleet-conductor.yaml `ship`).
// 세 얼굴: 관측 = the CAPSULE_SHIP line on the envelope ⊕ the local branch · 판단 근거 = commits after the base ⊕ `git status` ⊕ the end
//          state · 수복과 인계 = a non-done end keeps its branch named as CAPSULE_KEPT (never shipped by HQ) · a git failure is named
//          on the end and the worktree stays for autopsy.
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export interface ShipToHqPolicy {
  /** the env name ⊕ value the conductor launches a preemptible capsule with */
  readonly env: string;
  readonly value: string;
  /** the runtime a ship-mode capsule swaps (`from`) for its no-PR twin (`runtime`) */
  readonly from: string;
  readonly runtime: string;
  readonly branchPrefix: string;
}

export function parseShipToHqPolicy(raw: unknown): { policy: ShipToHqPolicy | null; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const str = (k: string): string => {
    const v = b[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`drivers.child-harness.ship_to_hq.${k}: a non-empty string is required`);
    return '';
  };
  const policy = { env: str('env'), value: str('value'), from: str('from'), runtime: str('runtime'), branchPrefix: str('branch_prefix') };
  if (policy.branchPrefix && !/^[A-Za-z0-9._/-]+$/.test(policy.branchPrefix)) errors.push('drivers.child-harness.ship_to_hq.branch_prefix: letters · digits · . _ / - only');
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadShipToHqPolicy(path: string): ShipToHqPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, { ship_to_hq?: unknown } | undefined> } | null;
  const parsed = parseShipToHqPolicy(doc?.drivers?.['child-harness']?.ship_to_hq);
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** Pure: is this capsule launched in ship mode (the conductor's env on a preemptible host)? */
export const isShipMode = (policy: ShipToHqPolicy | null, env: Readonly<Record<string, string | undefined>>): boolean =>
  !!policy && env[policy.env] === policy.value;

export interface ShipLocalResult {
  readonly noChange?: { readonly goal: string; readonly base: string };
  readonly branch: string | null;
  readonly head: string | null;
  /** One line for the end (CAPSULE_SHIP on a done end · CAPSULE_KEPT otherwise · or why nothing was kept). */
  readonly line: string;
}

/** Commit what is left (in the checkout that holds the work) and point the local branch `<prefix><id>` at it — never a push. */
export function shipLocal(input: {
  readonly id: string;
  readonly goalId: string;
  readonly goal: string;
  readonly baseSha: string;
  readonly end: ChildHarnessContinueResult;
  readonly policy: ShipToHqPolicy;
  readonly repair?: { pr: number; mark: { trailer: string; value: string } };
  readonly beforeShip?: (head: string) => void;
  /** Overlay handoff: an already-written commit in the shared object store. */
  readonly commit?: string;
  readonly git: (args: readonly string[]) => string;
}): ShipLocalResult {
  const { git } = input;
  const firstLine = input.goal.trim().split('\n')[0]!.slice(0, 80);
  try {
    if (!input.commit && git(['status', '--porcelain']).trim()) {
      git(['add', '-A']);
      git(['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'commit', '-q', '--no-verify',
        '-m', `capsule ${input.id}: ${firstLine}`, '-m', `The capsule ended ${input.end.state} on a preemptible host; the parent committed its work for HQ to ship (SPOT-SHIP-VIA-HQ).`,
        '-m', 'Co-authored-by: fleet-batch <fleet-batch@elanous.local>']);
    }
    const ahead = git(['rev-list', '--count', `${input.baseSha}..${input.commit ?? 'HEAD'}`]).trim();
    if (ahead === '0') return { branch: null, head: null, line: 'nothing to ship', noChange: { goal: input.goalId, base: input.baseSha } };
    if (!/^[1-9]\d*$/.test(ahead)) throw new Error('Invalid commit count from git');
    if (input.commit) git(['merge-base', '--is-ancestor', input.baseSha, input.commit]);
    if (input.commit && input.repair) throw Error('Overlay repair requires the repair adapter');
    if (input.repair && input.end.state === 'done') {
      const { pr, mark } = input.repair;
      git(['merge-base', '--is-ancestor', input.baseSha, 'HEAD']);
      git(['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'commit', '-q', '--allow-empty',
        '-m', `repair #${pr}: auto-repair push mark\n\n${mark.trailer}: ${mark.value}\nRepair-Of: ${input.baseSha}`]);
    }
    const branch = `${input.policy.branchPrefix}${input.id}`;
    const head = input.commit ?? git(['rev-parse', 'HEAD']).trim();
    if (input.end.state === 'done') input.beforeShip?.(head);
    git(['update-ref', `refs/heads/${branch}`, head]);
    const done = input.end.state === 'done';
    return { branch, head, line: `${done ? 'CAPSULE_SHIP' : 'CAPSULE_KEPT'} ${input.goalId} branch=${branch} head=${input.repair ? `${head} original=${input.baseSha}` : head}` };
  } catch (error) {
    return { branch: null, head: null, line: `ship-to-hq failed: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200)}` };
  }
}

/** A done end carries its CAPSULE_SHIP line in the reply (HQ reads it on the envelope) · any other end keeps its state and names the
 *  kept branch in its reason · nothing / a failure only adds its line. */
export function endAfterShip(end: ChildHarnessContinueResult, s: ShipLocalResult): ChildHarnessContinueResult {
  if (s.noChange) return { ...end, reply: `${end.reply}\nCAPSULE_NO_CHANGE ${s.noChange.goal} base=${s.noChange.base}` };
  if (s.line === 'nothing to ship') return end;
  if (!s.branch) return { ...end, reason: `${end.reason} · ${s.line}` };
  if (end.state === 'done') return { ...end, reply: `${end.reply}\n${s.line}` };
  return { ...end, reason: `${end.reason} · ${s.line}` };
}
