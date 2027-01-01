// STATE-CONVERGE — the shared sub kind `state-converge` (대표 12-01 09:5x «수호자는 원격 머신 전체의 새너타이징을 책임» ·
// 10:1x «yaml 내에서 해결 · 플러그인 내의 정의로써» · 10:2x «행동권은 굉장히 넓게 · 거부 목록 방식»).
//
// S: a loop agent's hands were its agent.yaml `actions:` — a fixed list of ports written in TS. Anything outside it went up as
//    a card (GUARDIAN: three remote-host requests 12-01 #255109·#255136·#255157 → «허용 명령 밖 → OP»). Remote hosts drifted
//    (msb1 pinned ELANOUS_CODEX_ACCOUNT=third · minim5 without ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1 · els plist without COLORTERM ·
//    minih without an els server) and only a person noticed.
// C: every new «this should be so on every host» was a code change, and the right to act was an allow-list nobody could widen
//    without a PR.
// Q: how does any loop agent plugin declare a desired state, how to see it and how to converge it — in YAML only — with a wide
//    right to act and a narrow, explicit deny list (money · security · irreversible)?
// A: this kind. A sub declares `kind: state-converge` and a `state_converge:` block that names two files inside its plugin dir:
//    the desired state (`spec:` — targets · items {on · sense · expect · fix · gate · restart · applies · notify}) and the
//    rights profile (`rights:` — default allow ⊕ deny {money · security · irreversible} regexes ⊕ who decides each). The
//    engine below knows only a generic vocabulary:
//      sense  file-env (an `export VAR=…` line in a file) · launchctl-env · plist-key · file-exists · run (argv → stdout /
//             a line count / exit 0) · dirs (the top-level dirs of a root outside an allow list, touched within window_h →
//             0 | «N: names» — the names ride the drift card; a dir is never auto-moved: live work stays put)
//      when   {sense · expect} — the item applies to a target only while it holds (not applicable ≠ drift)
//      expect equals · absent · present · contains · at_least · equals_on {target · sense} (the same reading on another target)
//      fix    file-env (set / unset — old lines commented, never deleted) · launchctl-env (setenv / unsetenv) · plist-key (set /
//             unset) · run (any argv · on the target or on self · backup files declared · revert argv recorded)
//    Every fix is checked against the deny list first (a hit = one card to that category's decider, never run), backs up what
//    it touches on the target (file copy · previous value), writes one ledger line (revertConvergeEntry undoes it), and is
//    verified by a re-sense. A restart is a fix behind a gate (a sense ⊕ expect — e.g. the maintenance window); a closed gate
//    defers it (no card · next spawn). A target that does not answer is an incident (its own detector), never «drift».
//    New desired state = one YAML item. Code change = 0.
//
// 세 얼굴: 관측 = the senses (one bounded python3 program per op · ssh BatchMode for a remote target) ⊕ the KPI line /
//          판단 근거 = the plugin's spec ⊕ rights files (the only place a value, a path, a command or a deny rule lives) /
//          수복과 인계 = fix → backup ⊕ ledger ⊕ re-sense · deny / no fix / fix failed → one card per item per window to the
//          rights profile's decider · the detector ladder (kit/case-ledger) through the host's ladder port.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { parse } from 'yaml';
import { hostLayoutHomeDirs } from '../../worker/host-layout.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import type { CheckObs } from './resource-check.js';

// ── vocabulary ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const SENSE_KINDS = ['file-env', 'launchctl-env', 'plist-key', 'file-exists', 'run', 'dirs'] as const;
export const FIX_KINDS = ['file-env', 'launchctl-env', 'plist-key', 'run'] as const;
export const DENY_CATEGORIES = ['money', 'security', 'irreversible'] as const;
export type SenseKind = typeof SENSE_KINDS[number];
export type FixKind = typeof FIX_KINDS[number];
export type DenyCategory = typeof DENY_CATEGORIES[number];

export interface Sense { readonly kind: SenseKind; readonly file?: string; readonly var?: string; readonly key?: string; readonly argv?: readonly string[]; readonly count?: string; readonly read?: 'stdout' | 'ok' | 'count';
  /** dirs: top-level directories outside `allow`; when present, `window_h` restricts by mtime, otherwise all ages are scanned → 0 | «N: names» */
  readonly root?: string; readonly allow?: readonly string[]; readonly window_h?: number; readonly protected_registry?: string;
  readonly fingerprints?: readonly { readonly file?: string; readonly argv?: readonly string[]; readonly guard_file?: string; readonly contains: string }[]; readonly live_cwd_argv?: readonly string[];
  readonly owner_argv?: readonly string[]; readonly unowned_to?: string;
  readonly salvage_dir?: string; readonly salvage_probe_argv?: readonly string[]; readonly salvage_argv?: readonly string[];
  readonly quarantine_dir?: string; readonly quarantine_after_h?: number; readonly quarantine_argv?: readonly string[]; readonly quarantine_revert_argv?: readonly string[];
  readonly delete_after_h?: number; readonly delete_argv?: readonly string[]; readonly delete_approval_ref?: string; readonly delete_approval_title?: string }
export interface Expect { readonly equals?: string | number | boolean; readonly absent?: boolean; readonly present?: boolean; readonly contains?: string; readonly atLeast?: number; readonly equalsOn?: { readonly target: string; readonly sense: Sense } }
export interface Fix {
  readonly kind: FixKind; readonly file?: string; readonly var?: string; readonly key?: string; readonly value?: string; readonly unset?: boolean;
  readonly argv?: readonly string[]; readonly on?: 'target' | 'self'; readonly backup?: readonly string[]; readonly revert?: readonly string[];
}
export interface Gate { readonly sense: Sense; readonly expect: Expect }
export interface Item {
  readonly id: string; readonly on: 'all' | 'self' | 'remote' | readonly string[]; readonly why: string;
  readonly sense: Sense; readonly expect: Expect; readonly fix: Fix | null; readonly gate: Gate | null;
  /** the item applies to this target only while this holds (e.g. the plist exists) — false = not applicable, never drift */
  readonly when: Gate | null;
  /** `next-restart`: the fix lands on disk now, the running service picks it up at its next restart (no restart here) */
  readonly applies: 'now' | 'next-restart';
  /** a restart behind its own gate (maintenance window / turn boundary) — closed gate = deferred, never forced */
  readonly restart: { readonly fix: Fix; readonly gate: Gate | null } | null;
  /** who hears about a landed fix (e.g. the rail owner for a pending restart) — one mail per target per day */
  readonly notify: { readonly to: string; readonly body: string } | null;
}
/** `re` stays a string (the compiled agent is JSON — agent.lkg.json) · matched case-insensitively. */
export interface DenyRule { readonly category: DenyCategory; readonly re: string; readonly why: string }
export interface RightsProfile { readonly allows: readonly string[]; readonly deny: readonly DenyRule[]; readonly decider: Readonly<Record<DenyCategory, string>> }
export interface ConvergeSpec {
  readonly action: string; readonly cardAction: string;
  /** who gets an in-policy card (no fix declared · fix failed) — a denied change goes to its category's decider */
  readonly cardTo: string;
  readonly targets: { readonly self: string | null; readonly ledger: string | null; readonly hosts: readonly string[] };
  readonly ledger: string; readonly probeTimeoutSec: number; readonly selfItemTimeoutSec: number; readonly retryMin: number; readonly cardEveryH: number;
  readonly items: readonly Item[]; readonly rights: RightsProfile;
}

// ── parse (lint) ─────────────────────────────────────────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

function readPluginFile(dir: string, ref: string, at: string, errors: string[]): unknown {
  const n = normalize(ref);
  if (!ref || isAbsolute(ref) || n.startsWith('..')) { errors.push(`${at}: ${ref || '—'} must be a file inside the plugin dir`); return null; }
  const p = join(dir, n);
  if (!existsSync(p)) { errors.push(`${at}: ${ref} not found in the plugin dir`); return null; }
  try { return parse(readFileSync(p, 'utf8')); } catch (e) { errors.push(`${at}: ${ref} is not YAML (${String(e).slice(0, 80)})`); return null; }
}

