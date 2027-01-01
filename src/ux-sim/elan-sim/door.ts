// ELAN-SIM-TRIAD-DOOR (0.4.13 P0 · owner OP · 대표 12-13 07:5x «지금 만드는 시뮬 엘란 장치를 3인방(COS·GUARDIAN·OP)이 정식으로 써서 진단과
// 수정에»). 인터페이스 = ~/elanous-hq/seat-state/OP/fed-health/SIM-DOOR.md · 숫자·경로 = graphs/policies/sim-door.yaml.
// S: `eln sim elan <agent> --scene <file>` runs one Elan on its real tick door — but scenes were hand-written only, the receipt never
//    reached the federation-health ledger, and a prescription could read «verified» with nothing executed.
// C: 12-13 08:0x: 9 of 13 owner Elans are sim-blind (no binder) · the incident ledger rotates every ~8 h (flood notes 88 %) so the
//    current file alone loses the open incidents · nothing turned a live red into a scene.
// Q: how do COS · GUARDIAN · OP · the hourly heal council call ONE door that says «expected vs actual · where the chain broke», and
//    re-run the SAME scene after a fix?
// A: incident key / fh row → elan-sim-scene@1 (read-only synthesis · saved as a fixture) → runElanSimScene (the existing runner · no
//    new execution path) → receipt ⊕ `door` block (five links · brokenAt · deterministic receiptId) → one diagnose / verify row
//    (append-only · idempotent id) on the joint ledger. Unsupported / error = brokenAt «sim-blind» (a diagnosis, never a pass).
// 세 얼굴: 관측 = door 블록 ⊕ joint.jsonl 행 / 판단 근거 = sim-door.yaml ⊕ liaison-map ⊕ 장면 expect / 수복과 인계 = brokenAt → 처방 주인.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { acquireLockSync } from '../../storage/file-lock.js';
import { REPO_ROOT } from './policy.js';
import { runElanSimScene, type ElanSimReceipt } from './run.js';
import { parseElanSimScene, type ElanSimScene, type SceneMail } from './scene.js';

export const SIM_DOOR_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/sim-door.yaml');
export const DOOR_LINKS = ['detect', 'judge', 'act', 'execute', 'mail-read'] as const;
export type DoorLink = typeof DOOR_LINKS[number];
export type BrokenAt = DoorLink | 'sim-blind' | 'none';

export interface SimDoorPolicy {
  readonly callers: readonly string[];
  readonly incidentDomain: string; readonly rotatedFiles: number;
  readonly tickMin: number; readonly minTicks: number; readonly maxTicks: number; readonly mailMax: number; readonly mailBodyMax: number;
  readonly sceneDir: string; readonly ledgerPath: string; readonly bodyMax: number; readonly defaultSeverity: string;
  readonly lockRetryMs: number; readonly lockMaxTries: number;
  readonly classes: ReadonlyArray<{ readonly cls: string; readonly heads: readonly string[] }>;
  readonly expectByClass: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

export function parseSimDoorPolicy(text: string): SimDoorPolicy {
  const d = parseYaml(text) as Record<string, any> | null;
  const fail = (k: string): never => { throw new Error(`sim-door policy: ${k} is required`); };
  const num = (v: unknown, k: string): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(k));
  const str = (v: unknown, k: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(k));
  if (!d || d.schema !== 1) fail('schema: 1');
  const callers = Array.isArray(d!.callers) && d!.callers.length ? d!.callers.map((x: unknown) => String(x).toUpperCase()) : fail('callers');
  const classes = Object.entries((d!.classes ?? {}) as Record<string, unknown>).map(([cls, heads]) => ({ cls, heads: Array.isArray(heads) ? heads.map(String) : fail(`classes.${cls}`) }));
  const p: SimDoorPolicy = {
    callers, incidentDomain: str(d!.incident?.domain, 'incident.domain'), rotatedFiles: num(d!.incident?.rotated_files, 'incident.rotated_files'),
    tickMin: num(d!.scene?.tick_min, 'scene.tick_min'), minTicks: num(d!.scene?.min_ticks, 'scene.min_ticks'), maxTicks: num(d!.scene?.max_ticks, 'scene.max_ticks'),
    mailMax: num(d!.scene?.mail_max, 'scene.mail_max'), mailBodyMax: num(d!.scene?.mail_body_max, 'scene.mail_body_max'), sceneDir: str(d!.scene?.dir, 'scene.dir'),
    ledgerPath: str(d!.ledger?.path, 'ledger.path'), bodyMax: num(d!.ledger?.body_max, 'ledger.body_max'), defaultSeverity: str(d!.ledger?.default_severity, 'ledger.default_severity'),
    lockRetryMs: num(d!.ledger?.lock_retry_ms, 'ledger.lock_retry_ms'), lockMaxTries: num(d!.ledger?.lock_max_tries, 'ledger.lock_max_tries'),
    classes,
    expectByClass: Object.fromEntries(Object.entries((d!.expect_by_class ?? {}) as Record<string, unknown>).map(([k, v]) => [k, Array.isArray(v) ? v.map(x => (x && typeof x === 'object' ? x as Record<string, unknown> : fail(`expect_by_class.${k}`))) : fail(`expect_by_class.${k}`)])),
  };
  if (p.minTicks > p.maxTicks) fail('scene.min_ticks ≤ scene.max_ticks');
  return p;
}
export const loadSimDoorPolicy = (path = SIM_DOOR_POLICY_FILE): SimDoorPolicy => parseSimDoorPolicy(readFileSync(path, 'utf8'));

