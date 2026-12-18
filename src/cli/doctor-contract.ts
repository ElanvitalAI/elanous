// DOCTOR-CONTRACT-REV (대표 12-18 08:2x «업그레이드될 때 PowerShell 7 이 설치되게 · doctor 계약이 바뀔 때 어떻게 할지 설계·구현»)
// 🔗 내부 문서 `DOCTOR-CONTRACT` §1~§5 · graphs/policies/doctor-contract.yaml
//
// `eln doctor --upgrade`: the doctor contract (which rows an installation must have passed · their rev · their grade) against the
// installation's record (<config dir>/doctor-contract.state.json). Only the items that are new or whose rev moved are looked at, and
// each is carried out by ITS OWN doctor row (the repair knowledge stays in doctor-onboarding — nothing is copied here):
//   auto     — the row's user-scope fix line runs quietly; the pass is recorded only after a re-check says ok
//   guided   — a person's step (administrator · UAC · OS setting): never run, shown once per rev (screen-ar-guide@1 card)
//   optional — offered once per rev, never run
// An auto item whose row asks for an administrator is demoted to guided for that run — UAC is never automatic.
// A failure records an attempt and nothing else: the app keeps starting (the shared PowerShell child falls back to 5.1), the next
// upgrade door tries again. Three faces: observation = the state file ⊕ the JSON result · judgement = rev difference ⊕ grade ⊕
// attempts on the same rev · repair and hand-off = auto repair → cause card after repeated failures → guided card → offer.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import contractYaml from '../../graphs/policies/doctor-contract.yaml';
import pwshLockYaml from '../../graphs/policies/win-pwsh-runtime.lock.yaml';
import type { OnboardingDeps, OnboardingEnvRow, OnboardingPolicy, OnboardingReport, OnboardingToolRow } from './doctor-onboarding.js';

export const DOCTOR_CONTRACT_STATE_FILE = 'doctor-contract.state.json';
export const DOCTOR_CONTRACT_GUIDE_SCHEMA = 'screen-ar-guide@1';
/** Failed attempts on the same rev before one cause card is raised (then quiet until the rev moves or a person runs it). */
export const DOCTOR_CONTRACT_CARD_AFTER = 3;
const GRADES = ['auto', 'guided', 'optional'] as const;
export type DoctorContractGrade = typeof GRADES[number];
type PlatformKey = 'win32' | 'darwin' | 'linux';
const PLATFORMS: readonly PlatformKey[] = ['win32', 'darwin', 'linux'];
/** doctor --onboarding env rows a contract item may name (tool rows come from the onboarding policy). */
const ENV_ROW_IDS = new Set(['pwsh-runtime', 'winget', 'wsl', 'path', 'python', 'brew', 'update', 'native-ready']);
/** Lock files an item's rev may come from — bundled by import so a compiled binary reads the same bytes. */
const LOCKS: Readonly<Record<string, unknown>> = { 'graphs/policies/win-pwsh-runtime.lock.yaml': pwshLockYaml };

export interface DoctorContractItem { id: string; platforms: PlatformKey[]; since: string; grade: DoctorContractGrade; rev: string }
export interface DoctorContract { version: 1; items: DoctorContractItem[] }

export class InvalidDoctorContract extends Error {
  constructor(message: string) { super(`doctor contract: ${message}`); this.name = 'InvalidDoctorContract'; }
}

const ROOT_KEYS = new Set(['version', 'items']);
const ITEM_KEYS = new Set(['id', 'platforms', 'since', 'grade', 'rev_from']);
const REV_FROM_KEYS = new Set(['lock', 'key']);
function record(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new InvalidDoctorContract(`${where} must be a mapping`);
  return v as Record<string, unknown>;
}
function onlyKeys(v: Record<string, unknown>, allowed: ReadonlySet<string>, where: string): void {
  const extra = Object.keys(v).filter(k => !allowed.has(k));
  if (extra.length) throw new InvalidDoctorContract(`${where} has unknown key(s): ${extra.join(', ')} (allowed: ${[...allowed].join(', ')})`);
}