function oneOf<K extends string>(raw: unknown, kinds: readonly K[], at: string, errors: string[]): { kind: K; o: Record<string, unknown> } | null {
  if (!isObj(raw)) { errors.push(`${at} must be a mapping {<kind>: {…}}`); return null; }
  const keys = Object.keys(raw);
  if (keys.length !== 1 || !kinds.includes(keys[0] as K)) { errors.push(`${at}: exactly one of ${kinds.join(' · ')} (got ${keys.join(',') || '—'})`); return null; }
  const o = raw[keys[0]!]; return { kind: keys[0] as K, o: isObj(o) ? o : {} };
}
const argvOf = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(x => String(x)) : undefined);

function parseSense(raw: unknown, at: string, errors: string[]): Sense | null {
  const k = oneOf(raw, SENSE_KINDS, at, errors); if (!k) return null;
  const o = k.o; const need = (f: string) => { if (!s(o[f]) && !Array.isArray(o[f])) errors.push(`${at}.${k.kind}.${f} is required`); };
  if (k.kind === 'file-env') { need('file'); need('var'); }
  if (k.kind === 'launchctl-env') need('var');
  if (k.kind === 'plist-key') { need('file'); need('key'); }
  if (k.kind === 'file-exists') need('file');
  if (k.kind === 'run') { if (!argvOf(o.argv)?.length) errors.push(`${at}.run.argv (a list) is required`); if (o.count !== undefined) { try { new RegExp(s(o.count)); } catch { errors.push(`${at}.run.count is not a regex`); } } }
  if (k.kind === 'dirs') {   // HOST-DIR-POLICY-YAML — 허용 뿌리 밖 새 디렉터리(폴더·심볼릭 아닌 것만) 0
    if (!Array.isArray(o.allow) || !o.allow.length || !o.allow.every(x => typeof x === 'string' && s(x))) errors.push(`${at}.dirs.allow (a list of allowed top-level names) is required`);
    if (o.allow_from !== undefined && o.allow_from !== 'host_layout') errors.push(`${at}.dirs.allow_from must be host_layout`);
    if (o.allow_from === 'host_layout' && s(o.root) && s(o.root) !== '~') errors.push(`${at}.dirs.allow_from host_layout requires root ~`);
    if (o.window_h !== undefined && (typeof o.window_h !== 'number' || !(o.window_h > 0))) errors.push(`${at}.dirs.window_h (hours, > 0) must be positive when provided`);
    if (o.protected_registry !== undefined && (typeof o.protected_registry !== 'string' || !s(o.protected_registry))) errors.push(`${at}.dirs.protected_registry must be a non-empty path`);
    if (o.live_cwd_argv !== undefined && (!Array.isArray(o.live_cwd_argv) || !o.live_cwd_argv.length || !o.live_cwd_argv.every(x => typeof x === 'string' && !!x))) errors.push(`${at}.dirs.live_cwd_argv must be a non-empty argv`);
    if (o.owner_argv !== undefined && (!Array.isArray(o.owner_argv) || !o.owner_argv.every(x => typeof x === 'string' && !!x) || !o.owner_argv.includes('{dir}') || !s(o.unowned_to))) errors.push(`${at}.dirs.owner_argv needs {dir} and unowned_to`);
    if (o.salvage_dir !== undefined && (!s(o.salvage_dir) || !Array.isArray(o.salvage_probe_argv) || !o.salvage_probe_argv.every(x => typeof x === 'string' && !!x) || !o.salvage_probe_argv.includes('{dir}') || !Array.isArray(o.salvage_argv) || !o.salvage_argv.every(x => typeof x === 'string' && !!x) || !o.salvage_argv.includes('{dir}') || !o.salvage_argv.includes('{bundle}'))) errors.push(`${at}.dirs.salvage needs a directory and probe/bundle argv`);
    if (o.quarantine_dir !== undefined && (!s(o.quarantine_dir) || !s(o.salvage_dir) || !o.owner_argv || typeof o.quarantine_after_h !== 'number' || o.quarantine_after_h <= 0 || ![o.quarantine_argv, o.quarantine_revert_argv].every(a => Array.isArray(a) && a.every(x => typeof x === 'string' && !!x) && a.includes('{dir}') && a.includes('{quarantine}')))) errors.push(`${at}.dirs.quarantine needs salvage, owner, delay and reversible argv`);
    if (o.delete_after_h !== undefined && (!o.quarantine_dir || typeof o.delete_after_h !== 'number' || o.delete_after_h <= 0 || !s(o.delete_approval_ref) || !s(o.delete_approval_title) || !Array.isArray(o.delete_argv) || !o.delete_argv.every(x => typeof x === 'string' && !!x) || !o.delete_argv.includes('{quarantine}'))) errors.push(`${at}.dirs.delete needs quarantine, delay, approval and argv`);
    if (o.fingerprints !== undefined && (!Array.isArray(o.fingerprints) || !o.fingerprints.length || !o.fingerprints.every(x => isObj(x) && typeof x.contains === 'string' && !!x.contains && ((typeof x.file === 'string' && !!x.file && !isAbsolute(x.file) && !normalize(x.file).startsWith('..') && x.argv === undefined) || (x.file === undefined && typeof x.guard_file === 'string' && !!x.guard_file && !isAbsolute(x.guard_file) && !normalize(x.guard_file).startsWith('..') && Array.isArray(x.argv) && x.argv.length > 0 && x.argv.every((a: unknown) => typeof a === 'string' && !!a) && x.argv.includes('{dir}')))))) errors.push(`${at}.dirs.fingerprints must be non-empty relative file/contains or argv/contains pairs`);
  }
  const read = o.count !== undefined ? 'count' : o.read === 'ok' ? 'ok' : 'stdout';
  const allow = (Array.isArray(o.allow) ? o.allow : []).map(x => s(x)).filter(Boolean);
  if (k.kind === 'dirs' && o.allow_from === 'host_layout') allow.push(...hostLayoutHomeDirs());
  return { kind: k.kind, ...(s(o.file) ? { file: s(o.file) } : {}), ...(s(o.var) ? { var: s(o.var) } : {}), ...(s(o.key) ? { key: s(o.key) } : {}),
    ...(argvOf(o.argv) ? { argv: argvOf(o.argv)! } : {}), ...(o.count !== undefined ? { count: s(o.count) } : {}), ...(k.kind === 'run' ? { read } : {}),
    ...(k.kind === 'dirs' ? { root: s(o.root) || '~', allow: [...new Set(allow)], ...(typeof o.window_h === 'number' ? { window_h: o.window_h } : {}), ...(s(o.protected_registry) ? { protected_registry: s(o.protected_registry) } : {}), ...(Array.isArray(o.fingerprints) ? { fingerprints: o.fingerprints.filter(isObj).map(x => ({ ...(s(x.file) ? { file: s(x.file) } : {}), ...(argvOf(x.argv) ? { argv: argvOf(x.argv)! } : {}), ...(s(x.guard_file) ? { guard_file: s(x.guard_file) } : {}), contains: s(x.contains) })) } : {}), ...(argvOf(o.live_cwd_argv) ? { live_cwd_argv: argvOf(o.live_cwd_argv)! } : {}), ...(argvOf(o.owner_argv) ? { owner_argv: argvOf(o.owner_argv)!, unowned_to: s(o.unowned_to) } : {}), ...(s(o.salvage_dir) ? { salvage_dir: s(o.salvage_dir), salvage_probe_argv: argvOf(o.salvage_probe_argv), salvage_argv: argvOf(o.salvage_argv) } : {}), ...(s(o.quarantine_dir) ? { quarantine_dir: s(o.quarantine_dir), quarantine_after_h: o.quarantine_after_h as number, quarantine_argv: argvOf(o.quarantine_argv), quarantine_revert_argv: argvOf(o.quarantine_revert_argv) } : {}), ...(typeof o.delete_after_h === 'number' ? { delete_after_h: o.delete_after_h, delete_argv: argvOf(o.delete_argv), delete_approval_ref: s(o.delete_approval_ref), delete_approval_title: s(o.delete_approval_title) } : {}) } : {}) };
}
function parseExpect(raw: unknown, at: string, errors: string[]): Expect | null {
  if (!isObj(raw)) { errors.push(`${at} (equals · absent · present · contains · at_least · equals_on) is required`); return null; }
  const e: { -readonly [K in keyof Expect]: Expect[K] } = {};
  if (raw.equals !== undefined) e.equals = raw.equals as string | number | boolean;
  if (raw.absent === true) e.absent = true;
  if (raw.present === true) e.present = true;
  if (raw.contains !== undefined) e.contains = s(raw.contains);
  if (typeof raw.at_least === 'number') e.atLeast = raw.at_least;
  if (isObj(raw.equals_on)) { const sn = parseSense(raw.equals_on.sense, `${at}.equals_on.sense`, errors); if (sn) e.equalsOn = { target: s(raw.equals_on.target) || 'self', sense: sn }; }
  if (Object.keys(e).length !== 1) errors.push(`${at}: exactly one expectation (got ${Object.keys(raw).join(',') || '—'})`);
  return e;
}
function parseFix(raw: unknown, at: string, errors: string[]): Fix | null {
  const k = oneOf(raw, FIX_KINDS, at, errors); if (!k) return null;
  const o = k.o; const unset = o.unset === true;
  if (k.kind !== 'run' && !unset && o.value === undefined) errors.push(`${at}.${k.kind}: value or unset: true is required`);
  if ((k.kind === 'file-env' || k.kind === 'plist-key') && !s(o.file)) errors.push(`${at}.${k.kind}.file is required`);
  if ((k.kind === 'file-env' || k.kind === 'launchctl-env') && !s(o.var)) errors.push(`${at}.${k.kind}.var is required`);
  if (k.kind === 'plist-key' && !s(o.key)) errors.push(`${at}.plist-key.key is required`);
  if (k.kind === 'run' && !argvOf(o.argv)?.length) errors.push(`${at}.run.argv (a list) is required`);
  const on = o.on === 'self' ? 'self' as const : 'target' as const;
  return { kind: k.kind, ...(s(o.file) ? { file: s(o.file) } : {}), ...(s(o.var) ? { var: s(o.var) } : {}), ...(s(o.key) ? { key: s(o.key) } : {}),
    ...(o.value !== undefined ? { value: String(o.value) } : {}), ...(unset ? { unset } : {}), ...(argvOf(o.argv) ? { argv: argvOf(o.argv)! } : {}),
    on, ...(argvOf(o.backup) ? { backup: argvOf(o.backup)! } : {}), ...(argvOf(o.revert) ? { revert: argvOf(o.revert)! } : {}) };
}
function parseGate(raw: unknown, at: string, errors: string[]): Gate | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) { errors.push(`${at} must be {sense · expect}`); return null; }
  const sn = parseSense(raw.sense, `${at}.sense`, errors); const ex = parseExpect(raw.expect, `${at}.expect`, errors);
  return sn && ex ? { sense: sn, expect: ex } : null;
}