// ── sources (read-only) ─────────────────────────────────────────────────────────────────────────────────────────
export interface DoorSource {
  readonly type: 'incident' | 'fh';
  readonly id: string; readonly at: string; readonly owner: string | null; readonly slaMin: number | null;
  readonly subject: string; readonly severity: string | null; readonly measures: Readonly<Record<string, number>>;
  /** the fh row id an incident's diagnose row answers (observe), when one exists */
  readonly parent: string | null;
  readonly file: string;
}

/** The incident ledger files, newest first: <domain>.jsonl then .1 … .N (rotation keeps the open cases in the older files). */
export function incidentFiles(stateRoot: string, p: SimDoorPolicy): string[] {
  const base = join(stateRoot, 'cases', `${p.incidentDomain}.jsonl`);
  return [base, ...Array.from({ length: p.rotatedFiles }, (_, i) => `${base}.${i + 1}`)].filter(f => existsSync(f));
}

const numericOf = (o: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  return out;
};

/** One incident by its exact key, folded across the rotated files and the current one in write order (oldest .N → current): an
 *  episode opened in `.1` whose notes continue in the current file keeps its owner · SLA · first time (review r1). */
export function findIncident(stateRoot: string, key: string, p: SimDoorPolicy): DoorSource | null {
  const needle = JSON.stringify(key);
  let first: Record<string, any> | null = null; let firstFile = ''; const meta: Record<string, unknown> = {};
  for (const file of [...incidentFiles(stateRoot, p)].reverse()) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes(needle)) continue;
      let r: Record<string, any>;
      try { r = JSON.parse(line) as Record<string, any>; } catch { continue; }
      if (r.id !== key) continue;
      // the latest episode's opening row (a non-note `detected`) · else the first row seen (a rotated tail holds only notes)
      if (r.state === 'detected' && !r.note) { first = r; firstFile = file; for (const k of Object.keys(meta)) delete meta[k]; }
      else if (!first) { first = r; firstFile = file; }
      Object.assign(meta, r.meta ?? {});
    }
  }
  if (!first) return null;
  return { type: 'incident', id: key, at: String(first.at), owner: typeof first.owner === 'string' ? first.owner : (typeof meta.holder === 'string' ? meta.holder : null),
    slaMin: typeof first.slaMin === 'number' ? first.slaMin : null, subject: String(first.subject ?? first.why ?? key), severity: typeof meta.severity === 'string' ? meta.severity : null,
    measures: numericOf(meta), parent: null, file: firstFile };
}

export interface FhRow { readonly v: number; readonly id: string; readonly at: string; readonly kind: string; readonly from: string; readonly to?: string; readonly class: string; readonly subject: string;
  readonly severity: string; readonly owner?: string; readonly due?: string; readonly metric?: { name: string; value: number | null; target?: number | null; unit?: string };
  readonly parent?: string; readonly verdict?: 'pass' | 'fail' | 'pending'; readonly body: string; readonly refs?: readonly string[] }

export function readFh(stateRoot: string, p: SimDoorPolicy): FhRow[] {
  const f = join(stateRoot, p.ledgerPath);
  if (!existsSync(f)) return [];
  const out: FhRow[] = [];
  for (const line of readFileSync(f, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as FhRow); } catch { /* a torn line is skipped */ } }
  return out;
}

export function findFh(stateRoot: string, id: string, p: SimDoorPolicy): DoorSource | null {
  const r = readFh(stateRoot, p).find(x => x.id === id);
  if (!r) return null;
  const measures: Record<string, number> = {};
  if (r.metric && typeof r.metric.value === 'number') measures[r.metric.name] = r.metric.value;
  return { type: 'fh', id: r.id, at: r.at, owner: r.owner ?? r.to ?? null, slaMin: null, subject: r.subject, severity: r.severity, measures,
    parent: r.kind === 'observe' ? r.id : r.parent ?? null, file: join(stateRoot, p.ledgerPath) };
}