/** Parse ⊕ invariants: known row ids (env rows or onboarding tools), unique ids, a known grade, a rev that resolves. */
export function loadDoctorContract(raw: unknown = contractYaml, opts: { toolIds?: Iterable<string>; locks?: Readonly<Record<string, unknown>> } = {}): DoctorContract {
  // Fail closed: an unknown key (a typo such as revFrom, or an operating value such as timeout_ms) is refused, never ignored.
  const root = record(raw, 'the contract');
  onlyKeys(root, ROOT_KEYS, 'the contract');
  if (root.version !== 1) throw new InvalidDoctorContract('version must be 1');
  if (!Array.isArray(root.items)) throw new InvalidDoctorContract('items must be a list');
  const known = new Set([...ENV_ROW_IDS, ...(opts.toolIds ?? [])]);
  const locks = opts.locks ?? LOCKS;
  const seen = new Set<string>();
  const items = root.items.map((value, i): DoctorContractItem => {
    const it = record(value, `items[${i}]`);
    onlyKeys(it, ITEM_KEYS, `items[${i}]`);
    const id = typeof it.id === 'string' ? it.id : '';
    if (!id) throw new InvalidDoctorContract(`items[${i}].id is missing`);
    if (seen.has(id)) throw new InvalidDoctorContract(`${id} appears twice`);
    seen.add(id);
    if (opts.toolIds && !known.has(id)) throw new InvalidDoctorContract(`${id} is not a doctor --onboarding row`);
    const platforms = Array.isArray(it.platforms) ? it.platforms.map(String) : [];
    if (!platforms.length || platforms.some(p => !PLATFORMS.includes(p as PlatformKey))) throw new InvalidDoctorContract(`${id}.platforms must list win32|darwin|linux`);
    const grade = String(it.grade ?? '');
    if (!GRADES.includes(grade as DoctorContractGrade)) throw new InvalidDoctorContract(`${id}.grade must be auto|guided|optional`);
    const since = typeof it.since === 'string' ? it.since : '';
    if (!/^\d+\.\d+\.\d+$/.test(since)) throw new InvalidDoctorContract(`${id}.since must be a release (x.y.z)`);
    let rev = since;
    if (it.rev_from !== undefined) {
      const from = record(it.rev_from, `${id}.rev_from`);
      onlyKeys(from, REV_FROM_KEYS, `${id}.rev_from`);
      const lock = typeof from.lock === 'string' ? locks[from.lock] as Record<string, unknown> | undefined : undefined;
      if (!lock) throw new InvalidDoctorContract(`${id}.rev_from.lock is not a known lock file`);
      const v = typeof from.key === 'string' ? lock[from.key] : undefined;
      if (typeof v !== 'string' || !v) throw new InvalidDoctorContract(`${id}.rev_from.key does not name a string in ${String(from.lock)}`);
      rev = v;
    }
    return { id, platforms: platforms as PlatformKey[], since, grade: grade as DoctorContractGrade, rev };
  });
  return { version: 1, items };
}

export function contractItemsFor(contract: DoctorContract, platform: PlatformKey): DoctorContractItem[] {
  return contract.items.filter(i => i.platforms.includes(platform));
}