export function parseRights(raw: unknown, at: string, errors: string[]): RightsProfile {
  const r = isObj(raw) ? raw : {};
  if (!isObj(raw)) errors.push(`${at} must be a mapping (default · allows · deny)`);
  if (r.default !== undefined && r.default !== 'allow') errors.push(`${at}.default must be allow (deny-list profile · \u{1F451} 12-01 10:2x)`);
  const deny: DenyRule[] = []; const decider = { money: 'OP', security: 'OP', irreversible: 'OP' } as Record<DenyCategory, string>;
  const d = isObj(r.deny) ? r.deny : {};
  for (const c of DENY_CATEGORIES) {
    const block = d[c];
    if (!isObj(block)) { errors.push(`${at}.deny.${c} {to · rules} is required (the narrow list that goes to a person)`); continue; }
    decider[c] = s(block.to) || 'OP';
    const rules = Array.isArray(block.rules) ? block.rules : [];
    if (!rules.length) errors.push(`${at}.deny.${c}.rules needs at least one rule`);
    rules.forEach((x, i) => {
      const o: Record<string, unknown> = isObj(x) ? x : { re: x };
      try { new RegExp(s(o.re), 'iu'); if (!s(o.re)) throw new Error('empty'); deny.push({ category: c, re: s(o.re), why: s(o.why) || s(o.re) }); }
      catch { errors.push(`${at}.deny.${c}.rules[${i}]: ${s(o.re)} is not a regex`); }
    });
  }
  for (const k of Object.keys(d)) if (!(DENY_CATEGORIES as readonly string[]).includes(k)) errors.push(`${at}.deny.${k}: only ${DENY_CATEGORIES.join(' · ')} (everything else is allowed)`);
  return { allows: (Array.isArray(r.allows) ? r.allows : []).map(x => s(x)), deny, decider };
}

/** Lint ⊕ compile a `state_converge:` block (spec ⊕ rights files inside the plugin dir). */
export function parseStateConverge(raw: unknown, dir: string, num: (v: unknown, at: string) => number | null, own: { actions: readonly string[]; detectors: readonly string[] }, at: string): { spec: ConvergeSpec | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { spec: null, errors: [`${at} must be a mapping {spec · rights · action · card_action}`] };
  const action = s(raw.action); const cardAction = s(raw.card_action);
  for (const [k, a] of [['action', action], ['card_action', cardAction]] as const) if (!own.actions.includes(a)) errors.push(`${at}.${k} ${a || '—'} is not one of this sub's actions (${own.actions.join(', ') || '—'})`);
  for (const d of ['baseline-drift', 'baseline-probe']) if (!own.detectors.includes(d)) errors.push(`${at}: the sub needs detector ${d} (state-converge reconciles drift and probe cases)`);
  const specRaw = typeof raw.spec === 'string' ? readPluginFile(dir, raw.spec, `${at}.spec`, errors) : raw.spec;
  const rightsRaw = typeof raw.rights === 'string' ? readPluginFile(dir, raw.rights, `${at}.rights`, errors) : raw.rights;
  const rights = parseRights(isObj(rightsRaw) && isObj(rightsRaw.rights) ? rightsRaw.rights : rightsRaw, `${at}.rights`, errors);
  const sp = isObj(specRaw) ? specRaw : {};
  if (!isObj(specRaw)) errors.push(`${at}.spec must be a mapping (inline) or a YAML file in the plugin dir`);
  const t = isObj(sp.targets) ? sp.targets : {};
  const targets = { self: t.self === false ? null : (s(t.self) || 'self'), ledger: s(t.ledger) || null, hosts: (Array.isArray(t.hosts) ? t.hosts : []).map(x => s(x)).filter(Boolean) };
  if (targets.ledger && targets.ledger !== 'els-hosts') errors.push(`${at}.spec.targets.ledger: only els-hosts (the federation host ledger)`);
  const ledger = s(sp.ledger); if (!ledger) errors.push(`${at}.spec.ledger (where every change is written) is required`);
  const items: Item[] = [];
  (Array.isArray(sp.items) ? sp.items : []).forEach((x, i) => {
    const o = isObj(x) ? x : {}; const iat = `${at}.spec.items[${i}]`;
    const id = s(o.id); if (!ID.test(id)) { errors.push(`${iat}.id is required (${ID})`); return; }
    if (items.some(y => y.id === id)) errors.push(`${iat}: duplicate item ${id}`);
    const sense = parseSense(o.sense, `${iat}.sense`, errors); const expect = parseExpect(o.expect, `${iat}.expect`, errors);
    const fix = o.fix === undefined || o.fix === null ? null : parseFix(o.fix, `${iat}.fix`, errors);
    const rs = isObj(o.restart) ? o.restart : null;
    const restartFix = rs ? parseFix(rs.fix, `${iat}.restart.fix`, errors) : null;
    const on = Array.isArray(o.on) ? o.on.map(y => s(y)) : o.on === 'self' || o.on === 'remote' ? o.on : 'all';
    const notify = isObj(o.notify) ? { to: s(o.notify.to), body: s(o.notify.body) } : null;
    if (notify && (!notify.to || !notify.body)) errors.push(`${iat}.notify needs to and body`);
    // a declared fix the rights profile denies is a plugin that lies about its hands — refused at lint (templated values are checked again at run)
    for (const f of [fix, restartFix]) if (f) { const hit = denied(rights, fixText(f, { target: '{target}' })); if (hit) errors.push(`${iat}: fix «${fixText(f, { target: '{target}' }).slice(0, 80)}» is denied by rights (${hit.category}: ${hit.why}) — that change is a person's decision`); }
    if (sense && expect) items.push({ id, on, why: s(o.why), sense, expect, fix, gate: parseGate(o.gate, `${iat}.gate`, errors), when: parseGate(o.when, `${iat}.when`, errors),
      applies: o.applies === 'next-restart' ? 'next-restart' : 'now', restart: restartFix ? { fix: restartFix, gate: parseGate(rs!.gate, `${iat}.restart.gate`, errors) } : null, notify });
  });
  if (!items.length) errors.push(`${at}.spec.items needs at least one item (what should be so)`);
  const n = (k: string, d: number) => (raw[k] === undefined ? d : num(raw[k], `${at}.${k}`) ?? d);
  const spec: ConvergeSpec = { action, cardAction, cardTo: s(raw.card_to) || 'OP', targets, ledger, probeTimeoutSec: n('probe_timeout_sec', 20), selfItemTimeoutSec: n('self_item_timeout_sec', 60), retryMin: n('retry_min', 30), cardEveryH: n('card_every_h', 6), items, rights };
  return { spec, errors };
}