// ── owner → agent id ───────────────────────────────────────────────────────────────────────────────────────────
/** agent.yaml identity.address (or voices) → loop agent id under <repo>/graphs/loop-agents · null = the owner has no loop body. */
export function agentOfAddress(address: string, repoRoot = REPO_ROOT): string | null {
  const root = join(repoRoot, 'graphs', 'loop-agents');
  const want = address.toUpperCase();
  for (const id of readdirSync(root).sort()) {
    const f = join(root, id, 'agent.yaml');
    if (id.startsWith('_') || !existsSync(f)) continue;
    try {
      const d = parseYaml(readFileSync(f, 'utf8')) as { identity?: { address?: string; voices?: string[] } } | null;
      const a = String(d?.identity?.address ?? '').toUpperCase();
      if (a === want || (d?.identity?.voices ?? []).map(v => String(v).toUpperCase()).includes(want)) return id;
    } catch { /* an unreadable agent is skipped */ }
  }
  return null;
}
const addressOfAgent = (agent: string, repoRoot = REPO_ROOT): string => {
  try {
    const d = parseYaml(readFileSync(join(repoRoot, 'graphs', 'loop-agents', agent, 'agent.yaml'), 'utf8')) as { identity?: { address?: string } } | null;
    return String(d?.identity?.address ?? agent).toUpperCase();
  } catch { return agent.toUpperCase(); }
};

// ── scene synthesis (SIM-DOOR §2) ──────────────────────────────────────────────────────────────────────────────
export type MailReader = (address: string, fromIso: string, toIso: string, max: number) => SceneMail[];

const sha8 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 8);
export const sceneIdOf = (source: Pick<DoorSource, 'id'>): string => {
  const fam = (source.id.split(/[:@]/u)[0] ?? 'X').toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'X';
  return `INC-${/^[A-Z]/u.test(fam) ? fam : `X${fam}`}-${sha8(source.id).toUpperCase()}`;
};

/** The rows every synthesized scene carries — they never count as incident-specific (review r4). */
export const COMMON_EXPECT_ROWS: readonly Record<string, unknown>[] = [{ kind: 'acted' }, { kind: 'acted', row: 'seen' }, { kind: 'alarm', alarm: 'silence', none: true }];
const canonRow = (r: Record<string, unknown>): string => JSON.stringify(Object.keys(r).sort().map(k => [k, r[k]]));

export function synthesizeScene(source: DoorSource, agent: string, p: SimDoorPolicy, opts: { repoRoot?: string; mail?: MailReader | null; expect?: readonly Record<string, unknown>[] } = {}): { text: string; scene: ElanSimScene; mailCount: number; mailError: string | null } {
  const address = addressOfAgent(agent, opts.repoRoot);
  const ticksN = Math.min(p.maxTicks, Math.max(p.minTicks, Math.ceil((source.slaMin ?? p.tickMin * p.minTicks) / p.tickMin)));
  const t0 = Date.parse(source.at);
  const endIso = new Date(t0 + ticksN * p.tickMin * 60_000).toISOString();
  // a store that cannot be read is «unobserved», never an empty inbox (review r1): the error rides the door block and blocks a pass
  let mail: SceneMail[] = []; let mailError: string | null = opts.mail ? null : 'no mail reader';
  try { mail = (opts.mail?.(address, source.at, endIso, p.mailMax) ?? []).slice(0, p.mailMax).map(m => ({ ...m, body: m.body.slice(0, p.mailBodyMax) })); }
  catch (e) { mail = []; mailError = `mail store unreadable: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`; }
  const ticks = Array.from({ length: ticksN }, (_, i) => ({
    wake: true,
    measures: i === 0 ? { ...source.measures } : {},
    ...(i === 0 ? { situation: `${source.subject}`.slice(0, 300) } : {}),
    brain: [],
    ...(i === 0 && mail.length ? { mail } : {}),
  }));
  const expect: Record<string, unknown>[] = [{ kind: 'acted' }];   // ① the owner acts on the red (SIM-DOOR §2)
  if (mail.length) expect.push({ kind: 'acted', row: 'seen' });   // mail-read: the owner reads what reached its address
  expect.push({ kind: 'alarm', alarm: 'silence', none: true });   // ③ no N-tick silence while the KPI is red
  // the incident-specific rows (review r1·r2: «any act» is not «this red fixed»): the class's rows in sim-door.yaml expect_by_class ⊕
  // the caller's --expect rows (the prescription says what fixed means) — saved in the immutable scene, so the verify meets THEM
  // review r4: a row equal to a common row proves nothing about THIS incident — a --expect copy is refused, a policy copy does not count
  const cls = classOf(source.id, p);
  const common = new Set(COMMON_EXPECT_ROWS.map(canonRow));
  const dup = (opts.expect ?? []).find(e => common.has(canonRow(e)));
  if (dup) throw new Error(`--expect ${JSON.stringify(dup)}: a common row (acted · seen · no silence) — say what «fixed» means for THIS incident (row · to · …)`);
  const specific = [...(p.expectByClass[cls] ?? []), ...(opts.expect ?? [])].filter(e => !common.has(canonRow(e)));
  for (const e of specific) expect.push({ ...e });
  const raw = {
    schema: 'elan-sim-scene@1', id: sceneIdOf(source), title: `[${source.type}] ${source.id}`.slice(0, 200), agent,
    // mail_unobserved rides the scene itself (a fix patch re-serializes the YAML — a comment would be lost) · the runner warns and ignores it
    // incident_expect = how many rows say what «fixed» means for THIS incident (0 = only the common rows → a verify can never read pass)
    assumptions: { seed: 1, clock: new Date(t0).toISOString(), llm: 'stub', incident_expect: specific.length, ...(mailError ? { mail_unobserved: mailError } : {}) }, tick_min: p.tickMin, ticks, expect,
  };
  const text = `# 합성 장면 — eln sim elan --from-incident ${source.id} (sim-door · ${source.file})\n${stringifyYaml(raw)}`;
  const parsed = parseElanSimScene(text, raw.id);
  if (!parsed.scene) throw new Error(`synthesized scene refused: ${parsed.errors.join(' · ')}`);
  return { text, scene: parsed.scene, mailCount: mail.length, mailError };
}

