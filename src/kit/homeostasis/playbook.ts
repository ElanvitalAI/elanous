// kit/homeostasis/playbook — the emergency kit: a duty's EXECUTABLE playbook (graphs/loop-agents/<owner>/homeostasis/<duty>.yaml)
// run deterministically, no LLM (대표 08:27 ③ «두뇌 없이 도는 결정적 그래프» · 08:35 «레시피는 의무를 따라간다»).
//
// The playbook is graph-runner-shaped data (entry_node · nodes · edges on outcome) over a closed set of code ops. The first node of
// every playbook is `recipe.load`: it reads the OWNER's knowhow item for the duty (linked by duty id) ⊕ the playbook itself and
// writes the takeover brief — so whoever runs it (the owner's own trigger · the deputy · a person by hand) carries the recipe of
// the duty, not of the agent. A `for_each: hosts` playbook runs once per host — exclusion and re-admission are per host (E7).
//
// E3: a `doors.run` argv containing a safety.forbid_argv word (release · cut · push …) is refused — the deputy acts in a release
//     window (there is no freeze check here) but never touches release branches or the cut.
// E8: a missing / malformed playbook → the kit default playbook (graphs/policies/homeostasis-default-playbook.yaml) ⊕ one card;
//     a missing knowhow item → the run continues ⊕ one card. Neither throws.
//
// 세 얼굴: 관측 = one row per node in <state>/homeostasis/emergency.jsonl ⊕ the `playbook-done` row (the duty observer reads it) /
//          판단 근거 = the playbook inputs (its thresholds) / 수복과 인계 = the ops' own doors (hand workspace gc · world host rows ·
//          the owner's tick) · the brief at <state>/homeostasis/briefs/<owner>.<duty>.md for the deputy's voice.
import { actGb, cleanDecision, roomClass, roomStage, type RoomPolicy } from '../../guardian/host-room.js';
import type { HomeDisk, HostDisks } from '../host-disk.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_CODEX_ACCOUNT, isValidAccountName } from '../../oauth/codex-account.js';

const REPO = resolve(import.meta.dir, '../../..');
export const DEFAULT_PLAYBOOK = 'graphs/policies/homeostasis-default-playbook.yaml';
export const OPS = ['recipe.load', 'disk.measure', 'doors.run', 'disk.after', 'host.exclude', 'host.include', 'hosts.reach', 'creds.scan', 'creds.renew', 'agent.retick', 'agent.deputy', 'agent.restart', 'card', 'prescriptions.consume', 'rx.door', 'proc.reap', 'load.measure', 'hold.review'] as const;
export type Op = typeof OPS[number];

export interface PbNode { readonly id: string; readonly op: Op | 'gate'; readonly doors: readonly (readonly string[])[]; readonly text: string;
  /** prescriptions.consume: hygiene class → the playbook that executes it (repo-relative). */
  readonly map: Readonly<Record<string, string>> }
export interface Playbook {
  readonly id: string; readonly duty: string; readonly owner: string; readonly recipe: string | null; readonly forEach: 'hosts' | 'placement-hosts' | null;
  readonly inputs: Readonly<Record<string, number>>; readonly entry: string; readonly nodes: readonly PbNode[];
  readonly edges: Readonly<Record<string, Readonly<Record<string, string>>>>; readonly maxSteps: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function parsePlaybook(text: string): { pb: Playbook | null; errors: string[] } {
  const errors: string[] = [];
  let j: Obj;
  try { const v = parse(text) as unknown; if (!isObj(v)) return { pb: null, errors: ['playbook: not a mapping'] }; j = v; } catch (e) { return { pb: null, errors: [`playbook: bad yaml — ${e instanceof Error ? e.message : String(e)}`] }; }
  const inputs: Record<string, number> = {};
  if (j.inputs !== undefined) { if (!isObj(j.inputs)) errors.push('inputs: must be a mapping'); else for (const [k, v] of Object.entries(j.inputs)) { if (typeof v === 'number') inputs[k] = v; else errors.push(`inputs.${k} must be a number`); } }
  const nodes: PbNode[] = [];
  if (!Array.isArray(j.nodes) || !j.nodes.length) errors.push('nodes: required');
  else for (const [i, raw] of j.nodes.entries()) {
    const n = isObj(raw) ? raw : {};
    const id = typeof n.node_id === 'string' ? n.node_id : '';
    const op = n.kind === 'gate' ? 'gate' : n.op;
    if (!id) { errors.push(`nodes[${i}].node_id required`); continue; }
    if (op !== 'gate' && !(OPS as readonly unknown[]).includes(op)) { errors.push(`nodes[${i}] ${id}: op ${String(op)} is not a kit op (${OPS.join('|')})`); continue; }
    const doors = Array.isArray(n.doors) ? n.doors.filter((d): d is string[] => Array.isArray(d) && d.every(x => typeof x === 'string')) : [];
    const map: Record<string, string> = isObj(n.map) ? Object.fromEntries(Object.entries(n.map).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v)])) : {};
    nodes.push({ id, op: op as Op | 'gate', doors, text: typeof n.text === 'string' ? n.text : '', map });
  }
  const edges: Record<string, Record<string, string>> = {};
  if (Array.isArray(j.edges)) for (const e of j.edges) { if (isObj(e) && typeof e.from === 'string' && isObj(e.map)) edges[e.from] = Object.fromEntries(Object.entries(e.map).map(([k, v]) => [k, String(v)])); }
  const entry = typeof j.entry_node === 'string' ? j.entry_node : '';
  if (!nodes.some(n => n.id === entry)) errors.push(`entry_node ${entry || '—'} is not a node`);
  for (const [from, map] of Object.entries(edges)) for (const to of Object.values(map)) if (!nodes.some(n => n.id === to)) errors.push(`edge ${from} → ${to}: no such node`);
  const duty = typeof j.duty === 'string' ? j.duty : '';
  if (!duty) errors.push('duty: required (the duty id this playbook serves)');
  const pb: Playbook = {
    id: typeof j.playbook_id === 'string' ? j.playbook_id : duty, duty, owner: typeof j.owner === 'string' ? j.owner : '', recipe: typeof j.recipe === 'string' ? j.recipe : null,
    forEach: j.for_each === 'hosts' || j.for_each === 'placement-hosts' ? j.for_each : null, inputs, entry, nodes, edges, maxSteps: typeof j.max_steps === 'number' ? j.max_steps : 24,
  };
  return { pb: errors.length ? null : pb, errors };
}