// ── deny check (pure) ────────────────────────────────────────────────────────────────────────────────────────────────

const fillT = (v: string, ctx: Readonly<Record<string, string>>): string => v.replace(/\{([a-z]+)\}/gu, (m, k: string) => ctx[k] ?? m);
/** A sense runs on the target, so its argv gets the same {target}/{self}/{day} fill a fix does. */
const fillSense = (sn: Sense, ctx: Readonly<Record<string, string>>): Sense =>
  sn.argv ? { ...sn, argv: sn.argv.map(a => fillT(a, ctx)) } : sn;

/** The one line a fix would do — what the deny rules read (and the ledger shows). */
export function fixText(f: Fix, ctx: Readonly<Record<string, string>>): string {
  const v = f.unset ? '(unset)' : fillT(f.value ?? '', ctx);
  if (f.kind === 'file-env') return `file-env ${f.file} ${f.var}=${v}`;
  if (f.kind === 'launchctl-env') return f.unset ? `launchctl unsetenv ${f.var}` : `launchctl setenv ${f.var} ${v}`;
  if (f.kind === 'plist-key') return `plist-key ${f.file} ${f.key}=${v}`;
  return [...(f.argv ?? []), ...(f.revert ? ['#revert', ...f.revert] : [])].map(a => fillT(a, ctx)).join(' ');
}
export function denied(r: RightsProfile, text: string): DenyRule | null {
  return r.deny.find(d => { try { return new RegExp(d.re, 'iu').test(text); } catch { return true; } }) ?? null; // an unreadable rule denies (fail closed)
}

// ── the target program (python3 · one op per call · values never leave except the sensed one) ──────────────────────────