/** A fix patch (YAML · partial scene): `overlay` is appended to the scene's overlay (replace list ⊕ merge) · `ticks[i]` merges by
 *  index (measures · mail · context …) · `expect` is never patched (the fix must meet the same table). */
export function applyFix(sceneText: string, patchText: string): string {
  const s = parseYaml(sceneText) as Record<string, any>;
  const f = (parseYaml(patchText) ?? {}) as Record<string, any>;
  for (const k of Object.keys(f)) if (!['overlay', 'ticks'].includes(k)) throw new Error(`fix patch: only overlay · ticks (not ${k})`);
  if (f.overlay) {
    const o = (s.overlay ??= {}) as Record<string, any>;
    if (f.overlay.replace) o.replace = [...(o.replace ?? []), ...f.overlay.replace];
    if (f.overlay.merge) o.merge = { ...(o.merge ?? {}), ...f.overlay.merge };
  }
  if (Array.isArray(f.ticks)) f.ticks.forEach((t: Record<string, any> | null, i: number) => {
    if (!t || !s.ticks?.[i]) return;
    for (const [k, v] of Object.entries(t)) s.ticks[i][k] = v && typeof v === 'object' && !Array.isArray(v) && s.ticks[i][k] && typeof s.ticks[i][k] === 'object' ? { ...s.ticks[i][k], ...v } : v;
  });
  return stringifyYaml(s);
}

// ── the door block (SIM-DOOR §3) ───────────────────────────────────────────────────────────────────────────────
export interface DoorChainLink { readonly link: DoorLink; readonly ok: boolean | null; readonly why?: string }
export interface DoorBlock {
  readonly v: 1; readonly mode: 'diagnose' | 'verify';
  readonly source: { readonly type: DoorSource['type'] | 'scene'; readonly id: string; readonly at: string | null };
  readonly owner: string | null; readonly agent: string | null; readonly expectedBy: string;
  readonly chain: readonly DoorChainLink[]; readonly brokenAt: BrokenAt; readonly why: string | null;
  readonly sceneFile: string | null; readonly receiptId: string | null;
  /** the immutable saved-scene name <INC-…>.<sha8> — the arg of the mail door ref sim:verify:<name> */
  readonly sceneName: string | null;
  /** the link the diagnosis found broken (verify: read from the saved scene) — a verify is GREEN only when THIS link is ok now */
  readonly diagnosed: BrokenAt | null;
  /** verify: incident-specific expect rows in the scene · 0 = «pending» (no row says what fixed means — never a pass) */
  readonly incidentExpect?: number;
}

/** Pure: the five links read off one receipt. */
export function chainOf(receipt: ElanSimReceipt | null, mailCount: number, detected: boolean, mailError: string | null = null): { chain: DoorChainLink[]; brokenAt: BrokenAt; why: string | null } {
  if (!receipt || receipt.verdict === 'unsupported' || receipt.verdict === 'error') {
    const why = receipt ? `${receipt.verdict}: ${receipt.reason ?? '—'}` : 'no loop agent for the owner';
    return { chain: DOOR_LINKS.map(link => ({ link, ok: link === 'detect' ? detected : null })), brokenAt: 'sim-blind', why: why.slice(0, 300) };
  }
  const events = receipt.ticks.flatMap(t => t.events);
  const kpiRead = receipt.ticks.some(t => t.kpi.value !== null);
  const acts = events.filter(e => e.kind === 'acted' && e.row !== 'seen').length;
  const moved = events.filter(e => ['acted', 'mail', 'card', 'no-action-refused'].includes(e.kind) && e.row !== 'seen').length;
  const seen = events.filter(e => e.kind === 'acted' && e.row === 'seen').length;
  const chain: DoorChainLink[] = [
    { link: 'detect', ok: detected, ...(detected ? {} : { why: 'source not found' }) },
    { link: 'judge', ok: kpiRead, ...(kpiRead ? {} : { why: `KPI 모름 — ${receipt.ticks[0]?.kpi.name ?? '?'} 를 읽지 못했다` }) },
    { link: 'act', ok: moved > 0, ...(moved > 0 ? {} : { why: `틱 ${receipt.ticks.length} 동안 행동·우편·카드 0` }) },
    { link: 'execute', ok: moved > 0 ? acts > 0 : null, ...(moved > 0 && acts === 0 ? { why: '행동 대신 우편·카드만' } : {}) },
    mailError ? { link: 'mail-read', ok: false, why: `미관측 — ${mailError}` }
      : { link: 'mail-read', ok: mailCount ? seen > 0 : null, ...(mailCount && !seen ? { why: `우편 ${mailCount} 통 중 읽음 0` } : {}) },
  ];
  const first = chain.find(c => c.ok === false);
  return { chain, brokenAt: first ? first.link : 'none', why: first?.why ?? null };
}