/** The platform's contract rev: sha256 of the sorted `id@rev` lines, 12 hex — derived, never typed by hand. */
export function doctorContractRev(contract: DoctorContract, platform: PlatformKey): string {
  const lines = contractItemsFor(contract, platform).map(i => `${i.id}@${i.rev}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12);
}

export interface DoctorContractPass { rev: string; status: 'ok'; at: string; via: 'already' | 'repaired' }
export interface DoctorContractAttempt { rev: string; count: number; lastStatus: string; at: string; carded?: boolean }
export interface DoctorContractShown { rev: string; at: string; kind: 'guided' | 'offered' }
export interface DoctorContractState {
  contractRev?: string;
  items: Record<string, DoctorContractPass>;
  attempts: Record<string, DoctorContractAttempt>;
  shown: Record<string, DoctorContractShown>;
}

export function doctorContractStatePath(configDir: string): string { return join(configDir, DOCTOR_CONTRACT_STATE_FILE); }

/** Append-only attempts ledger for runs that could not take the lock: one JSON line each (O_APPEND · never read-modify-write). */
export const DOCTOR_CONTRACT_ATTEMPTS_FILE = 'doctor-contract.attempts.jsonl';
export function appendDoctorContractAttempt(configDir: string, row: { status: string; reason?: string }, now: () => Date = () => new Date()): void {
  mkdirSync(configDir, { recursive: true });
  // ps1-encoding: not-ps1 append-only JSON lines ledger
  appendFileSync(join(configDir, DOCTOR_CONTRACT_ATTEMPTS_FILE), `${JSON.stringify({ at: now().toISOString(), pid: process.pid, ...row })}\n`);
}

/** No file, or a file that cannot be read = no record (the cost is one re-check). */
export function readDoctorContractState(path: string, read: (p: string) => string = p => readFileSync(p, 'utf8')): DoctorContractState {
  try {
    const v = JSON.parse(read(path)) as Partial<DoctorContractState>;
    const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, never>;
    return { ...(typeof v.contractRev === 'string' ? { contractRev: v.contractRev } : {}), items: obj(v.items), attempts: obj(v.attempts), shown: obj(v.shown) };
  } catch { return { items: {}, attempts: {}, shown: {} }; }
}

/** Atomic: a temp file, then rename. */
export function writeDoctorContractState(path: string, state: DoctorContractState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  // ps1-encoding: not-ps1 doctor contract state JSON
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Items of this platform whose passed rev differs from the contract (no record = pre-contract install = all of them). */
export function pendingContractItems(contract: DoctorContract, platform: PlatformKey, state: DoctorContractState): DoctorContractItem[] {
  return contractItemsFor(contract, platform).filter(i => state.items[i.id]?.rev !== i.rev);
}

type Row = (OnboardingEnvRow | OnboardingToolRow) & { id?: string; tool?: string };
function findRow(report: OnboardingReport, id: string): Row | undefined {
  return report.env.find(r => r.id === id) ?? report.tools.find(t => t.tool === id);
}

export type DoctorUpgradeOutcome =
  | { id: string; rev: string; result: 'passed'; via: 'already' | 'repaired' }
  | { id: string; rev: string; result: 'failed'; status: string; attempts: number; card: boolean; detail?: string }
  | { id: string; rev: string; result: 'guided'; guide: { schema: string; guideId: string; human?: string }; firstTime: boolean; demoted: boolean }
  | { id: string; rev: string; result: 'offered'; human?: string; firstTime: boolean }
  | { id: string; rev: string; result: 'absent' };

export interface DoctorUpgradeResult {
  platform: PlatformKey;
  contractRev: string;
  /** The rev this installation had passed before this run (absent = pre-contract installation). */
  fromRev?: string;
  pending: string[];
  outcomes: DoctorUpgradeOutcome[];
  /** Every item of this platform has passed the current rev. */
  complete: boolean;
}

export interface DoctorUpgradeDeps {
  probe: OnboardingDeps;
  /** The doctor fix runner (`liveOnboardingFixRunner` · the pwsh-runtime line runs in process). Administrator lines never reach it. */
  run: (line: string, step?: { id: string; pwsh?: string; fallback?: string }) => { code: number; output: string };
  statePath: string;
  contract?: DoctorContract;
  policy?: OnboardingPolicy;
  buildReport: (probe: OnboardingDeps, policy?: OnboardingPolicy) => OnboardingReport;
  now?: () => Date;
  read?: (p: string) => string;
  write?: (p: string, s: DoctorContractState) => void;
}

/** One upgrade pass. Nothing pending = no probe at all. Only the pending rows are probed (the onboarding policy is narrowed to them). */
export function runDoctorUpgrade(deps: DoctorUpgradeDeps): DoctorUpgradeResult {
  const platform = deps.probe.platform;
  const contract = deps.contract ?? loadDoctorContract();
  const contractRev = doctorContractRev(contract, platform);
  const state = readDoctorContractState(deps.statePath, deps.read);
  const fromRev = state.contractRev;
  const pending = pendingContractItems(contract, platform, state);
  const at = (deps.now?.() ?? new Date()).toISOString();
  const outcomes: DoctorUpgradeOutcome[] = [];
  if (pending.length) {
    const ids = new Set(pending.map(i => i.id));
    const policy = deps.policy && { ...deps.policy, tools: deps.policy.tools.filter(t => ids.has(t.id)) };
    let report = deps.buildReport(deps.probe, policy);
    for (const item of pending) {
      const row = findRow(report, item.id);
      if (!row) { outcomes.push({ id: item.id, rev: item.rev, result: 'absent' }); continue; }
      if (row.status === 'ok') {
        state.items[item.id] = { rev: item.rev, status: 'ok', at, via: 'already' };
        delete state.attempts[item.id];
        outcomes.push({ id: item.id, rev: item.rev, result: 'passed', via: 'already' });
        continue;
      }
      const shownBefore = state.shown[item.id]?.rev === item.rev;
      if (item.grade === 'optional') {
        if (!shownBefore) state.shown[item.id] = { rev: item.rev, at, kind: 'offered' };
        outcomes.push({ id: item.id, rev: item.rev, result: 'offered', ...(row.human ? { human: row.human } : {}), firstTime: !shownBefore });
        continue;
      }
      // a row that needs an administrator, has no line, or is a person's step (below the Windows floor · no app folder) is never automatic
      const demoted = item.grade === 'auto' && (row.admin === true || !row.fix || row.status === 'human');
      if (item.grade === 'guided' || demoted) {
        if (!shownBefore) state.shown[item.id] = { rev: item.rev, at, kind: 'guided' };
        outcomes.push({ id: item.id, rev: item.rev, result: 'guided', firstTime: !shownBefore, demoted,
          guide: { schema: DOCTOR_CONTRACT_GUIDE_SCHEMA, guideId: item.id, ...(row.human ? { human: row.human } : {}) } });
        continue;
      }
      // auto: the row's own user-scope fix line, then a re-check — the pass is recorded only on ok.
      let detail: string | undefined;
      try { detail = deps.run(row.fix!, { id: item.id }).output; }
      catch (error) { detail = error instanceof Error ? error.message : String(error); }
      report = deps.buildReport(deps.probe, policy);
      const after = findRow(report, item.id);
      if (after?.status === 'ok') {
        state.items[item.id] = { rev: item.rev, status: 'ok', at, via: 'repaired' };
        delete state.attempts[item.id];
        outcomes.push({ id: item.id, rev: item.rev, result: 'passed', via: 'repaired' });
        continue;
      }
      const prev = state.attempts[item.id]?.rev === item.rev ? state.attempts[item.id]! : undefined;
      const count = (prev?.count ?? 0) + 1;
      const card = count >= DOCTOR_CONTRACT_CARD_AFTER && !prev?.carded;
      const status = after ? String((after as OnboardingEnvRow).pwshRuntime?.status ?? after.status) : 'absent';
      state.attempts[item.id] = { rev: item.rev, count, lastStatus: status, at, ...(card || prev?.carded ? { carded: true } : {}) };
      outcomes.push({ id: item.id, rev: item.rev, result: 'failed', status, attempts: count, card, ...(detail ? { detail: detail.slice(0, 300) } : {}) });
    }
  }
  const complete = contractItemsFor(contract, platform).every(i => state.items[i.id]?.rev === i.rev);
  if (complete) state.contractRev = contractRev;
  if (pending.length || state.contractRev !== fromRev) (deps.write ?? writeDoctorContractState)(deps.statePath, state);
  return { platform, contractRev, ...(fromRev ? { fromRev } : {}), pending: pending.map(i => i.id), outcomes, complete };
}

/** One line per outcome for a terminal. */
export function formatDoctorUpgrade(r: DoctorUpgradeResult): string[] {
  if (!r.pending.length) return [`doctor contract ${r.contractRev}: up to date`];
  const lines = [`doctor contract ${r.fromRev ?? '(none)'} → ${r.contractRev}: ${r.pending.join(', ')}`];
  for (const o of r.outcomes) {
    if (o.result === 'passed') lines.push(`  ${o.id} ${o.rev}: ok (${o.via})`);
    else if (o.result === 'failed') lines.push(`  ${o.id} ${o.rev}: ${o.status} — attempt ${o.attempts}, tried again on the next start${o.card ? ' · run `elanous doctor --onboarding` to see why' : ''}`);
    else if (o.result === 'guided') lines.push(`  ${o.id} ${o.rev}: needs a person${o.guide.human ? ` — ${o.guide.human}` : ''}`);
    else if (o.result === 'offered') lines.push(`  ${o.id} ${o.rev}: optional${o.human ? ` — ${o.human}` : ''}`);
    else lines.push(`  ${o.id} ${o.rev}: not reported on this side`);
  }
  return lines;
}