export const CONVERGE_PY = String.raw`
import json, os, sys, base64, re, shutil, subprocess, plistlib, time, hashlib, tempfile
A = json.loads(base64.b64decode(sys.argv[1] if len(sys.argv) > 1 else ARGS).decode())
X = lambda p: os.path.expanduser(p)
def env_re(var): return re.compile(r'^\s*(export\s+)?' + re.escape(var) + r'=(.*)$')
def unq(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in '"\'': v = v[1:-1]
    return v
def file_env(f, var):
    try: lines = open(X(f)).read().splitlines()
    except Exception: return None
    val = None
    for l in lines:
        m = env_re(var).match(l)
        if m: val = unq(m.group(2))
    return val
def lc_get(var):
    try:
        r = subprocess.run(['launchctl', 'getenv', var], capture_output=True, text=True, timeout=10)
        v = r.stdout.strip(); return v if v else None
    except Exception: return None
def pl_get(f, key):
    try: d = plistlib.load(open(X(f), 'rb'))
    except Exception: return None
    for k in key.split('.'):
        if not isinstance(d, dict) or k not in d: return None
        d = d[k]
    if isinstance(d, list): return ' '.join(str(x) for x in d)
    if isinstance(d, bool): return d
    return str(d)
def run_argv(argv, timeout=60):
    try:
        r = subprocess.run([X(argv[0])] + argv[1:], capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout, r.stderr
    except Exception as e: return 127, '', str(e)
def dirs_outside(sn, details=False):
    root = X(sn.get('root') or '~')
    allow = set(str(x) for x in sn.get('allow', []))
    win = float(sn['window_h']) * 3600.0 if 'window_h' in sn else None
    now = time.time(); bad = []; protected = []; live = []
    if sn.get('protected_registry'):
        registry = X(sn['protected_registry'])
        registries = [registry]
        state = os.environ.get('ELANOUS_STATE_DIR', '').strip()
        if state: registries.append(os.path.join(X(state), os.path.basename(registry)))
        for registry_path in set(registries):
            try:
                with open(registry_path) as f:
                    for line in f:
                        if not line.strip(): continue
                        row = json.loads(line)
                        path = row.get('path')
                        if not isinstance(path, str) or not path or not os.path.isabs(X(path)): return None
                        protected.append(os.path.realpath(X(path)))
            except FileNotFoundError: pass
            except Exception: return None
    if sn.get('live_cwd_argv'):
        rc, output, _ = run_argv(sn['live_cwd_argv'])
        if rc != 0 or not output.strip(): return None
        live = [line[1:] for line in output.splitlines() if line.startswith('n/')]
        if not live: return None
        live = [os.path.realpath(p) for p in live]
    try: names = os.listdir(root)
    except Exception: return None                      # unreadable root = not measured (never drift)
    for n in names:
        if n in allow or (n.startswith('.') and sn.get('fingerprints') is None): continue
        p = os.path.join(root, n)
        real = os.path.realpath(p)
        if any(q == real or q.startswith(real + os.sep) or real.startswith(q + os.sep) for q in protected): continue
        if any(q == real or q.startswith(real + os.sep) for q in live): continue
        try:
            if os.path.islink(p) or not os.path.isdir(p): continue   # files·links are not created dirs
            st = os.stat(p)
        except Exception: continue
        fingerprints = sn.get('fingerprints')
        if fingerprints is not None:
            matched = False
            for fp in fingerprints:
                if fp.get('argv'):
                    guard = os.path.join(p, fp['guard_file'])
                    if os.path.islink(guard) or not os.path.isfile(guard) or not os.path.realpath(guard).startswith(real + os.sep): continue
                    rc, output, _ = run_argv([a.replace('{dir}', p) for a in fp['argv']])
                    if rc == 0 and fp['contains'] in output: matched = True; break
                    continue
                path = os.path.realpath(os.path.join(p, fp['file']))
                if not path.startswith(real + os.sep): continue
                try:
                    with open(path, encoding='utf-8') as f:
                        if fp['contains'] in f.read(): matched = True; break
                except (OSError, UnicodeError): continue
            if not matched: continue
        if win is None or now - st.st_mtime <= win: bad.append(n)
    if details:
        rows = []
        for name in sorted(bad):
            path = os.path.join(root, name)
            rc, out, _ = run_argv([a.replace('{dir}', path) for a in sn['owner_argv']])
            owner = out.strip() if rc == 0 else ''
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}', owner): owner = sn['unowned_to']
            try:
                identity = str(os.lstat(path).st_dev) + ':' + str(os.lstat(path).st_ino)
            except OSError:
                continue
            row = {'name': name, 'owner': owner, 'identity': identity}
            if sn.get('salvage_dir'):
                rc, commits, err = run_argv([a.replace('{dir}', path) for a in sn['salvage_probe_argv']])
                if rc != 0:
                    row['salvage_error'] = 'commit probe failed'
                elif commits.strip():
                    try:
                        dest = X(sn['salvage_dir']); os.makedirs(dest, exist_ok=True)
                        key = hashlib.sha256((path + '\n' + commits).encode()).hexdigest()
                        bundle = os.path.join(dest, key + '.bundle')
                        if not os.path.exists(bundle):
                            fd, tmp = tempfile.mkstemp(dir=dest, prefix=key + '.', suffix='.tmp'); os.close(fd); os.unlink(tmp)
                            try:
                                rc, _, _ = run_argv([a.replace('{dir}', path).replace('{bundle}', tmp) for a in sn['salvage_argv']], 120)
                                if rc != 0: raise RuntimeError('bundle failed')
                                os.replace(tmp, bundle)
                            finally:
                                if os.path.exists(tmp): os.unlink(tmp)
                        row['salvage'] = bundle
                    except Exception:
                        row['salvage_error'] = 'bundle failed'
            rows.append(row)
        return rows
    return len(bad) if not bad else str(len(bad)) + ': ' + ', '.join(sorted(bad))
def sense(sn):
    k = sn['kind']
    if k == 'file-env': return file_env(sn['file'], sn['var'])
    if k == 'launchctl-env': return lc_get(sn['var'])
    if k == 'plist-key': return pl_get(sn['file'], sn['key'])
    if k == 'file-exists': return os.path.exists(X(sn['file']))
    if k == 'dirs': return dirs_outside(sn)
    if k == 'run':
        rc, out, _ = run_argv(sn['argv'])
        if sn.get('read') == 'ok': return rc == 0
        if rc != 0: return None
        if sn.get('read') == 'count': return len([l for l in out.splitlines() if re.search(sn['count'], l)])
        return out.strip().splitlines()[-1] if out.strip() else ''
    return None
def backup(path, stamp):
    p = X(path)
    if not os.path.exists(p): return None
    b = p + '.converge-bak.' + stamp; shutil.copy2(p, b); return b
def fix(f, stamp, tag):
    k = f['kind']; out = {'backup': [], 'prev': None, 'created': False}
    if k == 'file-env':
        p = X(f['file']); b = backup(f['file'], stamp)
        if b: out['backup'].append([p, b])
        else: out['created'] = p
        lines = open(p).read().splitlines() if os.path.exists(p) else []
        new = [('# [converge ' + tag + '] ' + l) if env_re(f['var']).match(l) else l for l in lines]
        if not f.get('unset'): new.append('export ' + f['var'] + '=' + f['value'])
        os.makedirs(os.path.dirname(p) or '.', exist_ok=True)
        open(p, 'w').write('\n'.join(new) + '\n')
    elif k == 'launchctl-env':
        out['prev'] = lc_get(f['var'])
        a = ['launchctl', 'unsetenv', f['var']] if f.get('unset') else ['launchctl', 'setenv', f['var'], f['value']]
        r = subprocess.run(a, capture_output=True, text=True, timeout=10)
        if r.returncode != 0: out['error'] = (r.stderr or r.stdout).strip()[:160]
    elif k == 'plist-key':
        p = X(f['file']); b = backup(f['file'], stamp)
        if not b: out['error'] = 'plist missing: ' + f['file']; return out
        out['backup'].append([p, b])
        d = plistlib.load(open(p, 'rb')); cur = d; ks = f['key'].split('.')
        for k2 in ks[:-1]: cur = cur.setdefault(k2, {})
        if f.get('unset'): cur.pop(ks[-1], None)
        else: cur[ks[-1]] = f['value']
        plistlib.dump(d, open(p, 'wb'))
    elif k == 'run':
        for path in f.get('backup', []):
            b = backup(path, stamp)
            if b: out['backup'].append([X(path), b])
        rc, o, e = run_argv(f['argv'], 120)
        out_lines = [l for l in (o or '').splitlines() if l.strip()]
        err_lines = [l for l in (e or '').splitlines() if l.strip()]
        last_out = out_lines[-1] if out_lines else ''
        last = last_out if last_out.startswith('{') else (err_lines[-1] if err_lines else last_out)
        out['rc'] = rc; out['line'] = last[:200]
        if last_out.startswith('{'):
            try:
                parsed = json.loads(last_out)
                if isinstance(parsed, dict):
                    if isinstance(parsed.get('missingRight'), str) and parsed['missingRight']: out['missing_right'] = parsed['missingRight'][:200]
                    if parsed.get('pinned') is True: out['pinned'] = True
            except Exception:
                pass
        if rc != 0: out['error'] = 'rc=' + str(rc) + ' ' + out['line']
    return out
def revert(e):
    if e.get('quarantine_origin'):
        if os.path.lexists(e['quarantine_origin']) or not os.path.isdir(e.get('quarantine_destination', '')) or os.path.islink(e['quarantine_destination']):
            return {'reverted': False}
    for p, b in e.get('backup', []): shutil.copy2(b, p)
    if e.get('created') and os.path.exists(e['created']): os.remove(e['created'])
    if e.get('kind') == 'launchctl-env':
        a = ['launchctl', 'setenv', e['var'], e['prev']] if e.get('prev') is not None else ['launchctl', 'unsetenv', e['var']]
        subprocess.run(a, capture_output=True, text=True, timeout=10)
    if e.get('kind') == 'run' and e.get('revert'):
        rc, _, _ = run_argv(e['revert'], 120)
        if rc != 0: return {'reverted': False}
    return {'reverted': True}
def quarantine(sn, name, owner, identity):
    if not isinstance(name, str) or name in ('', '.', '..') or os.path.basename(name) != name: return {'error': 'invalid name'}
    rows = dirs_outside(sn, True)
    row = next((r for r in rows or [] if r['name'] == name and r['owner'] == owner and r['identity'] == identity), None)
    if not row or row.get('salvage_error'): return {'error': 'directory no longer eligible or salvage failed'}
    origin = os.path.abspath(os.path.join(X(sn['root']), name))
    destroot = os.path.abspath(X(sn['quarantine_dir']))
    if destroot == origin or destroot.startswith(origin + os.sep): return {'error': 'quarantine inside source'}
    os.makedirs(destroot, exist_ok=True)
    dest = os.path.join(destroot, hashlib.sha256(origin.encode()).hexdigest())
    if os.path.lexists(dest): return {'error': 'quarantine destination exists'}
    fill = lambda argv: [a.replace('{dir}', origin).replace('{quarantine}', dest) for a in argv]
    rc, _, err = run_argv(fill(sn['quarantine_argv']), 120)
    if rc != 0: return {'error': 'quarantine failed: ' + err[:120]}
    st = os.lstat(dest)
    return {'origin': origin, 'destination': dest, 'identity': str(st.st_dev) + ':' + str(st.st_ino), 'revert': fill(sn['quarantine_revert_argv'])}
def quarantine_delete(sn, origin, dest, identity, delete):
    root = os.path.abspath(X(sn['quarantine_dir']))
    expected = os.path.join(root, hashlib.sha256(origin.encode()).hexdigest())
    if dest != expected or os.path.islink(root) or os.path.realpath(os.path.dirname(dest)) != os.path.realpath(root) or os.path.islink(dest) or not os.path.isdir(dest): return {'eligible': False}
    st = os.lstat(dest)
    if str(st.st_dev) + ':' + str(st.st_ino) != identity: return {'eligible': False}
    rc, output, _ = run_argv(sn['live_cwd_argv'])
    live = [os.path.realpath(line[1:]) for line in output.splitlines() if line.startswith('n/')]
    realdest = os.path.realpath(dest)
    if rc != 0 or not live or any(p == realdest or p.startswith(realdest + os.sep) for p in live): return {'eligible': False}
    if not delete: return {'eligible': True}
    rc, _, _ = run_argv([a.replace('{quarantine}', dest) for a in sn['delete_argv']], 120)
    return {'eligible': True, 'deleted': rc == 0 and not os.path.lexists(dest)}
op = A['op']
if op == 'hello': r = {'ok': True}
elif op == 'sense': r = {'value': sense(A['sense'])}
elif op == 'dirs_details': r = {'value': dirs_outside(A['sense'], True)}
elif op == 'quarantine': r = quarantine(A['sense'], A['name'], A['owner'], A['identity'])
elif op == 'quarantine_delete': r = quarantine_delete(A['sense'], A['origin'], A['destination'], A['identity'], A.get('delete', False))
elif op == 'senses': r = {'values': [sense(x) for x in A['senses']]}
elif op == 'fix': r = fix(A['fix'], A['stamp'], A['tag'])
elif op == 'revert': r = revert(A['entry'])
else: r = {'error': 'unknown op'}
print(json.dumps(r))
`;
/** One op program for a target: the args ride inside the program text (base64 — no shell quoting over ssh). */
export function convergeProgram(args: unknown): string {
  return `ARGS = '${Buffer.from(JSON.stringify(args)).toString('base64')}'\n${CONVERGE_PY}`;
}