export const receiptIdOf = (r: Pick<ElanSimReceipt, 'scene' | 'digest'>): string => `sim:${r.scene}:${r.digest.slice(0, 8)}`;

// ── the joint ledger (SCHEMA v1 · append-only · idempotent id) ─────────────────────────────────────────────────
export interface FhPost { readonly kind: 'diagnose' | 'verify'; readonly from: string; readonly cls: string; readonly subject: string; readonly severity: string; readonly owner?: string | null;
  readonly parent?: string | null; readonly verdict?: 'pass' | 'fail' | 'pending'; readonly body: string; readonly refs: readonly string[]; readonly metric?: FhRow['metric'] }

/** Append one row · same id twice = no write (returns the existing id). The ONE writer of this door. */
export function postFh(stateRoot: string, row: FhPost, now: Date, p: SimDoorPolicy): { id: string; written: boolean } {
  const atMin = now.toISOString().slice(0, 16);
  const id = `fh:${row.kind}:${row.subject}:${atMin}`;
  const full: FhRow = { v: 1, id, at: now.toISOString(), kind: row.kind, from: row.from, class: row.cls, subject: row.subject, severity: row.severity,
    ...(row.owner ? { owner: row.owner } : {}), ...(row.parent ? { parent: row.parent } : {}), ...(row.verdict ? { verdict: row.verdict } : {}),
    ...(row.metric ? { metric: row.metric } : {}), body: row.body.slice(0, p.bodyMax), refs: row.refs };
  const f = join(stateRoot, p.ledgerPath);
  mkdirSync(dirname(f), { recursive: true });
  // check ⊕ append under one lock (review r1: COS and the council posting the same minute must leave one row) — the lock file sits
  // beside the ledger (<ledger>.lock · SCHEMA v1 «쓰기 직렬화 경계») — the joint-ledger kit (appendFedHealthRow · #45910) takes the same lock
  const release = acquireLockSync(`${f}.lock`, { breakDeadHolder: true, retryBusyMs: p.lockRetryMs, maxTries: p.lockMaxTries });
  try {
    if (readFh(stateRoot, p).some(r => r.id === id)) return { id, written: false };
    appendFileSync(f, `${JSON.stringify(full)}\n`);
    return { id, written: true };
  } finally { release(); }
}

export const classOf = (key: string, p: SimDoorPolicy): string => p.classes.find(c => c.heads.some(h => key.startsWith(h)))?.cls ?? 'other';

// ── the two modes ──────────────────────────────────────────────────────────────────────────────────────────────
export interface DoorOptions {
  readonly stateRoot: string;
  readonly repoRoot?: string;
  readonly policy?: SimDoorPolicy;
  readonly mail?: MailReader | null;
  /** where the synthesized scene is saved (default <stateRoot>/<policy scene.dir>) */
  readonly saveDir?: string;
  /** write the diagnose / verify row (--post) as this caller */
  readonly postAs?: string | null;
  /** diagnose: incident-specific expect rows (the prescription's «fixed means …» · --expect <file>) */
  readonly expect?: readonly Record<string, unknown>[];
  readonly now?: Date;
}
export interface DoorResult { readonly receipt: ElanSimReceipt | null; readonly door: DoorBlock; readonly posted: { id: string; written: boolean } | null }

const callerOk = (p: SimDoorPolicy, by: string | null | undefined): void => {
  if (by && !p.callers.includes(by.toUpperCase())) throw new Error(`--by ${by}: not a sim-door caller (${p.callers.join(' · ')})`);
};