export interface HostView { readonly host: string; readonly hq: boolean; readonly paid?: boolean; readonly preemptible?: boolean; readonly tags?: readonly string[]; readonly health: string; readonly note: string | null; readonly holdNote?: string }
export interface KitState { readonly unreachable: Readonly<Record<string, number>>; readonly excluded: readonly string[];
  /** When this kit closed each host it still holds. */
  readonly heldSince?: Readonly<Record<string, string>>;
  /** Hosts whose long hold a person was already told about. One message for each hold. */
  readonly heldTold?: readonly string[] }
export interface KitPorts {
  now(): Date;
  hosts(): HostView[];
  reachable(host: string): boolean;
  diskSpace(host: string): HostDisks | null;
  roomPolicy(): RoomPolicy | null;
  runDoor(host: string, argv: readonly string[]): { ok: boolean; line: string };
  setHealth(host: string, health: 'unhealthy' | 'healthy', note: string, confirmedReachHold?: string | null): boolean;
  creds(): Array<{ id: string; expiresAtMs: number | null }>;
  /** Queue the existing renewal graph; the live caller drains it before exiting. */
  renewCredentials?(warnHours: number): void;
  retick(agent: string): { ok: boolean; line: string };
  /** Ladder step 2 for a prescribed agent: its declared deputy runs the agent's late duties' playbooks under the lease. */
  deputy(agent: string, opts?: { readonly skip?: readonly string[] }): { ok: boolean; line: string };
  /** Ladder step 3: the agent's sanctioned restart door (agent.yaml homeostasis doors.restart). */
  restart(agent: string): { ok: boolean; line: string };
  /** A receipt of the agent's duty state right now (`late:a,b · unmeasured:c · ok:n`) — null = not an agent with a contract. */
  measure(agent: string): string | null;
  card(key: string, line: string): void;
  /** One line for the coordinator's ledger. It never reaches a person. */
  note?(line: string): void;
  row(r: Record<string, unknown>): void;
  readState(): KitState; writeState(s: KitState): void;
  readText(repoRel: string): string | null;
  /** The owner's knowhow (repo seed ⊕ runtime learned) — null = none readable. */
  knowhow(owner: string): string | null;
  brief(owner: string, duty: string, text: string): void;
  /** 대표 08:50: the auditor's open prescriptions (desired-state rows · finding · host · sign · action · deadline · state). */
  prescriptions(): Array<Record<string, unknown>>;
  retiredHosts?(now: Date): ReadonlySet<string>;
  /** One consumption row per prescription — executed / unsupported, with the trail. Never a verdict: the auditor verifies.
   * LOOP-ADDRESS-ROUTING: `owner` = the seat that owns the loop `row.agent` names (demoted bodies → their owner supervisor). */
  consume(row: Record<string, unknown>, result: { executed: boolean; by: string; trail: readonly string[]; at: string; owner?: string; before?: string | null; after?: string | null }): void;
  /** 대표 08:54 §1b leaked process: signal ONE exact pid on a host, only when its command line still contains `match` (never pkill). */
  reap(host: string, pid: number, match: string): { ok: boolean; line: string };
  /** 대표 08:54 §1b load: 1-min load average / cores on a host (null = no reading). */
  loadRatio(host: string): number | null;
  /** top MEM and uptime, or null when the host cannot be read. */
  fileWatcherMemory?(host: string): { gb: number; uptime: string } | null;
  /** Atomically record the excursion and deliver its one GUARDIAN message. */
  fileWatcherAlert?(host: string, reading: { gb: number; uptime: string }, thresholdGb: number): 'alerted' | 'suppressed' | 'recovered';
}
export interface RunOpts { readonly by: string; readonly degraded: boolean; readonly forbidArgv: readonly string[]; readonly owner: string; readonly duty: string; readonly onlyHost?: string;
  /** Fencing token for a retained deputy lease. */
  readonly leaseGen?: number;
  /** The prescription row a consume-driven run executes (rx.door argv · proc.reap pid/match). */
  readonly rx?: Readonly<Record<string, unknown>>;
  /** The consumer whose leased duty dispatched this prescription. */
  readonly dispatching?: { readonly owner: string; readonly duty: string } }

// LOOP-ADDRESS-ROUTING (대표 12-08): a prescription's `agent` names the loop that must feel the change — but the mail address that
// owns that loop is the SUPERVISOR seat (V2_AGENT_SEATS), and a demoted body's old seat belongs to its owner supervisor
// (DEMOTED_AGENT_OWNER_SEATS). Two leaf DATA maps from src/loop-agent/seats.ts, inlined here so playbook stays a leaf module
// (no import of the msg layer): loop:<id> → seat, seat → owning supervisor seat.
const LOOP_AGENT_SEAT: Readonly<Record<string, string>> = {
  dsp: 'DSP', 'memory-steward': 'MEMORY-STEWARD', guardian: 'GUARDIAN', 'land-graph': 'LAND-GRAPH', 'run-doctor': 'RUN-DOCTOR',
  'train-manager': 'TRAIN-MANAGER', 'release-rocket': 'RELEASE-ROCKET', 'silence-watch': 'GUARDIAN', 'watchers-check': 'GUARDIAN',
  macrophage: 'GUARDIAN', 'fed-analyst': 'GUARDIAN', 'run-supervisor': 'RUN-DOCTOR', autopsy: 'RUN-DOCTOR', 'land-steward': 'TRAIN-MANAGER',
  'supervisor-auditor': 'AUD', 'review-loop': 'REVIEW-LOOP', brd: 'BRD', admin: 'ADMIN', 'rail-canary': 'RAIL-CANARY', 'steward-mail': 'COS', 'fed-auditor': 'GUARDIAN',
};
const DEMOTED_OWNER_SEAT: Readonly<Record<string, string>> = {
  'WATCHERS-CHECK': 'GUARDIAN', 'SILENCE-WATCH': 'GUARDIAN', MACROPHAGE: 'GUARDIAN', 'FED-ANALYST': 'GUARDIAN',
  'RUN-SUPERVISOR': 'RUN-DOCTOR', AUTOPSY: 'RUN-DOCTOR', 'LAND-STEWARD': 'TRAIN-MANAGER', 'FED-AUDITOR': 'GUARDIAN',
};