// ── engine ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConvergeTarget { readonly id: string; readonly self: boolean }
export interface ConvergePorts {
  readonly at: string; readonly nowMs: number;
  /** template roots for the ledger path ({stateRoot}) */
  readonly stateRoot: string;
  /** the federation host ledger (els-hosts) · absent = only self and the listed hosts */
  ledgerHosts?(): string[];
  /** self's real host name (resource facts — the HQ host) · absent or null = the spec's `targets.self` label */
  selfHost?(): string | null;
  /** run one op program on a target — stdout, or null when the target does not answer (ssh down · timeout) */
  exec(target: ConvergeTarget, program: string, timeoutSec: number): string | null;
  readonly sent: Readonly<Record<string, string>>;
  mark(key: string, at: string): void;
  post(key: string, to: string, body: string): number | null;
  ladder?(detector: string, obs: readonly CheckObs[], o: { complete: boolean; ownCard: boolean }): void;
  /** ledger append (default: the file) */
  appendLedger?(path: string, line: string): void;
  /** Decision storage for quarantine approval (default: the local decision ledger). */
  readonly quarantineDecisions?: Pick<DecisionLedger, 'list' | 'raise'>;
}
export type ItemStatus = 'ok' | 'converged' | 'pending-restart' | 'deferred' | 'denied' | 'no-fix' | 'fix-failed' | 'retry-wait' | 'not-measured';
export interface ItemResult { readonly target: string; readonly item: string; readonly status: ItemStatus; readonly before: unknown; readonly after: unknown; readonly why: string }
export interface ConvergeReport { readonly targets: number; readonly unreachable: readonly string[]; readonly results: readonly ItemResult[]; readonly kpi: { readonly value: string; readonly ok: boolean | null }; readonly actions: readonly string[] }
export interface LedgerEntry {
  readonly at: string; readonly target: string; readonly item: string; readonly kind: FixKind; readonly text: string;
  readonly backup: ReadonlyArray<readonly [string, string]>; readonly prev: string | null; readonly created: string | false;
  readonly var?: string; readonly revert?: readonly string[]; readonly quarantine_origin?: string; readonly quarantine_destination?: string; readonly quarantine_identity?: string; readonly ok: boolean; readonly line: string; readonly applies: 'now' | 'next-restart';
}

const show = (v: unknown): string => (v === null || v === undefined ? '∅' : String(v));
export function expectHolds(e: Expect, v: unknown, other?: unknown): boolean {
  if (e.absent) return v === null || v === undefined || v === '';
  if (e.present) return v !== null && v !== undefined && v !== '' && v !== false;
  if (e.equals !== undefined) return v !== null && v !== undefined && String(v) === String(e.equals);
  if (e.contains !== undefined) return typeof v === 'string' && v.includes(e.contains);
  if (e.atLeast !== undefined) return typeof v === 'number' && v >= e.atLeast;
  if (e.equalsOn) return v !== null && v !== undefined && other !== null && other !== undefined && String(v) === String(other);
  return false;
}
const applies = (it: Item, t: ConvergeTarget): boolean =>
  it.on === 'all' || (it.on === 'self' && t.self) || (it.on === 'remote' && !t.self) || (Array.isArray(it.on) && it.on.includes(t.id));

export function resolveTargets(spec: ConvergeSpec, ports: Pick<ConvergePorts, 'ledgerHosts' | 'selfHost'>): ConvergeTarget[] {
  const out: ConvergeTarget[] = [];
  if (spec.targets.self) {
    let named: string | null = null;
    try { named = ports.selfHost?.() ?? null; } catch { named = null; }
    out.push({ id: named || spec.targets.self, self: true });
  }
  const hosts = [...spec.targets.hosts, ...(spec.targets.ledger ? (() => { try { return ports.ledgerHosts?.() ?? []; } catch { return []; } })() : [])];
  for (const h of hosts) if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(h) && !out.some(x => x.id === h)) out.push({ id: h, self: false });
  return out;
}