/** Diagnose: source → scene (saved) → run → door block (⊕ one diagnose row with --post). `agent` = id or `auto` (owner → agent). */
export async function diagnoseFromSource(agentArg: string, ref: string, o: DoorOptions): Promise<DoorResult> {
  const p = o.policy ?? loadSimDoorPolicy(join(o.repoRoot ?? REPO_ROOT, 'graphs/policies/sim-door.yaml'));
  callerOk(p, o.postAs);
  const source = ref.startsWith('fh:') ? findFh(o.stateRoot, ref, p) : findIncident(o.stateRoot, ref, p);
  if (!source) throw new Error(`${ref}: not found in ${ref.startsWith('fh:') ? p.ledgerPath : `cases/${p.incidentDomain}.jsonl(.1…${p.rotatedFiles})`}`);
  const agent = agentArg === 'auto' ? (source.owner ? agentOfAddress(source.owner, o.repoRoot) : null) : agentArg;
  let receipt: ElanSimReceipt | null = null; let sceneFile: string | null = null; let mailCount = 0; let mailError: string | null = null;
  if (agent) {
    const syn = synthesizeScene(source, agent, p, { repoRoot: o.repoRoot, mail: o.mail ?? null, expect: o.expect });
    mailCount = syn.mailCount; mailError = syn.mailError;
    const dir = o.saveDir ?? join(o.stateRoot, p.sceneDir);
    mkdirSync(dir, { recursive: true });
    // one immutable file per diagnosis (review r1): <scene id>.<text sha8>.yaml — a re-diagnosis never rewrites the scene an earlier
    // diagnose row (and its prescription) points at · the same text twice is the same file
    sceneFile = join(dir, `${syn.scene.id}.${sha8(syn.text)}.yaml`);
    if (!existsSync(sceneFile)) writeFileSync(sceneFile, syn.text, { flag: 'wx' });
    receipt = await runElanSimScene(syn.scene, o.repoRoot ? { repoRoot: o.repoRoot } : {});
    // the diagnosed link beside the scene (<scene>.diagnosed · write-once) — a verify must see THIS link ok, not just any GREEN
    const side = sceneFile.replace(/\.yaml$/u, '.diagnosed');
    if (!existsSync(side)) writeFileSync(side, `${chainOf(receipt, syn.mailCount, true, syn.mailError).brokenAt}\n`, { flag: 'wx' });
  }
  const c = chainOf(receipt, mailCount, true, mailError);
  const why = agent ? c.why : `owner ${source.owner ?? '?'} has no loop agent (graphs/loop-agents/*/agent.yaml identity.address)`;
  const door: DoorBlock = { v: 1, mode: 'diagnose', source: { type: source.type, id: source.id, at: source.at }, owner: source.owner, agent,
    expectedBy: `liaison-map actors.${source.owner ?? '?'} ⊕ sim-door expect(acted · seen · no silence)`, chain: c.chain, brokenAt: c.brokenAt, why,
    sceneFile, receiptId: receipt ? receiptIdOf(receipt) : null, sceneName: sceneFile ? sceneFile.split('/').pop()!.replace(/\.yaml$/u, '') : null, diagnosed: c.brokenAt };
  let posted: DoorResult['posted'] = null;
  if (o.postAs) {
    posted = postFh(o.stateRoot, {
      kind: 'diagnose', from: o.postAs.toUpperCase(), cls: c.brokenAt === 'sim-blind' && !agent ? 'diagnosis-misjudge' : classOf(source.id, p), subject: source.id,
      severity: source.severity ?? p.defaultSeverity, owner: source.owner, parent: source.parent,
      body: `끊긴 곳 ${door.brokenAt}${why ? ` — ${why}` : ''} · ${agent ?? '엘란 없음'} · 기대 ${receipt ? `${receipt.totals.expectPass}/${receipt.expect.length}` : '—'}`,
      refs: [...(door.receiptId ? [door.receiptId] : []), ...(sceneFile ? [sceneFile] : []), `${source.type}:${source.id}`],
    }, o.now ?? new Date(), p);
  }
  return { receipt, door, posted };
}

/** The saved scene a verify ref names, and the fh row the verify answers (review r1: the exact chain, never «latest of a subject»):
 *  - a prescribe row → its `parent` diagnose row (or, when the parent is an observe row, the latest diagnose row with that parent)
 *  - a diagnose row → itself
 *  - a scene id (INC-…) / scene file → the diagnose row whose refs name that file; the verify answers the latest prescribe row
 *    whose parent is that diagnose row (else the diagnose row itself) — a mail-door verify keeps its parent too. */