/** LOOP-ADDRESS-ROUTING: the seat that owns the loop the prescription's `agent` names — null when it names no known loop. */
export function loopOwnerSeat(agent: string): string | null {
  const id = agent.trim().toLowerCase();
  if (!id) return null;
  const seat = LOOP_AGENT_SEAT[id];
  if (seat) return seat;
  const demoted = DEMOTED_OWNER_SEAT[agent.trim().toUpperCase()];
  return demoted ?? null;
}

/** LOOP-ADDRESS-ROUTING: loops with NO response window — a readback card addressed to them can never be read, so none is sent
 * (the consumption row alone is the receipt). MEMORY-STEWARD · GUARDIAN · LAND-GRAPH per the cell. */
const WINDOWLESS_LOOP_OWNERS: ReadonlySet<string> = new Set(['MEMORY-STEWARD', 'GUARDIAN', 'LAND-GRAPH']);
export interface RunResult { readonly playbook: string; readonly usedDefault: boolean; readonly hosts: readonly string[]; readonly trail: readonly string[]; readonly cards: number; readonly done: boolean;
  /** Nodes that ended fail / error (`host:node`) — empty = the run succeeded. */
  readonly failed: readonly string[] }

/** The knowhow item block whose head names `recipe` (## <recipe> …) — null when absent. */
export function recipeBlock(knowhow: string | null, recipe: string | null): string | null {
  if (!knowhow || !recipe) return null;
  const lines = knowhow.split('\n'); const i = lines.findIndex(l => l.startsWith(`## ${recipe}`));
  if (i < 0) return null;
  const end = lines.findIndex((l, j) => j > i && l.startsWith('## '));
  return lines.slice(i, end < 0 ? undefined : end).join('\n').trim();
}

/** GUARDIAN-HOMEOSTASIS-RELEASE: the hold class a homeostasis hold note names (`homeostasis:<duty> …`) — load (maintenance window
 *  of move-heavy-work) · disk · reach. Each class has exactly one release owner: load/disk → the consume-prescriptions sweep (and
 *  the disk-pressure duty for disk) · reach → host-facts/host-hold. null = a hold no release duty owns. */
export function holdClass(note: string | undefined): 'load' | 'disk' | 'reach' | null {
  const duty = /^homeostasis:([a-z-]+)[ :]?/u.exec(note ?? '')?.[1] ?? '';
  if (duty === 'load' || duty === 'move-heavy-work') return 'load';
  if (duty === 'disk' || duty === 'disk-pressure' || duty === 'disk-pressure-gc') return 'disk';
  if (duty === 'host-facts' || duty === 'host-unreachable' || duty === 'hold-out-of-placement' || duty === 'host-exclude') return 'reach';
  return null;
}

/** Load a playbook (path from the duty) — E8: missing/malformed → the kit default ⊕ the reason. */
export function loadPlaybook(path: string | null, read: (p: string) => string | null): { pb: Playbook; usedDefault: boolean; problem: string | null } {
  const tryOne = (p: string): { pb: Playbook | null; why: string | null } => {
    const t = read(p); if (t === null) return { pb: null, why: `${p}: missing` };
    const r = parsePlaybook(t); return { pb: r.pb, why: r.pb ? null : `${p}: ${r.errors.slice(0, 3).join(' · ')}` };
  };
  const own = path ? tryOne(path) : { pb: null, why: 'no playbook declared' };
  if (own.pb) return { pb: own.pb, usedDefault: false, problem: null };
  const def = tryOne(DEFAULT_PLAYBOOK);
  if (!def.pb) throw new Error(`kit default playbook unusable — ${def.why}`); // the repo ships it; a broken default is a build error
  return { pb: def.pb, usedDefault: true, problem: own.why };
}

function diskStage(disk: HomeDisk | null, h: HostView, policy: RoomPolicy | null, held = false) {
  if (!disk || !policy || !Number.isFinite(disk.freeGb) || !Number.isFinite(disk.totalGb) || disk.totalGb <= 0 || disk.freeGb < 0 || disk.freeGb > disk.totalGb) return null;
  const host = { paid: h.paid ?? false, preemptible: h.preemptible, tags: h.tags };
  try {
    const line = actGb(host, disk.totalGb, policy);
    const stop = policy.classes[roomClass(host)].stop_gb;
    if (!Number.isFinite(line) || line <= 0 || !Number.isFinite(stop) || stop <= 0 || !Number.isFinite(policy.release_ratio) || policy.release_ratio <= 0) return null;
    const stage = roomStage({ ...disk, ramGb: 0, swapGb: 0, availGb: 0, leftovers: [], biggest: [] }, host, policy).stage;
    // A hold closes a server under the stop line. It ends above the line where disk work is allowed again, not above the act line, which
    // refuses nothing (12-29: a ready server with 50 GB free waited for 66). On a small disk the act line lies under the stop line.
    if (held) return disk.freeGb > Math.max(stop, Math.min(line, policy.classes[roomClass(host)].less_gb)) * policy.release_ratio ? 'ok' : 'act';
    return stage;
  } catch { return null; }
}

/** The disk that decides: the one shorter of room. A disk that could not be read never says «enough room», but the other one may still say «too little». */
function decidingDisk(disks: HostDisks | null, h: HostView, policy: RoomPolicy | null, held = false): HomeDisk | null {
  if (!disks || disks.work === undefined || !policy) return disks;
  const rank = { ok: 0, act: 1, less: 2, stop: 3 }, host = { paid: h.paid ?? false, preemptible: h.preemptible, tags: h.tags };
  const read = [disks, disks.work].flatMap(d => { const stage = diskStage(d, h, policy, held); return d && stage ? [{ d, rank: rank[stage], room: d.freeGb / actGb(host, d.totalGb, policy) }] : []; })
    .sort((a, b) => b.rank - a.rank || a.room - b.room);
  return read[0] && (read.length === 2 || read[0].rank > 0) ? read[0].d : null;
}