export function runStateConverge(spec: ConvergeSpec, ports: ConvergePorts): ConvergeReport {
  const actions: string[] = []; const results: ItemResult[] = []; const unreachable: string[] = [];
  const targets = resolveTargets(spec, ports);
  const self = targets.find(t => t.self) ?? { id: 'self', self: true };
  const day = ports.at.slice(0, 10); const stamp = ports.at.replace(/[^0-9]/gu, '').slice(0, 14);
  const ledgerPath = spec.ledger.replace('{stateRoot}', ports.stateRoot);
  const call = (t: ConvergeTarget, args: unknown, sec = t.self ? spec.selfItemTimeoutSec : spec.probeTimeoutSec): Record<string, unknown> | null => {
    let out: string | null; try { out = ports.exec(t, convergeProgram(args), sec); } catch { out = null; }
    if (out === null) return null;
    try { const j = JSON.parse(out.trim().split('\n').pop() ?? ''); return isObj(j) ? j : null; } catch { return null; }
  };
  const sense = (t: ConvergeTarget, sn: Sense) => { const r = call(t, { op: 'sense', sense: sn }); return r ? { value: r.value ?? null } : null; };
  const writeLedger = (e: LedgerEntry) => { const line = JSON.stringify(e); if (ports.appendLedger) ports.appendLedger(ledgerPath, line); else { mkdirSync(dirname(ledgerPath), { recursive: true }); appendFileSync(ledgerPath, `${line}\n`); } };
  const card = (key: string, to: string, body: string): boolean => {
    const last = ports.sent[`card:${key}`]; if (last && ports.nowMs - Date.parse(last) < spec.cardEveryH * 3_600_000) return true;
    if (ports.post(`state-converge:${key}:${day}`, to, body) === null) return false;
    ports.mark(`card:${key}`, ports.at); actions.push(`card ${key} → ${to}`); return true;
  };
  const cardOnce = (key: string, to: string, body: string): boolean => {
    if (ports.sent[`card:${key}`]) return true;
    if (ports.post(`state-converge:${key}:${day}`, to, body) === null) return false;
    ports.mark(`card:${key}`, ports.at); actions.push(`card ${key} → ${to}`); return true;
  };
  const ctxOf = (t: ConvergeTarget): Record<string, string> => ({ target: t.id, self: self.id, day });
  let quarantineLedger: LedgerEntry[] = [];
  try { if (existsSync(ledgerPath)) quarantineLedger = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as LedgerEntry); } catch { quarantineLedger = []; }
  const purgeQuarantine = (t: ConvergeTarget, it: Item) => {
    const sn = it.sense;
    if (!sn.delete_after_h || !sn.delete_approval_ref || !sn.delete_approval_title) return;
    for (const entry of quarantineLedger) {
      if (!entry.ok || entry.line !== 'quarantined' || entry.target !== t.id || entry.item !== it.id || !entry.quarantine_origin || !entry.quarantine_destination || !entry.quarantine_identity || !Number.isFinite(Date.parse(entry.at)) || ports.nowMs - Date.parse(entry.at) < sn.delete_after_h * 3_600_000) continue;
      const args = { op: 'quarantine_delete', sense: fillSense(sn, ctxOf(t)), origin: entry.quarantine_origin, destination: entry.quarantine_destination, identity: entry.quarantine_identity };
      if (call(t, args)?.eligible !== true) continue;
      try {
        const ledger = ports.quarantineDecisions ?? new DecisionLedger({ stateDir: ports.stateRoot });
        const cards = ledger.list({ status: 'all' }).filter(e => e.refs?.includes(sn.delete_approval_ref!));
        const decision = cards.find(e => e.decidedBy?.kind === 'human' && typeof e.choice === 'string');
        if (!decision && cards.length === 0) {
          ledger.raise({ title: sn.delete_approval_title, category: 'irreversible', scqa: { s: `Quarantine retention expired for ${entry.quarantine_origin}`, c: 'The first quarantine deletion requires human approval.' }, options: [{ key: 'a', label: 'Approve', consequence: 'Delete expired quarantined directories now and on subsequent sweeps' }, { key: 'b', label: 'Decline', consequence: 'Keep quarantined directories', refuses: true }], recommendation: { skipped: true, reason: 'Human decision required' }, raisedBy: { agent: 'guardian' }, refs: [sn.delete_approval_ref] });
          actions.push(`crown card ${sn.delete_approval_ref}`);
        }
        if (decision?.choice !== 'a') continue;
        if (call(t, { ...args, delete: true })?.deleted === true) {
          writeLedger({ at: ports.at, target: t.id, item: it.id, kind: 'run', text: `delete ${entry.quarantine_destination} (origin ${entry.quarantine_origin})`, backup: [], prev: null, created: false, ok: true, line: 'quarantine deleted', applies: 'now' });
          actions.push(`delete ${t.id}:${entry.quarantine_destination}`);
        }
      } catch { actions.push(`quarantine approval unavailable ${t.id}:${it.id}`); }
    }
  };
  const doFix = (t: ConvergeTarget, it: Item, f: Fix, kindTag: string): { ok: boolean; line: string; missingRight?: string; pinned?: boolean } => {
    const ctx = ctxOf(t);
    const fx: Fix = { ...f, ...(f.value !== undefined ? { value: fillT(f.value, ctx) } : {}), ...(f.argv ? { argv: f.argv.map(a => fillT(a, ctx)) } : {}), ...(f.revert ? { revert: f.revert.map(a => fillT(a, ctx)) } : {}) };
    const where = f.on === 'self' ? self : t;
    const r = call(where, { op: 'fix', fix: fx, stamp, tag: `${it.id} ${ports.at}` });
    const ok = !!r && !r.error;
    const line = r ? (s(r.error) || s(r.line) || 'ok') : 'target did not answer';
    const missingRight = typeof r?.missing_right === 'string' && r.missing_right ? r.missing_right : undefined;
    const pinned = r?.pinned === true;
    writeLedger({ at: ports.at, target: where.id, item: `${it.id}${kindTag}`, kind: fx.kind, text: fixText(fx, ctx), backup: (r?.backup as Array<[string, string]> | undefined) ?? [],
      prev: (r?.prev as string | null | undefined) ?? null, created: (r?.created as string | false | undefined) ?? false, ...(fx.var ? { var: fx.var } : {}), ...(fx.revert ? { revert: fx.revert } : {}), ok, line, applies: it.applies });
    actions.push(`${spec.action} ${t.id}:${it.id}${kindTag} ${ok ? 'ok' : 'failed'}`);
    return { ok, line, ...(missingRight ? { missingRight } : {}), ...(pinned ? { pinned } : {}) };
  };
  const refCache = new Map<string, unknown>(); // an equals_on reference is read once per spawn
  const refOf = (e: NonNullable<Expect['equalsOn']>): unknown => {
    const k = JSON.stringify(e);
    if (!refCache.has(k)) refCache.set(k, sense(e.target === 'self' || e.target === self.id ? self : { id: e.target, self: false }, e.sense)?.value ?? null);
    return refCache.get(k);
  };
  const gateOpen = (t: ConvergeTarget, g: Gate | null): boolean => { if (!g) return true; const v = sense(t, g.sense); return !!v && expectHolds(g.expect, v.value); };

  for (const t of targets) {
    // one round trip reads every item of this target (a target that does not answer = an incident, never drift)
    const mine = spec.items.filter(it => applies(it, t));
    const sensed = mine.map(it => fillSense(it.sense, ctxOf(t)));
    const first = call(t, { op: 'senses', senses: sensed }, spec.probeTimeoutSec);
    let values = first && Array.isArray(first.values) && first.values.length === mine.length ? first.values as unknown[] : null;
    // BASELINE-READS-ONE-BY-ONE: this machine is up, so a late answer means one slow item. Each is asked alone; only one that stays late is not
    // measured. (12-24: HQ under load read as «not answering» two rounds in a row, and nothing on it was judged.)
    const late = new Set<number>();
    if (!values && t.self) {
      const alone = sensed.map((sn, i) => { const v = sense(t, sn); if (!v) late.add(i); return v?.value ?? null; });
      if (late.size < mine.length) values = alone;
    }
    if (!values) { unreachable.push(t.id); continue; }
    for (const [i, it] of mine.entries()) {
      const before = { value: values[i] ?? null };
      const other = it.expect.equalsOn ? refOf(it.expect.equalsOn) : undefined;
      if (it.expect.equalsOn && (other === null || other === undefined)) { results.push({ target: t.id, item: it.id, status: 'ok', before: before.value, after: before.value, why: 'reference not measured — not judged' }); continue; }
      const push = (status: ItemStatus, after: unknown, why: string) => results.push({ target: t.id, item: it.id, status, before: before.value, after, why });
      if (late.has(i)) { push('not-measured', null, `no answer in ${spec.selfItemTimeoutSec} s, asked alone — no drift claimed`); continue; }
      if (it.sense.kind === 'dirs' && before.value === null) { push('deferred', null, 'directory scan not measured'); continue; }
      if (it.sense.kind === 'dirs') purgeQuarantine(t, it);
      if (expectHolds(it.expect, before.value, other)) {
        if (ports.sent[`card:${t.id}:${it.id}:missing-right`]) ports.mark(`card:${t.id}:${it.id}:missing-right`, '');
        push('ok', before.value, `${show(before.value)}`);
        continue;
      }
      if (it.when && !gateOpen(t, it.when)) { push('ok', before.value, 'not applicable here (when)'); continue; }
      const drift = `${it.id} on ${t.id}: ${show(before.value)} (want ${JSON.stringify(it.expect).slice(0, 80)})`;
      if (!it.fix && it.sense.kind === 'dirs' && it.sense.owner_argv) {
        const details = call(t, { op: 'dirs_details', sense: fillSense(it.sense, ctxOf(t)) });
        if (!details || !Array.isArray(details.value)) { push('deferred', before.value, 'directory ownership not measured'); continue; }
        for (const row of details.value) {
          if (!isObj(row) || typeof row.name !== 'string' || typeof row.owner !== 'string' || typeof row.identity !== 'string') continue;
          if (typeof row.salvage === 'string') actions.push(`salvage ${t.id}:${row.name} ${row.salvage}`);
          const key = `${t.id}:${it.id}:${row.name}`;
          const seenKey = `home-tidy-seen:${key}:${row.owner}:${row.identity}`;
          const firstSeen = ports.sent[seenKey];
          if (it.sense.quarantine_dir && firstSeen && !row.salvage_error && ports.nowMs - Date.parse(firstSeen) >= it.sense.quarantine_after_h! * 3_600_000) {
            const moved = call(t, { op: 'quarantine', sense: fillSense(it.sense, ctxOf(t)), name: row.name, owner: row.owner, identity: row.identity });
            if (moved && typeof moved.origin === 'string' && typeof moved.destination === 'string' && typeof moved.identity === 'string' && Array.isArray(moved.revert) && moved.revert.every(x => typeof x === 'string')) {
              writeLedger({ at: ports.at, target: t.id, item: it.id, kind: 'run', text: `quarantine ${moved.origin} → ${moved.destination}`, backup: [], prev: null, created: false, quarantine_origin: moved.origin, quarantine_destination: moved.destination, quarantine_identity: moved.identity, revert: moved.revert as string[], ok: true, line: 'quarantined', applies: 'now' });
              ports.mark(seenKey, '');
              actions.push(`quarantine ${t.id}:${moved.origin} → ${moved.destination}`); continue;
            }
          }
          const delivered = card(key, row.owner, `[state-converge · work directory] ${t.id}: ${row.name} · ${it.why}${typeof row.salvage === 'string' ? ` · salvage ${row.salvage}` : typeof row.salvage_error === 'string' ? ` · salvage check failed: ${row.salvage_error}` : ''}`);
          if (delivered && !firstSeen && !row.salvage_error) ports.mark(seenKey, ports.at);
        }
        push('no-fix', before.value, `${drift} — owner notified`); continue;
      }
      if (!it.fix) { push('no-fix', before.value, `${drift} — no fix declared`); card(`${t.id}:${it.id}:nofix`, spec.cardTo, `[state-converge · 수렴 수단 없음] ${drift}${it.why ? ` · ${it.why}` : ''} — 이 항목에는 fix 가 선언되지 않았다(플러그인 YAML 에 한 줄 추가 또는 손).`); continue; }
      const ctx = ctxOf(t); const text = fixText(it.fix, ctx); const hit = denied(spec.rights, text);
      if (hit) { push('denied', before.value, `${drift} — denied ${hit.category}: ${hit.why}`); card(`${t.id}:${it.id}:deny`, spec.rights.decider[hit.category], `[state-converge · 거부 목록(${hit.category}) — 결정 필요] ${drift} · 하려던 변경 «${text.slice(0, 160)}» · 규칙 ${hit.why}. 돈·보안·비가역은 사람이 정한다.`); continue; }
      const mk = `retry:${t.id}:${it.id}`; const last = ports.sent[mk];
      if (last && ports.nowMs - Date.parse(last) < spec.retryMin * 60_000) { push('retry-wait', before.value, `${drift} — retry after ${spec.retryMin}m`); continue; }
      if (!gateOpen(t, it.gate)) { push('deferred', before.value, `${drift} — gate closed (next spawn)`); continue; }
      ports.mark(mk, ports.at);
      const r = doFix(t, it, it.fix, '');
      if (r.pinned) { push('not-measured', before.value, `${drift} — pinned (${r.line})`); continue; }
      const after = sense(t, fillSense(it.sense, ctxOf(t)));
      const okNow = r.ok && !!after && expectHolds(it.expect, after.value, other);
      if (!okNow && r.missingRight) {
        push('denied', after?.value ?? before.value, `${drift} — missing right: ${r.missingRight}`);
        cardOnce(`${t.id}:${it.id}:missing-right`, spec.rights.decider.security, `[state-converge · missing right — incident opened] ${drift} · missing right: ${r.missingRight} · change «${text.slice(0, 120)}»`);
        continue;
      }
      if (!okNow) { push('fix-failed', after?.value ?? null, `${drift} — fix ${r.line}`); card(`${t.id}:${it.id}:failed`, spec.cardTo, `[state-converge · 수렴 실패] ${drift} · 변경 «${text.slice(0, 120)}» → ${r.line.slice(0, 160)} (백업·원장 ${ledgerPath}).`); continue; }
      let status: ItemStatus = 'converged'; let why = `${show(before.value)} → ${show(after!.value)}`;
      if (it.applies === 'next-restart') {
        const rs = it.restart; const rsText = rs ? fixText(rs.fix, ctx) : ''; const rsHit = rs ? denied(spec.rights, rsText) : null;
        if (rs && !rsHit && gateOpen(t, rs.gate)) { const rr = doFix(t, it, rs.fix, ':restart'); why += rr.ok ? ' · restarted' : ` · restart failed ${rr.line}`; if (!rr.ok) status = 'pending-restart'; }
        else { status = 'pending-restart'; why += ' · applies at next restart'; }
      }
      push(status, after!.value, why);
      if (it.notify) { const k = `notify:${t.id}:${it.id}`; if (!ports.sent[k] || ports.sent[k]!.slice(0, 10) !== day) { ports.mark(k, ports.at); ports.post(`state-converge:${k}:${day}`, it.notify.to, fillT(it.notify.body, { ...ctx, item: it.id, status, why })); } }
    }
  }
  const unread = results.filter(r => r.status === 'not-measured');
  const open = results.filter(r => r.status !== 'not-measured' && r.status !== 'ok' && r.status !== 'converged' && r.status !== 'pending-restart');
  const conv = results.filter(r => r.status === 'converged' || r.status === 'pending-restart');
  const denies = results.filter(r => r.status === 'denied');
  const uniqUn = [...new Set(unreachable)];
  ports.ladder?.('baseline-drift', results.filter(r => r.status !== 'not-measured').map(r => ({ subject: `${r.target}:${r.item}`, normal: r.status === 'ok' || r.status === 'converged' || r.status === 'pending-restart', why: r.why,
    ...(r.status === 'converged' || r.status === 'fix-failed' ? { acted: { action: spec.action, ok: r.status === 'converged', line: r.why.slice(0, 160) } } : {}),
    ...(r.status === 'denied' || r.status === 'no-fix' || r.status === 'fix-failed' ? { escalated: 'card' } : {}) })), { complete: uniqUn.length === 0 && unread.length === 0, ownCard: true });
  ports.ladder?.('baseline-probe', targets.map(t => ({ subject: t.id, normal: !uniqUn.includes(t.id), why: uniqUn.includes(t.id) ? 'not reachable — not measured (no drift claimed)' : 'answered' })), { complete: true, ownCard: false });
  const value = `호스트 ${targets.length - uniqUn.length}/${targets.length}${uniqUn.length ? ` (미응답 ${uniqUn.join(',')})` : ''}${unread.length ? ` · 못 잼 ${unread.map(r => `${r.target}:${r.item}`).join(' ')}` : ''} · 어긋남 남음 ${open.length}${open.length ? ` (${open.slice(0, 4).map(r => `${r.target}:${r.item}`).join(' ')})` : ''} · 수렴 ${conv.length}${denies.length ? ` · 거부 ${denies.length}` : ''}`;
  return { targets: targets.length, unreachable: uniqUn, results, kpi: { value, ok: open.length === 0 }, actions };
}

/** Undo one ledger line on its target (backup files copied back · launchctl previous value · the recorded revert argv). */
export function revertConvergeEntry(entry: LedgerEntry, exec: (program: string) => string | null): boolean {
  const out = exec(convergeProgram({ op: 'revert', entry }));
  try { return !!out && JSON.parse(out.trim().split('\n').pop() ?? '').reverted === true; } catch { return false; }
}

/** Live exec: self = a local python3 · a host = ssh BatchMode (bounded) python3. */
export function liveConvergeExec(target: ConvergeTarget, program: string, timeoutSec: number): string | null {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const r = target.self
    ? spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: timeoutSec * 1000 })
    : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.max(1, Math.min(timeoutSec, 10))}`, target.id, 'python3', '-'], { input: program, encoding: 'utf8', timeout: timeoutSec * 1000 });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return r.stdout;
}