export function resolveVerify(ref: string, o: Pick<DoorOptions, 'stateRoot' | 'saveDir'>, p: SimDoorPolicy): { file: string; parent: string | null; owner: string | null; subject: string; severity: string; cls: string } | null {
  const dir = o.saveDir ?? join(o.stateRoot, p.sceneDir);
  const rows = readFh(o.stateRoot, p);
  const sceneOf = (r: FhRow): string | null => (r.refs ?? []).find(x => x.endsWith('.yaml') && existsSync(x)) ?? null;
  const answer = (diag: FhRow | null, file: string, target: FhRow | null) => ({
    file, parent: target?.id ?? diag?.id ?? null, owner: target?.owner ?? diag?.owner ?? null, subject: target?.subject ?? diag?.subject ?? file.split('/').pop()!.replace(/\.yaml$/u, ''),
    severity: target?.severity ?? diag?.severity ?? p.defaultSeverity, cls: target?.class ?? diag?.class ?? 'other' });
  // the prescription a scene-named verify answers: the ONE prescribe row on that diagnosis · two or more = ambiguous → refused
  // (review r3: a scene name cannot pick among prescriptions — name the prescription row instead)
  const latestRx = (diag: FhRow): FhRow | null => {
    const rx = rows.filter(r => r.kind === 'prescribe' && r.parent === diag.id);
    if (rx.length > 1) throw new Error(`${diag.id}: ${rx.length} prescriptions answer this diagnosis — verify by the prescription id (${rx.map(r => r.id).join(' · ')})`);
    return rx[0] ?? null;
  };
  // a scene file, or the exact saved-scene name <INC-…>.<sha8> (what the mail door carries · one immutable file = one diagnosis) ·
  // a bare INC-… id names a file only when exactly one diagnosis saved it (review r2: never «the latest of a subject»)
  let file: string | null = null;
  if (ref.endsWith('.yaml') && existsSync(ref)) file = ref;
  else if (/^INC-[A-Z0-9-]+\.[0-9a-f]{8}$/u.test(ref) && existsSync(join(dir, `${ref}.yaml`))) file = join(dir, `${ref}.yaml`);
  else if (/^INC-[A-Z0-9-]+$/u.test(ref) && existsSync(dir)) {
    const hits = readdirSync(dir).filter(f => f.startsWith(`${ref}.`) && f.endsWith('.yaml')).map(f => join(dir, f));
    if (hits.length > 1) throw new Error(`${ref}: ${hits.length} diagnoses saved this scene id — name one (${hits.map(h => h.split('/').pop()!.replace(/\.yaml$/u, '')).join(' · ')})`);
    file = hits[0] ?? null;
  }
  if (file) {
    // review r4: the same scene text re-diagnosed reuses one file — never pick «the latest diagnose row» that points at it: the ONE
    // prescription on any of those diagnoses decides · no prescription ⊕ two or more diagnoses = ambiguous → refused
    const diags = rows.filter(r => r.kind === 'diagnose' && (r.refs ?? []).includes(file!));
    const ids = new Set(diags.map(r => r.id));
    const rxs = rows.filter(r => r.kind === 'prescribe' && r.parent && ids.has(r.parent));
    if (rxs.length > 1) throw new Error(`${ref}: ${rxs.length} prescriptions answer the diagnoses of this scene — verify by the prescription id (${rxs.map(r => r.id).join(' · ')})`);
    if (rxs.length === 1) return answer(diags.find(r => r.id === rxs[0]!.parent) ?? null, file, rxs[0]!);
    if (diags.length > 1) throw new Error(`${ref}: ${diags.length} diagnose rows point at this scene — verify by the diagnose row id (${diags.map(r => r.id).join(' · ')})`);
    return answer(diags[0] ?? null, file, null);
  }
  const row = rows.find(r => r.id === ref);
  if (!row) return null;
  let diag: FhRow | null = null;
  if (row.kind === 'diagnose') diag = row;
  else if (row.parent) {
    const parent = rows.find(r => r.id === row.parent) ?? null;
    if (parent?.kind === 'diagnose') diag = parent;
    else {
      // review r4: an observe parent — the diagnosis the prescriber could have read (at ≤ the prescription) · two or more = ambiguous
      const cands = rows.filter(r => r.kind === 'diagnose' && r.parent === row.parent && Date.parse(r.at) <= Date.parse(row.at));
      if (cands.length > 1) throw new Error(`${ref}: ${cands.length} diagnoses of ${row.parent} precede this prescription — point its parent at one diagnose row (${cands.map(r => r.id).join(' · ')})`);
      diag = cands[0] ?? null;
    }
  }
  const f = diag ? sceneOf(diag) : null;
  if (!f) return null;
  return answer(diag, f, row.kind === 'diagnose' ? latestRx(row) : row);
}