/** Run one playbook for a duty. Never throws on an op failure (the trail carries it). */
export function runPlaybook(path: string | null, recipeId: string | null, p: KitPorts, o: RunOpts): RunResult {
  const now = p.now(); const at = now.toISOString();
  const read = (rel: string) => p.readText(rel);
  const { pb, usedDefault, problem } = loadPlaybook(path, read);
  let cards = 0;
  const card = (key: string, line: string) => { p.card(key, line); cards++; };
  if (problem) card(`playbook-missing:${o.owner}:${o.duty}`, `[homeostasis] ${o.owner}/${o.duty} 플레이북 문제 — ${problem} · 기본 플레이북으로 대행 (by ${o.by})`);
  const state = p.readState();
  const unreachable: Record<string, number> = { ...state.unreachable };
  const excluded = new Set(state.excluded);
  const heldSince: Record<string, string> = { ...state.heldSince };
  const heldTold = new Set(state.heldTold);
  const save = () => p.writeState({ unreachable, excluded: [...excluded].sort(), heldSince: Object.fromEntries(Object.entries(heldSince).filter(([h]) => excluded.has(h))),
    heldTold: [...heldTold].filter(h => excluded.has(h)).sort() });
  const trail: string[] = []; const failed: string[] = [];
  const retired = pb.forEach === 'placement-hosts' ? p.retiredHosts?.(now) : undefined;
  const fleet = pb.forEach ? p.hosts().filter(host => !retired?.has(host.host)) : [];
  const targets = pb.forEach ? fleet.filter(h => !o.onlyHost || h.host === o.onlyHost).map(h => h.host) : [o.onlyHost ?? '-'];
  const reach = new Map<string, boolean>();
  if (targets.length && pb.nodes.some(n => n.op === 'hosts.reach')) {
    for (const host of fleet) reach.set(host.host, p.reachable(host.host));
    if ([...reach.values()].every(answered => !answered)) {
      p.row({ at, kind: 'observer-fault', playbook: pb.id, duty: o.duty, by: o.by, hosts: [...reach.keys()], detail: 'All hosts failed reachability in one sweep' });
      return { playbook: pb.id, usedDefault, hosts: targets, trail: ['observer-fault'], cards, done: true, failed: ['observer-fault'] };
    }
  }
  const inp = (k: string, d: number) => pb.inputs[k] ?? d;
  for (const host of targets) {
    const view = fleet.find(h => h.host === host);
    const holdNote = view?.holdNote;
    const heldForLoad = /^homeostasis:(?:load|move-heavy-work) /u.test(holdNote ?? '');
    const reachHold = holdClass(holdNote) === 'reach' ? holdNote : undefined;
    const diskHold = holdClass(holdNote) === 'disk' ? holdNote : undefined;
    const loadHold = heldForLoad ? holdNote : undefined;
    // The periodic disk duty also checks load holds: prescription-driven load playbooks may never run again.
    if (o.owner === 'guardian' && o.duty === 'disk-pressure' && loadHold) {
      const ratio = p.loadRatio(host);
      if (ratio !== null && Number.isFinite(ratio) && ratio < 0.8) {
        const ok = p.setHealth(host, 'healthy', `homeostasis:load recovered ${ratio.toFixed(2)} (by ${o.by})`, loadHold);
        if (ok) excluded.delete(host);
        else failed.push(`${host}:load-hold-release`);
        p.row({ at, kind: 'hold-release', duty: 'load', host, by: o.by, outcome: ok ? 'done' : 'fail', observed: ratio, hold: loadHold });
      }
    }
    // REACH-HOLD-IS-ASKED-AGAIN (12-29: one missed ssh took a healthy server out, and every disk round after it said «held by reach»): host-facts
    // and host-hold run on a prescription only. This round asks each server anyway, so an answer ends that hold here.
    if (o.owner === 'guardian' && o.duty === 'disk-pressure' && reachHold && p.reachable(host)) {
      const ok = p.setHealth(host, 'healthy', `homeostasis:reach answered again (by ${o.by})`, reachHold);
      if (ok) { excluded.delete(host); unreachable[host] = 0; }
      else failed.push(`${host}:reach-hold-release`);
      p.row({ at, kind: 'hold-release', duty: 'reach', host, by: o.by, outcome: ok ? 'done' : 'fail', hold: reachHold });
    }
    const roomPolicy = p.roomPolicy?.() ?? null;
    if (o.owner === 'guardian' && o.duty === 'disk-pressure' && view?.tags?.includes('os:macos')) {
      let reading: { gb: number; uptime: string } | null = null;
      try { reading = p.fileWatcherMemory?.(host) ?? null; } catch { /* unreadable */ }
      if (!reading || !Number.isFinite(reading.gb) || reading.gb < 0 || !reading.uptime?.trim()) {
        // Record the watcher read failure separately without failing the disk-pressure playbook or blocking duty-facts.
        p.row({ at, kind: 'file-watcher-memory', host, outcome: 'unreadable' });
      } else {
        const threshold = roomPolicy?.fseventsd_memory_gb;
        try {
          if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || !p.fileWatcherAlert) throw Error('alert policy or delivery unavailable');
          const outcome = p.fileWatcherAlert(host, reading, threshold);
          p.row({ at, kind: 'file-watcher-memory', host, outcome, ...reading });
        } catch {
          p.row({ at, kind: 'file-watcher-memory', host, outcome: 'alert-failed', ...reading });
          failed.push(`${host}:file-watcher-alert-failed`);
        }
      }
    }
    let cur = pb.entry; let steps = 0; let used: number | null = null; let measuredLoad = false; let full = false;
    let credentialCardDetail = '';
    while (steps++ < pb.maxSteps) {
      const node = pb.nodes.find(n => n.id === cur);
      if (!node) { trail.push(`${host}:${cur}=missing-node`); break; }
      if (node.op === 'gate') { trail.push(`${host}:${node.id}`); break; }
      let outcome = 'done'; let detail = ''; let receiptDetail = '';
      switch (node.op) {
        case 'recipe.load': {
          const kh = p.knowhow(o.owner); const block = recipeBlock(kh, recipeId ?? pb.recipe);
          const pbText = read(usedDefault ? DEFAULT_PLAYBOOK : path ?? DEFAULT_PLAYBOOK) ?? '';
          p.brief(o.owner, o.duty, [`# ${o.owner} · ${o.duty} — takeover brief (by ${o.by} · ${at})`, '', '## Recipe (owner knowhow)', block ?? '(missing — the kit default applies)', '', `## Playbook (${usedDefault ? DEFAULT_PLAYBOOK : path})`, '```yaml', pbText.trim(), '```', ''].join('\n'));
          if (!block && host === targets[0]) card(`recipe-missing:${o.owner}:${o.duty}`, `[homeostasis] ${o.owner}/${o.duty} 노하우 레시피 없음(${recipeId ?? pb.recipe ?? '미선언'}) — 플레이북만으로 대행 (by ${o.by})`);
          outcome = block ? 'ok' : 'missing'; detail = block ? (recipeId ?? pb.recipe ?? '') : 'no recipe'; break;
        }
        case 'disk.measure': case 'disk.after': {
          const held = node.op === 'disk.measure' && !!diskHold, disk = view ? decidingDisk(p.diskSpace(host), view, roomPolicy, held) : p.diskSpace(host);
          const stage = view ? diskStage(disk, view, roomPolicy, held) : null;
          if (disk && !roomPolicy && node.op === 'disk.measure' && o.owner === 'guardian' && o.duty === 'disk-pressure') { used = disk.freeGb; outcome = 'pressure'; detail = 'host-room.yaml#clean=unknown'; break; }
          if (!disk || !stage) { used = null; outcome = 'unreachable'; detail = 'no reading or policy'; break; }
          used = disk.freeGb; detail = `${used.toFixed(1)} GB free (${stage})`;
          if (node.op === 'disk.after') outcome = stage === 'stop' ? 'low' : 'ok';
          else {
            const line = actGb({ paid: view!.paid ?? false, preemptible: view!.preemptible, tags: view!.tags }, disk.totalGb, roomPolicy!);
            outcome = diskHold && stage === 'ok' ? 'recovered' : disk.freeGb < line ? 'pressure' : stage === 'ok' && disk.freeGb > line * roomPolicy!.release_ratio ? 'recovered' : 'ok';
          }
          break;
        }
        case 'doors.run': {
          const lines: string[] = [];
          if (pb.owner === 'guardian' && pb.duty === 'disk-pressure' && view?.hq && roomPolicy?.homeostasis_hq_apply !== true) {
            detail = `HQ shadow: would run ${node.doors.map(a => a.join(' ')).join(' | ')}`;
            break;
          }
          for (const door of node.doors) {
            const isWorktreeGc = door.slice(0, 3).join(' ') === 'hand workspace gc' && door.includes('--worktrees');
            if (!roomPolicy && pb.owner === 'guardian' && pb.duty === 'disk-pressure' && !isWorktreeGc) { lines.push('skipped: host-room.yaml#clean=unknown'); continue; }
            const decision = isWorktreeGc ? cleanDecision(roomPolicy, host, view) : null;
            const argv = decision ? [...door.filter(a => a !== '--apply' && a !== '--detach' && a !== '--last'), ...(decision.allowed ? ['--apply', '--allowed-by', decision.value] : [])] : door;
            if (decision) lines.push(decision.value);
            const bad = argv.find(a => o.forbidArgv.some(w => a.toLowerCase() === w.toLowerCase()));
            // A refused door did not run: the node failed, so no completion fact or executed receipt follows (r1 core).
            if (bad) { lines.push(`refused(${bad}): ${argv.join(' ')}`); outcome = 'fail'; continue; }
            const r = p.runDoor(host, argv);
            if (!r.ok) outcome = 'fail';
            lines.push(`${r.ok ? 'ok' : 'fail'}: ${argv.join(' ')} — ${r.line}`.slice(0, 200));
          }
          detail = lines.join(' | '); break;
        }
        case 'host.exclude': {
          if (pb.owner === 'guardian' && pb.duty === 'disk-pressure' && view?.hq && roomPolicy?.homeostasis_hq_apply !== true) {
            outcome = 'skip'; detail = 'HQ shadow: would exclude'; break;
          }
          full = !measuredLoad && !reach.size;
          if (excluded.has(host)) { outcome = 'done'; detail = 'already excluded'; break; }
          const ok = p.setHealth(host, 'unhealthy', `homeostasis:${o.duty} ${used ?? '?'}${measuredLoad || reach.size ? '%' : ' GB free'} (by ${o.by})`);
          if (ok) { excluded.add(host); heldSince[host] = at; heldTold.delete(host); }
          outcome = ok ? 'done' : 'fail'; detail = ok ? 'excluded' : 'world write failed';
          if (reach.size) {
            if (ok) p.note?.(`[homeostasis] ${host} held out of placement after failed reachability. A successful reach probe will restore placement.`);
            break;
          }
          // Closing a busy or full host is ordinary upkeep: one ledger line. `hold.review` tells a person when it does not come back.
          p.note?.(`[homeostasis] ${host} 제외 — ${o.duty} ${used ?? '?'}${measuredLoad || reach.size ? '%' : ' GB free'} · 까닭이 풀리면 자동 복귀 (by ${o.by})`);
          break;
        }
        case 'host.include': {
          // Only the check that closed a host opens it (12-23: the disk check opened hosts that were closed for load).
          if (heldForLoad && !measuredLoad) { outcome = 'skip'; detail = 'held for load'; break; }
          if (measuredLoad && holdNote && !heldForLoad) { outcome = 'skip'; detail = 'not held for load'; break; }
          // a recovered reading of one class never lifts another class's hold (disk recovered ≠ load recovered)
          if (!reach.size && holdNote && holdClass(holdNote) !== holdClass(`homeostasis:${o.duty} `)) { outcome = 'skip'; detail = `held by ${holdClass(holdNote) ?? 'unowned'}`; break; }
          const observedHold = reach.size ? (reach.get(host) ? reachHold : undefined)
            : o.duty === 'disk-pressure' ? diskHold : o.duty === 'load' || o.duty === 'move-heavy-work' ? loadHold : undefined;
          if (!observedHold && (holdNote || reach.size || !excluded.has(host))) { outcome = 'skip'; detail = 'no matching hold'; break; }
          const ok = p.setHealth(host, 'healthy', `homeostasis:${o.duty} recovered ${used ?? '?'}${measuredLoad || reach.size ? '%' : ' GB free'} (by ${o.by})`, observedHold ?? null);
          if (ok) {
            excluded.delete(host);
            const cls = holdClass(holdNote) ?? holdClass(`homeostasis:${o.duty} `);
            if (!reach.size && (cls === 'load' || cls === 'disk')) {
              const measured = cls === 'load' ? (used !== null ? `load/cores ${(used / 100).toFixed(2)}` : '?') : `${used ?? '?'} GB free`;
              const below = cls === 'load' ? inp('include_below_ratio', 1) : null;
              p.row({ at, kind: 'hold-release', host, class: cls, measured, below, hold: observedHold ?? holdNote ?? `homeostasis:${o.duty}`, ok, by: o.by, duty: o.duty, outcome: 'done', observed: used });
            }
            if (reach.size) p.note?.(`[homeostasis] ${host} returned to placement after a successful reach probe.`);
            else p.note?.(`[homeostasis] ${host} 복귀 — ${o.duty} ${used ?? '?'}${measuredLoad || reach.size ? '%' : ' GB free'} (by ${o.by})`);
          }
          outcome = ok ? 'done' : 'fail'; detail = ok ? 're-admitted' : 'world write failed'; break;
        }
        case 'hosts.reach': {
          const answered = reach.get(host) === true;
          const n = answered ? 0 : (unreachable[host] ?? 0) + 1;
          unreachable[host] = n;
          outcome = answered && reachHold ? 'recovered' : n >= inp('unreachable_runs', 3) ? 'unreachable' : 'ok';
          detail = answered ? 'Reachable' : `Unreachable for ${n} sweeps`; break;
        }
        case 'creds.scan': {
          const soon = p.creds().filter((c): c is { id: string; expiresAtMs: number } =>
            c.expiresAtMs !== null && c.expiresAtMs - now.getTime() <= inp('warn_h', 48) * 3_600_000);
          outcome = soon.length ? 'warn' : 'ok';
          detail = soon.map(c => c.id).join(',') || 'none';
          // An explicit warn → card edge delegates notification to that node. Scheduled expiry scans still send their own card.
          const warnTarget = pb.edges[node.id]?.warn;
          if (pb.nodes.some(n => n.id === warnTarget && n.op === 'card')) {
            const why = typeof o.rx?.why === 'string' && o.rx.why.trim() ? o.rx.why.trim() : '미기록';
            const reason = `처방 사유 ${why}`;
            if (!soon.length) {
              detail = `자격 만료 임박 없음 · ${reason}`;
              receiptDetail = detail;

            } else {
              const kst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium' });
              const credentials = soon.map(({ id, expiresAtMs }) => {
                const [provider, account = ''] = id.split(':', 2);
                const guidance = provider === 'openai-codex' && account !== DEFAULT_CODEX_ACCOUNT && isValidAccountName(account)
                  ? `본부 등록 계정 갱신: eln provider codex account refresh ${account}`
                  : `재로그인 = 대표 · ${provider || '해당 공급자'} 로그인 문`;
                return `${id} · 만료 ${kst.format(expiresAtMs)} KST · ${guidance}`;
              });
              credentialCardDetail = [...credentials, reason].join('\n');
            }
          } else if (soon.length) {
            card(`creds-expiring:${soon.map(c => c.id).sort().join(',')}`, `[homeostasis] 자격 만료 임박 ${soon.length}: ${detail} · 시도: 자동 갱신 불가(계정 로그인 = 보안) · 결정 필요: 해당 계정 재로그인 (by ${o.by})`);
          }
          break;
        }
        case 'creds.renew': {
          const hours = pb.inputs.warn_h;
          if (!p.renewCredentials || !Number.isFinite(hours) || hours! <= 0) {
            outcome = 'fail'; detail = 'Credential renewal unavailable';
            card('credential-renewal-unavailable', detail);
          } else {
            p.renewCredentials!(Math.min(24 * 365, hours!));
            detail = 'Credential renewal graph queued';
          }
          break;
        }
        case 'agent.retick': { const r = p.retick(typeof o.rx?.agent === 'string' && o.rx.agent ? o.rx.agent : o.owner); outcome = r.ok ? 'done' : 'fail'; detail = r.line; break; }
        case 'agent.deputy': {
          const agent = typeof o.rx?.agent === 'string' && o.rx.agent ? o.rx.agent : o.owner;
          const dispatching = o.dispatching;
          const skip = dispatching?.owner === agent ? [dispatching.duty] : [];
          const r = p.deputy(agent, { skip });
          outcome = r.ok ? 'done' : 'fail'; detail = r.line; break;
        }
        case 'agent.restart': { const r = p.restart(typeof o.rx?.agent === 'string' && o.rx.agent ? o.rx.agent : o.owner); outcome = r.ok ? 'done' : 'fail'; detail = r.line; break; }
        case 'prescriptions.consume': {
          // the consumer side only: execute each open prescription through the playbook its hygiene class maps to · one consumption
          // row each · the outcome is NOT graded here (the auditor's next cycle verifies)
          // row shape = kit/coord-homeostasis Prescription (finding · host · sign · action) — the action verb picks the playbook,
          // then the sign (hygiene class) · host «-»/absent = this host
          // GUARDIAN-HOMEOSTASIS-RELEASE: the release duty of every load/disk hold homeostasis placed — re-measure each held host and
          // lift the hold once the reading is back under the class's own re-admit line (no relief door runs) · one hold-release row
          const released = releaseRecoveredHolds(p, node.map, read, o, at, excluded);
          const open = p.prescriptions(); const done: string[] = [...released]; let anyFailed = false;
          let retiredHosts: ReadonlySet<string> | undefined;
          let unsupportedRoutes: Obj | undefined;
          for (const rx of open) {
            const fid = String(rx.finding ?? rx.finding_id ?? '?');
            const keys = [rx.action, rx.hygiene_class, rx.sign].filter((k): k is string => typeof k === 'string' && k.length > 0);
            const cls = keys.find(k => node.map[k]) ?? keys[0] ?? '';
            const h = typeof rx.host === 'string' ? rx.host : typeof rx.target === 'string' ? rx.target : '';
            const target = h && h !== '-' ? h : undefined;
            if (rx.action === 'hold-out-of-placement' && target) {
              retiredHosts ??= p.retiredHosts?.(now) ?? new Set();
              if (retiredHosts.has(target)) {
                done.push(`${fid}:skipped(retired: host registry)`);
                continue;
              }
            }
            const agent = typeof rx.agent === 'string' && rx.agent && rx.agent !== '-' ? rx.agent : null;
            // LOOP-ADDRESS-ROUTING: the consumption receipt is addressed to the seat that OWNS the loop the prescription names —
            // never the raw agent id (a demoted body's old seat would strand the receipt). Windowless owners (GUARDIAN ·
            // MEMORY-STEWARD · LAND-GRAPH) get the row only: a readback card to a loop with no response window cannot be read.
            const ownerSeat = agent ? loopOwnerSeat(agent) : null;
            const pbPath = node.map[cls];
            if (!pbPath || pbPath === path) {
              if (agent && /^[a-z0-9][a-z0-9-]*$/iu.test(agent)) {
                if (!unsupportedRoutes) {
                  const policy = parse(read('graphs/policies/homeostasis.yaml') ?? '') as unknown;
                  const prescriptions = isObj(policy) ? policy.prescriptions : null;
                  const routes = isObj(prescriptions) ? prescriptions.unsupported_route : null;
                  unsupportedRoutes = isObj(routes) ? routes : {};
                }
                const routes = unsupportedRoutes;
                if (keys.some(key => Object.hasOwn(routes, key) && routes[key] === 'owner-self')) {
                  const tick = p.retick(agent);
                  p.consume(rx, { executed: tick.ok, by: 'owner-self', trail: [tick.line], at, ...(ownerSeat ? { owner: ownerSeat } : {}) });
                  if (!tick.ok) anyFailed = true;
                  done.push(`${fid}:owner-self${tick.ok ? '' : ':failed'}`);
                  continue;
                }
              }
              p.consume(rx, { executed: false, by: o.by, trail: [`unsupported ${keys.join('/') || '—'}`], at, ...(ownerSeat ? { owner: ownerSeat } : {}) });
              // Unmapped prescriptions retain the readback for owners with a response window.
              if (ownerSeat && !WINDOWLESS_LOOP_OWNERS.has(ownerSeat))
                card(`rx-readback:${ownerSeat}:${fid}`, `[homeostasis] 처방 소비 영수 → ${ownerSeat} (${agent} 루프) — 시도: ${cls} · 결과: not executed (unsupported) · 회신 창: 이 카드를 ${ownerSeat} 자리에서 읽어 다음 사이클 검증과 대조`);
              done.push(`${fid}:unsupported`); continue;
            }
            save();
            // 대표 11:41 alert → 인지 → 조치: a prescription about an agent carries a before/after receipt of that agent's duties (the
            // auditor still verifies on its next cycle — this is the consumer's own re-measure, not a verdict)
            const before = agent ? p.measure(agent) : null;
            const r = runPlaybook(pbPath, null, p, { ...o, duty: cls, onlyHost: target, rx, leaseGen: undefined, dispatching: { owner: o.owner, duty: o.duty } });
            const after = agent ? p.measure(agent) : null;
            const st = p.readState(); Object.assign(unreachable, st.unreachable); excluded.clear(); for (const h of st.excluded) excluded.add(h); Object.assign(heldSince, st.heldSince); heldTold.clear(); for (const h of st.heldTold ?? []) heldTold.add(h);
            // a sub-run with a failed node is NOT an executed prescription — consumed as executed:false with its trail (the auditor
            // sees it and re-routes) · the parent node reports `failed`
            const executed = r.failed.length === 0; if (!executed) anyFailed = true;
            p.consume(rx, { executed, by: o.by, trail: executed ? r.trail : [...r.trail, `failed ${r.failed.join(',')}`], at, ...(agent ? { before, after } : {}), ...(ownerSeat ? { owner: ownerSeat } : {}) }); done.push(`${fid}:${cls}${executed ? '' : ':failed'}`);
            // LOOP-ADDRESS-ROUTING: an executed (or failed) sub-run leaves the row + trail for the auditor — never a readback
            // card (RX3's invariant: the system acted). A readback exists only for an unsupported prescription (below).
          }
          outcome = !open.length ? (released.length ? 'released' : 'empty') : anyFailed ? 'failed' : 'consumed'; detail = done.join(',') || 'no open prescription'; break;
        }
        case 'rx.door': {
          // a prescription's own product door (argv after `eln`) — only when it starts with one of this node's allowed prefixes
          // (`doors:`) and carries no forbidden word (E3). Unlisted → `refused` (the auditor sees the consumption row and re-routes).
          const argv = Array.isArray(o.rx?.argv) ? (o.rx!.argv as unknown[]).filter((x): x is string => typeof x === 'string') : [];
          const allowed = argv.length > 0 && node.doors.some(pre => pre.length > 0 && pre.every((w, i) => argv[i] === w));
          const bad = argv.find(a => o.forbidArgv.some(w => a.toLowerCase() === w.toLowerCase()));
          if (!allowed || bad) { outcome = 'refused'; detail = `${bad ? `forbidden ${bad}` : 'not an allowed door'}: ${argv.join(' ') || '(no argv)'}`; break; }
          const r = p.runDoor(host, argv); outcome = r.ok ? 'done' : 'fail'; detail = `${argv.join(' ')} — ${r.line}`.slice(0, 300); break;
        }
        case 'proc.reap': {
          const pid = Number(o.rx?.pid); const match = typeof o.rx?.match === 'string' ? o.rx.match : '';
          if (!Number.isInteger(pid) || pid <= 1 || match.length < 3) { outcome = 'refused'; detail = `needs pid > 1 and match ≥ 3 chars (pid=${String(o.rx?.pid)})`; break; }
          const r = p.reap(host, pid, match); outcome = r.ok ? 'done' : 'fail'; detail = `${host} pid ${pid} — ${r.line}`; break;
        }
        case 'load.measure': {
          measuredLoad = true;
          const r = p.loadRatio(host);
          if (r === null) { outcome = 'unreachable'; detail = 'no reading'; break; }
          used = Math.round(r * 100); detail = `load/cores ${r.toFixed(2)}`;
          outcome = r >= inp('shed_ratio', 1.5) ? 'pressure' : r < inp('include_below_ratio', 1) ? 'recovered' : 'ok'; break;
        }
        case 'hold.review': {
          // Runs for every host each pass. Load is a reason for less new work, never for a closed host, so a host still held for load returns now.
          if (!excluded.has(host)) { outcome = 'skip'; detail = 'not held'; break; }
          if (heldForLoad && !full && p.setHealth(host, 'healthy', `homeostasis:${o.duty} recovered: load does not close a host (by ${o.by})`)) { // a full disk keeps it closed
            excluded.delete(host); outcome = 'returned'; detail = 'was held for load';
            p.row({ at, kind: 'hold-release', host, class: 'load', hold: holdNote ?? `homeostasis:${o.duty}`, measured: 'load-unheld', below: inp('include_below_ratio', 1), ok: true, by: o.by, duty: o.duty });
            p.note?.(`[homeostasis] ${host} 복귀 — 부하는 서버를 닫는 까닭이 아님 (by ${o.by})`); break;
          }
          const since = heldSince[host] ??= at, min = Math.floor((now.getTime() - Date.parse(since)) / 60_000);
          outcome = 'held'; detail = used === null ? 'not measured' : `disk ${used} GB free`;
          if (min >= inp('hold_alarm_min', 30) && !heldTold.has(host)) { heldTold.add(host); card(`host-held:${host}`, `[사고] ${host} 서버가 ${min}분째 일을 받지 못하고 있습니다. 까닭: ${(holdNote ?? view?.note ?? '').replace(/^homeostasis:/u, '').slice(0, 60)} · 지금: ${detail}`); }
          detail += ` · ${min} min`; break;
        }
        case 'card': {
          card(`playbook-card:${o.owner}:${o.duty}:${host}`,
            [`[homeostasis] ${o.owner}/${o.duty} ${host} — ${node.text || pb.id} (by ${o.by})`, credentialCardDetail].filter(Boolean).join('\n'));
          credentialCardDetail = '';
          break;
        }
      }
      trail.push(`${host}:${node.id}=${outcome}`);
      if (receiptDetail && o.rx) trail.push(receiptDetail);
      if (outcome === 'fail' || outcome === 'error' || outcome === 'failed') failed.push(`${host}:${node.id}`);   // `failed` = a consume node whose sub-run failed
      p.row({ at, kind: 'playbook-node', playbook: pb.id, duty: o.duty, owner: o.owner, by: o.by, degraded: o.degraded, host, node: node.id, op: node.op, outcome, detail: detail.slice(0, 400) });
      const next = pb.edges[node.id]?.[outcome] ?? pb.edges[node.id]?.['*'];
      if (!next) break;
      cur = next;
    }
  }
  save();
  // `ok` = no node ended fail/error — the duty observer takes only an ok completion as the duty's fact (a failed run is not «done»)
  // a per-host playbook that found no host to act on (fleet view empty · host lookup failed · onlyHost not in the fleet) did not do
  // its duty — never an ok completion that would refresh the duty fact
  if (pb.forEach && targets.length === 0) failed.push(`no-target:${o.onlyHost ?? 'fleet'}`);
  p.row({ at, kind: 'playbook-done', playbook: pb.id, duty: o.duty, owner: o.owner, by: o.by, degraded: o.degraded, usedDefault, hosts: targets.length, ok: failed.length === 0, failed: failed.slice(0, 20), leaseGen: o.leaseGen });
  return { playbook: pb.id, usedDefault, hosts: targets, trail, cards, done: true, failed };
}