/** Verify: the SAME saved scene (⊕ an optional fix patch) on `repoRoot` → pass / fail (⊕ one verify row with --post). */
export async function verifyScene(agentArg: string, ref: string, o: DoorOptions & { fix?: string | null }): Promise<DoorResult> {
  const p = o.policy ?? loadSimDoorPolicy(join(o.repoRoot ?? REPO_ROOT, 'graphs/policies/sim-door.yaml'));
  callerOk(p, o.postAs);
  const v = resolveVerify(ref, o, p);
  if (!v) throw new Error(`${ref}: no saved scene (scene id · scene file · diagnose/prescribe fh row with a scene ref)`);
  // review r4: a verify row always answers a row on the ledger — a scene diagnosed without --post has no parent to answer
  if (o.postAs && !v.parent) throw new Error(`${ref}: no diagnose row on ${p.ledgerPath} points at this scene — diagnose with --post first (a verify row never posts without its parent)`);
  let text = readFileSync(v.file, 'utf8');
  if (o.fix) text = applyFix(text, readFileSync(o.fix, 'utf8'));
  const parsed = parseElanSimScene(text, v.file.split('/').pop() ?? v.file);
  if (!parsed.scene) throw new Error(`saved scene refused: ${parsed.errors.join(' · ')}`);
  const scene = parsed.scene;
  if (agentArg !== 'auto' && agentArg !== scene.agent) throw new Error(`scene agent ${scene.agent} ≠ ${agentArg}`);
  const receipt = await runElanSimScene(scene, o.repoRoot ? { repoRoot: o.repoRoot } : {});
  const mailCount = scene.ticks.reduce((n, t) => n + (t.mail?.length ?? 0), 0);
  const asm = (parseYaml(text) as { assumptions?: { mail_unobserved?: unknown; incident_expect?: unknown } } | null)?.assumptions;
  const un = asm?.mail_unobserved;
  const mailError = typeof un === 'string' && un ? un : null;
  const incidentExpect = typeof asm?.incident_expect === 'number' ? asm.incident_expect : 0;
  const c = chainOf(receipt, mailCount, true, mailError);
  const side = v.file.replace(/\.yaml$/u, '.diagnosed');
  const diagnosed = existsSync(side) ? readFileSync(side, 'utf8').trim() as BrokenAt : null;
  const door: DoorBlock = { v: 1, mode: 'verify', source: { type: 'scene', id: scene.id, at: scene.start }, owner: v.owner, agent: scene.agent,
    expectedBy: 'the diagnose scene expect table (unchanged)', chain: c.chain, brokenAt: c.brokenAt, why: c.why, sceneFile: v.file, receiptId: receiptIdOf(receipt),
    sceneName: v.file.split('/').pop()!.replace(/\.yaml$/u, ''), diagnosed, incidentExpect };
  let posted: DoorResult['posted'] = null;
  if (o.postAs) {
    const verdict = doorVerdict({ receipt, door });
    posted = postFh(o.stateRoot, {
      kind: 'verify', from: o.postAs.toUpperCase(), cls: v.cls, subject: v.subject, severity: v.severity, owner: v.owner, parent: v.parent, verdict: verdict === 'no-receipt' ? 'fail' : verdict,
      body: `Simulation verification ${verdict.toUpperCase()} — ${scene.id} · expectations ${receipt.totals.expectPass}/${receipt.expect.length}${c.why ? ` · ${c.why}` : ''}${o.fix ? ' · repair patch applied' : ''}`,
      refs: [door.receiptId!, v.file], metric: { name: 'expectPass', value: receipt.totals.expectPass, target: receipt.expect.length },
    }, o.now ?? new Date(), p);
  }
  return { receipt, door, posted };
}

/** GREEN = every expect row of the diagnosis scene passes AND no link of the chain is broken (review r1: an unrelated act must not
 *  read GREEN while the diagnosed link — judge · execute · mail-read — stays broken). */
export function verifyPassed(receipt: ElanSimReceipt | null, door: Pick<DoorBlock, 'mode' | 'brokenAt' | 'chain' | 'diagnosed' | 'incidentExpect'>): boolean {
  if (receipt?.verdict !== 'pass' || door.brokenAt !== 'none') return false;
  // review r3: the common rows (any act · seen · no silence) never prove THIS red fixed — a scene with no incident-specific row is pending
  if (door.mode === 'verify' && !(door.incidentExpect && door.incidentExpect > 0)) return false;
  // the diagnosed link itself must now read ok (not merely «not false» — a link that went unobserved is not a fix)
  if (door.diagnosed && door.diagnosed !== 'none' && door.diagnosed !== 'sim-blind') return door.chain.find(c => c.link === door.diagnosed)?.ok === true;
  return true;
}

/** 0 = diagnose receipt out (any brokenAt) or verify pass · 1 = verify fail · 2 = sim-blind on verify / infra. */
export function doorExitCode(r: DoorResult): 0 | 1 | 2 {
  if (r.door.mode === 'diagnose') return 0;
  if (r.door.brokenAt === 'sim-blind') return 2;
  return verifyPassed(r.receipt, r.door) ? 0 : 1;
}

export function doorVerdict({ receipt, door }: Pick<DoorResult, 'receipt' | 'door'>): 'pass' | 'fail' | 'pending' | 'no-receipt' {
  if (!receipt) return 'no-receipt';
  if (door.mode === 'diagnose') return receipt.verdict === 'pass' ? 'pass' : 'fail';
  if (verifyPassed(receipt, door)) return 'pass';
  if (receipt.verdict === 'pass' && door.brokenAt === 'none' && !door.incidentExpect) return 'pending';
  return 'fail';
}

export function renderDoor(r: DoorResult): string {
  const d = r.door;
  const links = d.chain.map(c => `${c.link}${c.ok === null ? '·' : c.ok ? '✓' : '✗'}`).join(' → ');
  return [
    `${d.mode === 'diagnose' ? 'Diagnose' : 'Verify'} ${d.source.type}:${d.source.id} · owner ${d.owner ?? '?'} · agent ${d.agent ?? '—'} · ${doorVerdict(r)}`,
    `  Chain ${links} · broken at ${d.brokenAt}${d.why ? ` — ${d.why}` : ''}`,
    `  Scene ${d.sceneFile ?? '—'} · receipt ${d.receiptId ?? '—'}${r.posted ? ` · ledger ${r.posted.id}${r.posted.written ? '' : ' (already recorded)'}` : ''}`,
  ].join('\n');
}