/** Release every homeostasis load/disk hold whose host measures recovered (thresholds = the class playbook's own include line).
 *  Writes one `hold-release` row per lifted hold and a card for a hold no release duty owns. Returns `<host>:released(<class>)`. */
function releaseRecoveredHolds(p: KitPorts, map: Readonly<Record<string, string>>, read: (rel: string) => string | null, o: RunOpts, at: string, excluded: Set<string>): string[] {
  const out: string[] = [];
  let hosts: HostView[] = [];
  try { hosts = p.hosts(); } catch { return out; }
  const inputsOf = (cls: string): Readonly<Record<string, number>> => {
    const path = map[cls]; const pb = path ? parsePlaybook(read(path) ?? '').pb : null;
    return pb?.inputs ?? {};
  };
  for (const h of hosts) {
    if (!h.holdNote || !/^homeostasis:/u.test(h.holdNote)) continue;
    const cls = holdClass(h.holdNote);
    if (cls === 'reach') continue; // host-facts / host-hold own the reach hold (confirmed probe)
    if (cls === null) {
      p.row({ at, kind: 'hold-unowned', host: h.host, hold: h.holdNote, by: o.by });
      p.card(`hold-unowned:${h.host}`, `[homeostasis] ${h.host} hold has no release duty: ${h.holdNote}`);
      continue;
    }
    const inp = inputsOf(cls);
    const disk = cls === 'disk' ? decidingDisk(p.diskSpace(h.host), h, p.roomPolicy?.() ?? null, true) : null;
    const reading = cls === 'load' ? p.loadRatio(h.host) : disk?.freeGb ?? null;
    const line = cls === 'load' ? (inp.include_below_ratio ?? 0.8) : null;
    if (reading === null || (cls === 'load' ? reading >= line! : diskStage(disk, h, p.roomPolicy?.() ?? null, true) !== 'ok')) continue;
    const measured = cls === 'load' ? `load/cores ${reading.toFixed(2)}` : `${reading} GB free`;
    const ok = p.setHealth(h.host, 'healthy', `homeostasis:${cls} released ${measured} (by ${o.by})`, h.holdNote);
    p.row({ at, kind: 'hold-release', host: h.host, class: cls, hold: h.holdNote, measured, below: line, ok, by: o.by, duty: o.duty });
    if (!ok) continue;
    excluded.delete(h.host);
    out.push(`${h.host}:released(${cls})`);
  }
  return out;
}

/** Repo-relative text reader (the live port). */
export const repoText = (rel: string, repo = REPO): string | null => { const p = join(repo, rel); return existsSync(p) ? readFileSync(p, 'utf8') : null; };
