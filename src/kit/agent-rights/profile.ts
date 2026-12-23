// KIT agent-rights · profile — a shared, deny-list «rights profile» a loop agent names in agent.yaml (`rights: { profile: coordinator }`)
// (COORDINATOR-RIGHTS-PROFILE · 대표 12-01 12:4x «프로필은 부족함이 없이 넓혀주세요» · 12:5x «스크립트는 그래프 러너로»).
//
// S: 12-01 GUARDIAN · JUDGE-BUTLER · COS · REL · DSP · BRD each answered «허용 명령 밖 → OP» — the voice's commands were per-agent
//    tables (index.ts) that were always one row short.
// C: what a coordinator (the eln OP tab) does is already a CLI door (eln · els · graph run · ssh · launchctl · crontab · git · gh pr).
// Q: one YAML that says «everything a coordinator does, except money · security · irreversible» — and one runner every voice shares?
// A: graphs/policies/agent-rights/<profile>.yaml = allow units (argv prefixes · optional sub-command list · backup · undo) ⊕ a deny list
//    (command-shape regexes ⊕ semantic intents, per category money/security/irreversible → its decider). The voice sends
//    {"cmd":"run","argv":[…],"why":"…"} (argv · no shell · a pipe = several run commands) or {"cmd":"write","path":…,"content":…};
//    a semantic command ({"cmd":"merge"} · "intent":"force-push") in the deny intents is denied as such. Deny → no port runs,
//    the caller sends ONE L0 card. Allowed → backup (crontab · file) → exec with a time cap → one ledger line (who · what · rc ·
//    backup · undo). Not in the allow units → refused (the caller's old «권한 밖» path). agent.yaml `also:` adds a per-agent table
//    (index.ts) or a state-converge deny file — the profile is only ever widened by them, never narrowed below the table.
//
// 세 얼굴: 관측 = the ledger line per exec (<stateRoot>/<profile.ledger>) ⊕ the voice case / 판단 근거 = the profile YAML ⊕ the
//   agent.yaml `rights:` block / 수복과 인계 = backup ⊕ undo argv on the ledger · deny = one L0 card · exec failure = refused line.
import { existsSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, normalize, resolve } from 'node:path';
import { tickTimeoutMs } from '../tick-clock/index.js';
import { actionPrompt, installedCommands, targetCommands, vocabularyGap, type CommandSource } from '../elan-organ/action-commands.js';
import { parse } from 'yaml';
import { loadRights, parseRights, rightsPrompt, runRight, type RightNotice, type RightOutcome, type RightsPorts, type RightsTable } from './index.js';

export interface GuardVerdict {
  readonly deny: boolean;
  readonly why?: string;
  readonly to?: string;
  readonly warn?: RightNotice;
}

export const DENY_CATEGORIES = ['money', 'security', 'irreversible'] as const;
export type DenyCategory = typeof DENY_CATEGORIES[number];

export interface ProfileAllow {
  readonly id: string; readonly argv: readonly string[]; readonly describe: string;
  /** the token right after the prefix must be one of these (absent = any) */
  readonly sub?: readonly string[];
  /** `crontab` = the current crontab · `file:<i>` = the file at argv index i (negative = from the end) — copied before the run */
  readonly backup?: string;
  /** sub-command → undo argv template ({<i>} = argv[i] · {backup} = the backup path) */
  readonly undo?: Readonly<Record<string, readonly string[]>>;
  /** `ssh <opts> <host> <remote argv>` — the host must be a federation host and the remote argv passes this profile again */
  readonly ssh?: boolean;
  /** exact argv length (e.g. `crontab <file>` = 2) */
  readonly argc?: number;
  /** argv index → the regex that argument must match (e.g. eln graph run → a repo graphs/ path) — a miss is refused */
  readonly argsRe?: Readonly<Record<number, string>>;
  /** `read`: every non-option argument after the prefix must resolve under profile.read_roots (local only) */
  readonly paths?: 'read';
  /** `crontab`: the installed file is re-checked line by line — a new line must be a command this profile allows */
  readonly content?: 'crontab';
}
export interface ProfileDenyRule { readonly id: string; readonly category: DenyCategory; readonly re: string; readonly why: string; readonly caseSensitive: boolean; readonly guard?: string; /** a rule-level decider (e.g. CROWN for 비용 상한 · 새 공급자) — else the category's */ readonly to?: string }
export interface RightsProfileDef {
  readonly id: string; readonly describe: string;
  readonly timeoutSec: number; readonly timeoutMaxSec: number; readonly outputMax: number;
  readonly ledger: string; readonly backupDir: string;
  /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: the directory every local run starts in (YAML `cwd` · `~` / `{state}` / `{seat-state}`) ·
   *  absent = the caller's own cwd (the old behaviour — a loop daemon's cwd is no repository). */
  readonly cwd?: string;
  readonly textFlags: readonly string[];
  readonly allow: readonly ProfileAllow[];
  readonly write: { readonly roots: readonly string[]; readonly maxBytes: number; readonly denyExt: readonly string[]; readonly denyPathRe: string | null } | null;
  /** where `paths: read` units may read (credential dirs are never under them) */
  readonly readRoots: readonly string[];
  /** secret patterns masked out of every exec output (ledger · reply · mail) */
  readonly mask: readonly string[];
  readonly sshHosts: readonly string[]; readonly sshOptions: readonly string[];
  readonly deny: readonly ProfileDenyRule[];
  /** semantic intent → its category (a command named by meaning is denied as such) */
  readonly intents: Readonly<Record<string, DenyCategory>>;
  readonly decider: Readonly<Record<DenyCategory, string>>;
}
/** What one agent runs with: the profile ⊕ its own tables (index.ts) — the `also:` rows. */
export interface EffectiveRights {
  readonly profile: RightsProfileDef;
  readonly tables: readonly RightsTable[];
  readonly refs: readonly string[];
  /** Simulated installations supply their own Commander inventory. */
  readonly commands?: CommandSource;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const s = (x: unknown): string => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '');
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.map(v => String(v)) : []);
const ID_RE = /^[a-z][a-z0-9-]{0,40}$/u;
const NAME_RE = /^[a-z][a-z0-9-]{0,40}$/u;
/** Shell metacharacters — never inside an argv element (no shell runs it, but an ssh remote command does). */
const META_RE = /[|;&`<>\n\r\0]|\$\(/u;
const posNum = (v: unknown, at: string, errors: string[]): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) { errors.push(`${at} must be a positive number`); return 0; }
  return v;
};

/** Pure: parse one `profile:` block. Errors returned, never thrown; a profile with errors is not usable (null). */
export function parseProfile(raw: unknown): { profile: RightsProfileDef | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { profile: null, errors: ['profile: must be a mapping'] };
  const id = s(raw.id);
  if (!NAME_RE.test(id)) errors.push('profile.id must be a lowercase name');
  const allow: ProfileAllow[] = [];
  (Array.isArray(raw.allow) ? raw.allow : []).forEach((a, i) => {
    const at = `profile.allow[${i}]`;
    if (!isObj(a)) { errors.push(`${at} must be a mapping`); return; }
    const aid = s(a.id); const argv = strs(a.argv); const describe = s(a.describe);
    if (!ID_RE.test(aid)) errors.push(`${at}.id must be a lowercase id`);
    if (allow.some(x => x.id === aid)) errors.push(`${at}: duplicate id ${aid}`);
    if (!argv.length || argv.some(t => !t || META_RE.test(t))) errors.push(`${at}.argv must be a non-empty list of plain tokens`);
    if (!describe) errors.push(`${at}.describe is required (the voice reads it)`);
    const backup = s(a.backup);
    if (backup && backup !== 'crontab' && !/^file:-?\d{1,2}$/u.test(backup)) errors.push(`${at}.backup must be crontab | file:<argv index>`);
    let argsRe: Record<number, string> | null = null;
    if (isObj(a.args_re)) {
      argsRe = {};
      for (const [k, v] of Object.entries(a.args_re)) {
        try { if (!/^\d{1,2}$/u.test(k) || !s(v)) throw new Error('x'); new RegExp(s(v), 'u'); argsRe[Number(k)] = s(v); } catch { errors.push(`${at}.args_re.${k} must be <argv index>: <regex>`); }
      }
    }
    if (a.paths !== undefined && a.paths !== 'read') errors.push(`${at}.paths must be read`);
    if (a.content !== undefined && a.content !== 'crontab') errors.push(`${at}.content must be crontab`);
    const undo: Record<string, string[]> = {};
    if (isObj(a.undo)) for (const [k, v] of Object.entries(a.undo)) { const u = strs(v); if (!u.length) errors.push(`${at}.undo.${k} must be an argv list`); else undo[k] = u; }
    allow.push({ id: aid, argv, describe, ...(Array.isArray(a.sub) ? { sub: strs(a.sub) } : {}), ...(backup ? { backup } : {}),
      ...(Object.keys(undo).length ? { undo } : {}), ...(a.ssh === true ? { ssh: true } : {}) ,
      ...(typeof a.argc === 'number' ? { argc: a.argc } : {}), ...(argsRe ? { argsRe } : {}),
      ...(a.paths === 'read' ? { paths: 'read' as const } : {}), ...(a.content === 'crontab' ? { content: 'crontab' as const } : {}) });
  });
  if (!allow.length) errors.push('profile.allow needs at least one unit');
  const deny: ProfileDenyRule[] = []; const intents: Record<string, DenyCategory> = {};
  const decider = { money: 'OP', security: 'OP', irreversible: 'OP' } as Record<DenyCategory, string>;
  const d = isObj(raw.deny) ? raw.deny : {};
  for (const c of DENY_CATEGORIES) {
    const block = d[c];
    if (!isObj(block)) { errors.push(`profile.deny.${c} {to · intents · rules} is required`); continue; }
    decider[c] = s(block.to).toUpperCase() || 'OP';
    for (const it of strs(block.intents)) { if (!ID_RE.test(it)) errors.push(`profile.deny.${c}.intents: ${it} is not an id`); else intents[it] = c; }
    const rules = Array.isArray(block.rules) ? block.rules : [];
    if (!rules.length) errors.push(`profile.deny.${c}.rules needs at least one rule`);
    rules.forEach((x, i) => {
      const o = isObj(x) ? x : {}; const at = `profile.deny.${c}.rules[${i}]`;
      const rid = s(o.id); const re = s(o.re); const why = s(o.why);
      if (!ID_RE.test(rid) || !why) { errors.push(`${at} needs id and why`); return; }
      try { if (!re) throw new Error('empty'); new RegExp(re, 'u'); } catch { errors.push(`${at}: ${re || '—'} is not a regex`); return; }
      deny.push({ id: rid, category: c, re, why, caseSensitive: o.case === 'sensitive', ...(s(o.guard) ? { guard: s(o.guard) } : {}), ...(s(o.to) ? { to: s(o.to).toUpperCase() } : {}) });
    });
  }
  for (const k of Object.keys(d)) if (!(DENY_CATEGORIES as readonly string[]).includes(k)) errors.push(`profile.deny.${k}: only ${DENY_CATEGORIES.join(' · ')}`);
  for (const a of allow) if (intents[a.id]) errors.push(`profile: allow ${a.id} is also a deny intent`);
  const w = isObj(raw.write) ? raw.write : null;
  const denyPathRe = w && s(w.deny_path_re) ? s(w.deny_path_re) : null;
  if (denyPathRe) { try { new RegExp(denyPathRe, 'u'); } catch { errors.push('profile.write.deny_path_re is not a regex'); } }
  const write = w ? { roots: strs(w.roots), maxBytes: posNum(w.max_bytes, 'profile.write.max_bytes', errors), denyExt: strs(w.deny_ext).map(x => x.toLowerCase()), denyPathRe } : null;
  const mask = strs(raw.mask);
  mask.forEach((m, i) => { try { new RegExp(m, 'giu'); } catch { errors.push(`profile.mask[${i}] is not a regex`); } });
  if (!mask.length) errors.push('profile.mask needs at least one secret pattern (every exec output is masked)');
  if (write && !write.roots.length) errors.push('profile.write.roots needs at least one root');
  const profile: RightsProfileDef = {
    id, describe: s(raw.describe),
    timeoutSec: posNum(raw.timeout_sec, 'profile.timeout_sec', errors), timeoutMaxSec: posNum(raw.timeout_max_sec, 'profile.timeout_max_sec', errors),
    outputMax: posNum(raw.output_max, 'profile.output_max', errors),
    ledger: s(raw.ledger), backupDir: s(raw.backup_dir), ...(s(raw.cwd) ? { cwd: s(raw.cwd) } : {}), textFlags: strs(raw.text_flags), allow, write,
    sshHosts: strs(raw.ssh_hosts), sshOptions: strs(raw.ssh_options), deny, intents, decider, readRoots: strs(raw.read_roots), mask,
  };
  if (!profile.ledger || !profile.backupDir) errors.push('profile.ledger and profile.backup_dir are required (every exec is one ledger line)');
  return { profile: errors.length ? null : profile, errors };
}

const repoRootDefault = (): string => resolve(import.meta.dir, '../../..');
export const profilePath = (name: string, repoRoot = repoRootDefault()): string => join(repoRoot, 'graphs', 'policies', 'agent-rights', `${name}.yaml`);

/** `graphs/policies/agent-rights/<name>.yaml` → the profile. Throws on a missing / broken file. */
export function loadProfile(name: string, repoRoot = repoRootDefault(), parseYaml: (text: string) => unknown = parse): RightsProfileDef {
  if (!NAME_RE.test(name)) throw new Error(`agent-rights profile: ${name} is not a profile name`);
  const p = profilePath(name, repoRoot);
  if (!existsSync(p)) throw new Error(`agent-rights profile: no ${p}`);
  const doc = parseYaml(readFileSync(p, 'utf8')) as Record<string, unknown> | null;
  const r = parseProfile(doc?.profile);
  if (!r.profile) throw new Error(`agent-rights profile ${name}: ${r.errors.join(' · ')}`);
  return r.profile;
}

/** A state-converge rights file (`rights: { deny: { money: { rules: [{re, why}] } … } }`) → extra deny rules for the profile. */
function convergeDenyRules(raw: unknown, ref: string): ProfileDenyRule[] {
  const r = isObj(raw) && isObj(raw.rights) ? raw.rights : raw;
  const d = isObj(r) && isObj(r.deny) ? r.deny : {};
  const out: ProfileDenyRule[] = [];
  for (const c of DENY_CATEGORIES) {
    const b = d[c]; if (!isObj(b)) continue;
    (Array.isArray(b.rules) ? b.rules : []).forEach((x, i) => {
      const o = isObj(x) ? x : {}; const re = s(o.re);
      try { if (!re) return; new RegExp(re, 'iu'); out.push({ id: `${basename(ref, '.yaml')}-${c}-${i}`, category: c, re, why: s(o.why) || re, caseSensitive: false }); } catch { /* lint reports it */ }
    });
  }
  return out;
}

/** The `rights:` block of an agent.yaml. Pure on the given loaders. `dir` = the agent dir (relative `also` files). */
export function resolveAgentRights(raw: unknown, dir: string, repoRoot = repoRootDefault(), parseYaml: (text: string) => unknown = parse): { rights: EffectiveRights | null; errors: string[] } {
  if (raw === undefined || raw === null) return { rights: null, errors: [] };
  if (!isObj(raw)) return { rights: null, errors: ['rights must be { profile: <name>, also?: [<ref>] }'] };
  const name = s(raw.profile);
  let profile: RightsProfileDef;
  try { profile = loadProfile(name, repoRoot, parseYaml); } catch (e) { return { rights: null, errors: [`rights.profile: ${(e as Error).message}`] }; }
  const errors: string[] = []; const tables: RightsTable[] = []; const extra: ProfileDenyRule[] = []; const refs: string[] = [`graphs/policies/agent-rights/${name}.yaml`];
  for (const ref of strs(raw.also)) {
    const [file, key] = ref.split('#');
    const path = file!.startsWith('graphs/') ? join(repoRoot, file!) : join(dir, normalize(file!));
    if (!file || isAbsolute(file) || normalize(file).startsWith('..') || !existsSync(path)) { errors.push(`rights.also: ${ref} not found`); continue; }
    try {
      const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
      const sec = doc?.[key ?? 'rights'];
      if (isObj(sec) && Array.isArray(sec.actions)) {
        const t = file!.startsWith('graphs/') ? loadRights(ref, repoRoot) : parseRights(sec).table;
        if (!t) errors.push(`rights.also: ${ref} is not a rights table`); else tables.push(t);
      } else extra.push(...convergeDenyRules(doc, ref));
      refs.push(ref);
    } catch (e) { errors.push(`rights.also: ${ref} — ${(e as Error).message.slice(0, 120)}`); }
  }
  return { rights: errors.length ? null : { profile: { ...profile, deny: [...profile.deny, ...extra] }, tables, refs }, errors };
}

const agentCache = new Map<string, EffectiveRights | null>();
/** The live agent's rights from graphs/loop-agents/<id>/agent.yaml — fail-open: missing / broken = null (the voice keeps its closed set). */
export function agentRightsFor(agentId: string, repoRoot = repoRootDefault()): EffectiveRights | null {
  const key = `${repoRoot}\0${agentId}`;
  if (!agentCache.has(key)) {
    let r: EffectiveRights | null = null;
    try {
      const dir = join(repoRoot, 'graphs', 'loop-agents', agentId);
      const doc = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as Record<string, unknown> | null;
      r = resolveAgentRights(doc?.rights, dir, repoRoot).rights;
    } catch { r = null; }
    agentCache.set(key, r);
  }
  return agentCache.get(key) ?? null;
}

// ── check ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The command shape the deny regexes read: argv joined, the value after a text flag masked (`<text>`). Pure. */
export function commandShape(p: RightsProfileDef, argv: readonly string[]): string {
  return argv.map((t, i) => (i > 0 && p.textFlags.includes(argv[i - 1]!) ? '<text>' : t)).join(' ');
}
function denyHits(p: RightsProfileDef, text: string): ProfileDenyRule[] {
  return p.deny.filter(d => { try { return new RegExp(d.re, d.caseSensitive ? 'u' : 'iu').test(text); } catch { return true; } }); // unreadable rule = deny (fail closed)
}
export type CheckResult =
  | { readonly verdict: 'allow'; readonly unit: ProfileAllow; readonly text: string; readonly remote?: { readonly host: string; readonly unit: ProfileAllow } }
  | { readonly verdict: 'deny'; readonly rules: readonly ProfileDenyRule[]; readonly text: string }
  | { readonly verdict: 'refuse'; readonly why: string; readonly text: string };

function matchUnit(p: RightsProfileDef, argv: readonly string[], remote: boolean): ProfileAllow | string {
  const fits = p.allow.filter(a => a.argv.length <= argv.length && a.argv.every((t, i) => argv[i] === t) && (!remote || (!a.ssh && !a.paths && !a.content && !a.backup)));
  if (!fits.length) return `허용 단위 밖(${argv.slice(0, 3).join(' ')}) — 프로필 ${p.id} 의 허용: ${p.allow.map(a => a.argv.join(' ')).join(' · ')}`;
  const best = [...fits].sort((a, b) => b.argv.length - a.argv.length);
  const len = best[0]!.argv.length;
  // the most specific prefix decides (a longer unit never falls back to a shorter one); among same-length units the sub picks
  const ok = best.filter(a => a.argv.length === len).find(a => !a.sub || a.sub.includes(argv[a.argv.length] ?? ''));
  if (!ok) { const b = best[0]!; return `${b.argv.join(' ')} 의 하위 명령 ${argv[b.argv.length] ?? '없음'} 은 허용 목록(${best.filter(a => a.argv.length === len).flatMap(a => a.sub ?? []).join('·')}) 밖`; }
  if (ok.argc !== undefined && argv.length !== ok.argc) return `${ok.argv.join(' ')} 는 인자 ${ok.argc - ok.argv.length}개만(받은 ${argv.length - ok.argv.length})`;
  for (const [k, re] of Object.entries(ok.argsRe ?? {})) {
    const v = argv[Number(k)] ?? '';
    if (!new RegExp(re, 'u').test(v)) return `${ok.argv.join(' ')}: 인자 ${k} «${v.slice(0, 40)}» 가 ${re} 꼴이 아니다`;
  }
  return ok;
}

/** Pure: is this argv allowed, denied (with the rules — a guarded rule is decided by the runner) or refused? */
export function checkArgv(p: RightsProfileDef, argv: readonly string[], hosts: readonly string[]): CheckResult {
  const text = commandShape(p, argv);
  if (!argv.length || argv.some(t => typeof t !== 'string' || !t)) return { verdict: 'refuse', why: 'argv 는 빈 값 없는 문자열 목록', text };
  const meta = argv.findIndex((t, i) => META_RE.test(t) && !(i > 0 && p.textFlags.includes(argv[i - 1]!) && argv[0] !== 'ssh'));
  if (meta >= 0) return { verdict: 'refuse', why: `셸 메타문자(${argv[meta]!.slice(0, 30)}) — 셸은 없다 · 파이프는 run 명령 여러 개로`, text };
  const hits = denyHits(p, text);
  if (hits.length) return { verdict: 'deny', rules: hits, text };
  const unit = matchUnit(p, argv, false);
  if (typeof unit === 'string') return { verdict: 'refuse', why: unit, text };
  if (!unit.ssh) return { verdict: 'allow', unit, text };
  // ssh [-o <allowed option>]… <host> <remote argv…>
  let i = unit.argv.length;
  while (argv[i] === '-o') {
    if (!p.sshOptions.includes(argv[i + 1] ?? '')) return { verdict: 'refuse', why: `ssh 옵션 ${argv[i + 1] ?? '없음'} 은 허용 밖(${p.sshOptions.join(' · ')})`, text };
    i += 2;
  }
  const host = argv[i] ?? '';
  if (!host || host.startsWith('-')) return { verdict: 'refuse', why: 'ssh: -o <옵션> 뒤에 호스트', text };
  if (!hosts.includes(host)) return { verdict: 'refuse', why: `ssh 호스트 ${host} 는 연방 호스트(${hosts.join(' · ') || '없음'})가 아니다`, text };
  const rest = argv.slice(i + 1);
  if (!rest.length) return { verdict: 'refuse', why: 'ssh: 원격 명령이 없다(대화형 ssh 는 안 된다)', text };
  const rmeta = rest.find(t => META_RE.test(t) || /[\s'"\\$*?~{}()[\]!#]/u.test(t));
  if (rmeta !== undefined) return { verdict: 'refuse', why: `ssh 원격 인자 «${rmeta.slice(0, 30)}» 에 셸 특수문자 — 원격은 셸이 읽는다`, text };
  const inner = matchUnit(p, rest, true);
  if (typeof inner === 'string') return { verdict: 'refuse', why: `ssh ${host}: ${inner}`, text };
  return { verdict: 'allow', unit, text, remote: { host, unit: inner } };
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ProfileLedgerRow {
  readonly at: string; readonly agent: string; readonly by: string; readonly profile: string; readonly unit: string;
  readonly argv: readonly string[]; readonly rc: number | null; readonly ms: number; readonly why: string;
  readonly backup: string | null; readonly undo: readonly string[] | null; readonly out: string; readonly ref: string;
}
export interface ProfilePorts {
  /** argv, no shell · bounded by timeoutMs · rc null = timeout / spawn failure · `cwd` = the profile's working dir (YAML
   *  `profile.cwd` · JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: «git show HEAD:…» ran in the daemon's cwd → rc 128 not a git repository). */
  exec(argv: readonly string[], timeoutMs: number, cwd?: string): { rc: number | null; out: string };
  /** The build a local command runs when started in `cwd` · null or absent = unknown (its command list is asked every time). */
  installOf?(binary: string, cwd?: string): string | null;
  /** The federation hosts ssh may reach. */
  hosts(): readonly string[];
  /** Copy what a change touches · returns the backup path · null = nothing to back up (no prior file) · throws = backup failed. */
  backup(req: { readonly kind: 'crontab' } | { readonly kind: 'file'; readonly path: string }, backupDir: string): string | null;
  writeFile(path: string, content: string): void;
  /** Expand ~ and resolve a path for the write roots. */
  realPath(path: string): string;
  /** Read a local file (the crontab content re-check) · throws = unreadable. */
  readFile?(path: string): string;
  /** One ledger line per exec (the run's ref). */
  ledger(row: ProfileLedgerRow, ledger: string): void;
  /** Named guards on deny rules (e.g. budget-over): true / {deny:true} = deny · false / {deny:false, warn?} = allow · absent / throw = deny (fail closed). */
  guard?(name: string, text: string): boolean | GuardVerdict;
  now?(): Date;
}

/** SECRET-MASK: every exec output passes here once — the ledger, the reply and any mail read only the masked text. Pure. */
export function maskSecrets(p: RightsProfileDef, text: string): string {
  let out = text;
  for (const m of p.mask) { try { out = out.replace(new RegExp(m, 'giu'), '«masked»'); } catch { /* lint refuses a bad pattern */ } }
  return out;
}
const STRICT_ARG = /[|;&`<>\n\r\0\s'"\\$*?~{}()[\]!#]/u;
/** CRONTAB-CONTENT: each new line of a crontab file must be one command this profile allows (cron runs it through sh). Pure on
 *  the given texts — a line already in the current crontab is kept as is. Returns the first bad line (null = all fine). */
export function crontabProblem(p: RightsProfileDef, next: string, current: string, hosts: readonly string[]): string | null {
  const have = new Set(current.split('\n').map(l => l.trim()).filter(Boolean));
  for (const raw of next.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || have.has(line)) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/u.test(line)) return `새 환경 줄 «${cut(line, 60)}» — crontab 환경은 사람이 바꾼다`;
    const m = /^(@\w+|(?:\S+\s+){4}\S+)\s+(.+)$/u.exec(line);
    if (!m) return `cron 줄 꼴이 아니다 «${cut(line, 60)}»`;
    const argv = m[2]!.split(/\s+/u);
    const bad = argv.find(t => STRICT_ARG.test(t));
    if (bad !== undefined) return `«${cut(line, 60)}»: 셸 특수문자 «${cut(bad, 20)}» — cron 은 sh 로 돈다`;
    const c = checkArgv(p, argv, hosts);
    if (c.verdict !== 'allow' || c.unit.content || c.unit.backup) return `«${cut(line, 60)}»: ${c.verdict === 'refuse' ? c.why : c.verdict === 'deny' ? `거부 목록 ${c.rules[0]!.id}` : 'crontab 안에서 crontab·백업 단위는 안 된다'}`;
  }
  return null;
}
const fillUndo = (tpl: readonly string[], argv: readonly string[], backup: string | null): string[] =>
  tpl.map(t => t.replace(/\{(-?\d{1,2}|backup)\}/gu, (_m, k: string) => (k === 'backup' ? (backup ?? '') : argv[Number(k) < 0 ? argv.length + Number(k) : Number(k)] ?? '')));
let execSeq = 0;
/** A ledger ref unique within the process (two runs in the same ms never share one). */
const refOf = (agent: string, at: string): string => `rights-exec:${agent}:${at}:${++execSeq}`;
const tail = (out: string, n: number): string => (out.length <= n ? out : `…${out.slice(-n)}`);
const cut = (x: string, n: number): string => (x.length <= n ? x : `${x.slice(0, n - 1)}…`);

/** The deny verdict for a semantic command ({"cmd":"merge"} · "intent":"force-push"). Pure. */
export function intentDenied(p: RightsProfileDef, cmd: Record<string, unknown>): { id: string; category: DenyCategory } | null {
  for (const k of [s(cmd.cmd), s(cmd.intent)]) if (k && p.intents[k]) return { id: k, category: p.intents[k]! };
  return null;
}

export interface ProfileContext { readonly agent: string; readonly by: string; readonly why?: string }
const denied = (id: string, why: string, line: string, to: string): RightOutcome => ({ status: 'denied', id, why, line, refs: [], to });
const deciderOf = (p: RightsProfileDef, r: ProfileDenyRule): string => r.to ?? p.decider[r.category];

/** DENY-TO-DECIDER (coordinator 12-01): a denied command's cards — ONE decision card to the deny category's decider (the profile:
 *  OP · CROWN for its own rows) ⊕ the agent's L0 as I (info) when it is not the decider. Pure. */
export function denyCards(o: Extract<RightOutcome, { status: 'denied' }>, l0: string): Array<{ to: string; kind: 'request' | 'info' }> {
  const to = (o.to ?? l0).toUpperCase(); const sup = l0.toUpperCase();
  return [{ to, kind: 'request' }, ...(sup && sup !== to ? [{ to: sup, kind: 'info' as const }] : [])];
}

/** One voice command → denied / refused / done · null = neither the profile's nor a table's command. Never throws. */
export async function runProfileCommand(eff: EffectiveRights, cmd: Record<string, unknown>, ports: ProfilePorts, ctx: ProfileContext, tablePorts?: RightsPorts): Promise<RightOutcome | null> {
  const p = eff.profile; const id = s(cmd.cmd);
  const sem = intentDenied(p, cmd);
  if (sem) {
    const to = p.deny.find(r => r.id === sem.id)?.to ?? p.decider[sem.category];
    return denied(sem.id, `${sem.category} — ${to} 결정`, `${sem.id}: 거부 목록 ${sem.id}(${sem.category} · 의미 범주) — 실행 안 함 → ${to} 카드`, to);
  }
  if (id === 'run') return runArgv(eff, cmd, ports, ctx);
  if (id === 'write') return runWrite(p, cmd, ports, ctx);
  for (const t of eff.tables) {
    if (!tablePorts) break;
    const r = await runRight(t, cmd, tablePorts);
    if (r) return r;
  }
  return null;
}

async function runArgv(eff: EffectiveRights, cmd: Record<string, unknown>, ports: ProfilePorts, ctx: ProfileContext): Promise<RightOutcome> {
  const p = eff.profile;
  const argv = Array.isArray(cmd.argv) ? cmd.argv.map(x => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '')) : [];
  let hosts: readonly string[] = [];
  try { hosts = ports.hosts(); } catch { hosts = []; }
  const c = checkArgv(p, argv, hosts);
  const short = cut(c.text, 120);
  if (c.verdict === 'refuse') return { status: 'refused', id: 'run', line: `run «${short}»: ${c.why}`, refs: [] };
  if (c.verdict === 'deny') {
    // a guarded rule denies only when its guard says so — a guard that is absent or throws denies (fail closed)
    const notices: RightNotice[] = [];
    const firm: Array<{ readonly rule: ProfileDenyRule; readonly verdict: GuardVerdict }> = [];
    for (const r of c.rules) {
      if (!r.guard) { firm.push({ rule: r, verdict: { deny: true } }); continue; }
      let v: GuardVerdict;
      try {
        if (!ports.guard) v = { deny: true };
        else {
          const raw = ports.guard(r.guard, c.text);
          v = typeof raw === 'boolean' ? { deny: raw } : raw;
        }
      } catch { v = { deny: true }; }
      if (v.deny) firm.push({ rule: r, verdict: v });
      else if (v.warn) notices.push(v.warn);
    }
    if (firm.length) {
      const { rule: r, verdict } = firm[0]!;
      const to = verdict.to?.trim().toUpperCase() || deciderOf(p, r);
      const why = verdict.why || r.why;
      return denied(r.id, `${r.category}: ${why} — ${to} 결정`, `run «${short}»: 거부 목록 ${r.id}(${r.category}) — ${why} · 실행 안 함 → ${to} 카드`, to);
    }
    const again = checkArgv({ ...p, deny: p.deny.filter(r => !c.rules.includes(r)) }, argv, hosts);
    if (again.verdict !== 'allow') return again.verdict === 'refuse' ? { status: 'refused', id: 'run', line: `run «${short}»: ${again.why}`, refs: [] }
      : denied(again.rules[0]!.id, again.rules[0]!.why, `run «${short}»: 거부 목록 ${again.rules[0]!.id} → ${deciderOf(p, again.rules[0]!)} 카드`, deciderOf(p, again.rules[0]!));
    const res = execUnit(eff, argv, again, cmd, ports, ctx);
    return res.status === 'done' && notices.length ? { ...res, notices } : res;
  }
  return execUnit(eff, argv, c, cmd, ports, ctx);
}

function execUnit(eff: EffectiveRights, argv: readonly string[], c: Extract<CheckResult, { verdict: 'allow' }>, cmd: Record<string, unknown>, ports: ProfilePorts, ctx: ProfileContext): RightOutcome {
  const p = eff.profile;
  const unit = c.remote?.unit ?? c.unit;
  const base = c.remote ? argv.slice(argv.indexOf(c.remote.host) + 1) : argv;
  const binary = base[0];
  // Nothing here outlives the round that answers with it: the time left is read before each command, the list of commands included.
  const left = (sec: number) => tickTimeoutMs(sec * 1000); // not-policy: seconds to milliseconds
  const late = (): RightOutcome => ({ status: 'refused', id: 'run', line: `run «${cut(c.text, 120)}»: 이번 바퀴에 남은 시간이 없어 시작하지 않았다`, refs: [] });
  if (binary === 'eln' || binary === 'elanous' || unit.id === 'elanous-tree') {
    const tree = unit.id === 'elanous-tree';
    const args = base.slice(tree ? unit.argv.length : 1);
    const timeoutMs = left(p.timeoutSec);
    if (timeoutMs <= 0) return late();
    // Relative PATH entries resolve under the expanded profile cwd. Use the action port for that lookup.
    const table = c.remote || tree || !eff.commands
      ? targetCommands(ports, argv.slice(0, argv.length - args.length), timeoutMs, c.remote ? undefined : p.cwd, c.remote || tree ? undefined : binary)
      : eff.commands(binary!, timeoutMs);
    if (left(p.timeoutSec) <= 0) return late(); // a list cut by the clock is no proof that the command does not exist
    const gap = vocabularyGap(table, args);
    if (gap) return { status: 'refused', id: 'run', line: gap, refs: [] };
  }
  let backup: string | null = null;
  if (unit.backup && !c.remote) {
    try {
      if (unit.backup === 'crontab') backup = ports.backup({ kind: 'crontab' }, p.backupDir);
      else { const i = Number(unit.backup.slice(5)); const f = argv[i < 0 ? argv.length + i : i]; if (f) backup = ports.backup({ kind: 'file', path: f }, p.backupDir); }
    } catch (e) { return { status: 'refused', id: 'run', line: `run «${cut(c.text, 120)}»: 백업 실패(${(e as Error).message.slice(0, 80)}) — 백업 없이 바꾸지 않는다`, refs: [] }; }
  }
  if (unit.paths === 'read') {
    // READ-ROOTS: every path argument resolves under profile.read_roots (credential dirs never are)
    const roots = p.readRoots.map(r => { try { return ports.realPath(r); } catch { return ''; } }).filter(Boolean);
    for (const a of base.slice(unit.argv.length).filter(x => !x.startsWith('-') && !/^\d+$/u.test(x))) { // options and their counts (-n 20) are not paths
      let real = '';
      try { real = ports.realPath(a); } catch { real = ''; }
      if (!real || !roots.some(r => real === r || real.startsWith(`${r}/`))) return { status: 'refused', id: 'run', line: `run «${cut(c.text, 120)}»: ${cut(a, 60)} 는 읽기 뿌리(${p.readRoots.join(' · ')}) 밖`, refs: [] };
    }
  }
  if (unit.content === 'crontab') {
    let why: string | null = null;
    try {
      if (!ports.readFile) throw new Error('readFile 포트 없음');
      const next = ports.readFile(base[unit.argv.length]!);
      const current = backup ? ports.readFile(backup) : '';
      let hosts: readonly string[] = [];
      try { hosts = ports.hosts(); } catch { hosts = []; }
      why = crontabProblem(p, next, current, hosts);
    } catch (e) { why = `crontab 파일을 못 읽는다(${(e as Error).message.slice(0, 60)})`; }
    if (why) {
      const to = p.decider.security;
      return { status: 'denied', id: 'crontab-content', why: `security: crontab 새 줄 재검사 실패 — ${why}`, line: `run «${cut(c.text, 120)}»: 거부 목록 crontab-content(security) — ${why} · 설치 안 함 → ${to} 카드`, refs: [], to };
    }
  }
  const sub = base[unit.argv.length] ?? '';
  const undoTpl = unit.backup === 'crontab' ? (backup ? ['crontab', '{backup}'] : null) : unit.backup?.startsWith('file:') ? (backup ? ['cp', '{backup}', base[Number(unit.backup.slice(5)) < 0 ? base.length + Number(unit.backup.slice(5)) : Number(unit.backup.slice(5))] ?? ''] : null) : unit.undo?.[sub] ?? null;
  const undoLocal = undoTpl ? fillUndo(undoTpl, base, backup) : null;
  const undo = undoLocal && c.remote ? argv.slice(0, argv.indexOf(c.remote.host) + 1).concat(undoLocal) : undoLocal;
  const want = typeof cmd.timeout_sec === 'number' && cmd.timeout_sec > 0 ? cmd.timeout_sec : p.timeoutSec;
  const timeoutMs = left(Math.min(want, p.timeoutMaxSec));
  if (timeoutMs <= 0) return late();
  const t0 = Date.now();
  let r: { rc: number | null; out: string };
  try { r = c.remote || !p.cwd ? ports.exec(argv, timeoutMs) : ports.exec(argv, timeoutMs, p.cwd); } catch (e) { r = { rc: null, out: (e as Error).message }; }
  r = { rc: r.rc, out: maskSecrets(p, r.out ?? '') }; // the one place: ledger · reply · mail read only this
  const ms = Date.now() - t0;
  const at = (ports.now?.() ?? new Date()).toISOString();
  const ref = refOf(ctx.agent, at);
  const row: ProfileLedgerRow = { at, agent: ctx.agent, by: ctx.by, profile: p.id, unit: c.remote ? `ssh:${c.remote.host}:${unit.id}` : unit.id, argv, rc: r.rc, ms,
    why: cut(s(cmd.why) || ctx.why || '', 300), backup, undo, out: tail(r.out ?? '', p.outputMax), ref };
  try { ports.ledger(row, p.ledger); } catch { /* the ledger is the record — a failed write is still reported in the line */ }
  const last = (r.out ?? '').trim().split('\n').filter(Boolean).pop() ?? '';
  const undoText = undo ? ` · 되돌리기 ${cut(undo.join(' '), 100)}` : '';
  if (r.rc !== 0) return { status: 'refused', id: 'run', line: `run «${cut(c.text, 120)}» rc=${r.rc ?? 'timeout'} — ${cut(last, 160)}${backup ? ` · 백업 ${backup}` : ''}`, refs: [ref] };
  return { status: 'done', id: 'run', line: `run «${cut(c.text, 120)}» rc=0${last ? ` — ${cut(last, 160)}` : ''}${backup ? ` · 백업 ${backup}` : ''}${undoText}`, refs: [ref] };
}

function runWrite(p: RightsProfileDef, cmd: Record<string, unknown>, ports: ProfilePorts, ctx: ProfileContext): RightOutcome {
  const path = s(cmd.path); const content = typeof cmd.content === 'string' ? cmd.content : '';
  if (!p.write) return { status: 'refused', id: 'write', line: `write: 프로필 ${p.id} 에 write 가 없다`, refs: [] };
  if (!path || path.includes('\0') || normalize(path).split('/').includes('..')) return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: 경로 꼴이 아니다`, refs: [] };
  let real: string;
  try { real = ports.realPath(path); } catch { return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: 경로를 못 읽는다`, refs: [] }; }
  const roots = p.write.roots.map(r => { try { return ports.realPath(r); } catch { return ''; } }).filter(Boolean);
  if (!roots.some(r => real === r || real.startsWith(`${r}/`))) return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: 쓰기 뿌리(${p.write.roots.join(' · ')}) 밖`, refs: [] };
  const ext = (real.split('/').pop() ?? '').split('.').slice(1).pop()?.toLowerCase() ?? '';
  if (p.write.denyExt.includes(ext) || /^#!/u.test(content) || (p.write.denyPathRe && new RegExp(p.write.denyPathRe, 'u').test(real))) {
    const to = p.decider.security;
    return denied('write-exec', `security: 실행될 수 있는 파일(.${ext || '?'} · #! · 실행 경로)은 쓰지 않는다 — ${to} 결정`, `write ${cut(path, 80)}: 거부 목록 write-exec(security) — 실행 파일·스크립트·그래프·plist 쓰기 · 쓰지 않음 → ${to} 카드`, to);
  }
  if (Buffer.byteLength(content) > p.write.maxBytes) return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: ${p.write.maxBytes}바이트 넘음`, refs: [] };
  const hits = denyHits(p, `write ${real}\n${content}`).filter(r => !r.guard);
  if (hits.length) { const r = hits[0]!; return denied(r.id, `${r.category}: ${r.why} — ${deciderOf(p, r)} 결정`, `write ${cut(path, 80)}: 거부 목록 ${r.id}(${r.category}) — ${r.why} · 쓰지 않음 → ${deciderOf(p, r)} 카드`, deciderOf(p, r)); }
  let backup: string | null;
  try { backup = ports.backup({ kind: 'file', path: real }, p.backupDir); } catch (e) { return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: 백업 실패(${(e as Error).message.slice(0, 80)})`, refs: [] }; }
  const at = (ports.now?.() ?? new Date()).toISOString();
  const ref = refOf(ctx.agent, at);
  let rc = 0; let out = '';
  try { ports.writeFile(real, content); } catch (e) { rc = 1; out = (e as Error).message; }
  const undo = backup ? ['cp', backup, real] : ['mv', real, `${real}.undone`];
  try { ports.ledger({ at, agent: ctx.agent, by: ctx.by, profile: p.id, unit: 'write', argv: ['write', real], rc, ms: 0, why: cut(s(cmd.why) || ctx.why || '', 300), backup, undo, out, ref }, p.ledger); } catch { /* reported below */ }
  if (rc) return { status: 'refused', id: 'write', line: `write ${cut(path, 80)}: 실패 — ${cut(out, 120)}`, refs: [ref] };
  return { status: 'done', id: 'write', line: `write ${cut(path, 80)} ok${backup ? ` · 백업 ${backup}` : ' (새 파일)'} · 되돌리기 ${undo.join(' ')}`, refs: [ref] };
}

/** The voice's «할 수 있는 명령» lines for the profile ⊕ the agent's own tables. */
export function profilePrompt(eff: EffectiveRights): string {
  const p = eff.profile;
  const table = p.allow.some(a => a.argv[0] === 'eln') ? (eff.commands ?? installedCommands)('eln', tickTimeoutMs(p.timeoutSec * 1000) || 1) : null; // not-policy: 1 ms, because no limit at all is what 0 means to a spawn
  const units = p.allow.filter(a => a.argv[0] !== 'eln' || !table
    || (a.argv.length > 1 && !vocabularyGap(table, a.argv.slice(1))));
  const byCat = DENY_CATEGORIES.map(c => `${c}(→ ${p.decider[c]}): ${[...Object.entries(p.intents).filter(([, v]) => v === c).map(([k]) => k), ...p.deny.filter(d => d.category === c).map(d => d.why)].slice(0, 14).join(' · ')}`);
  return [`행동권 프로필 «${p.id}» (graphs/policies/agent-rights/${p.id}.yaml · 조율자급 — 요청을 거절하지 말고 여기서 실행한다):`,
    `- {"cmd":"run","argv":["<명령>","<인자>",…],"why":"…"} — argv 실행(셸 없음 · 파이프·; 금지 → run 여러 개) · 상한 ${p.timeoutSec}s(최대 ${p.timeoutMaxSec}s · "timeout_sec") · 원장 한 줄`,
    ...(table ? [actionPrompt(table)] : []),
    ...units.map(a => `    · ${a.argv.join(' ')}${a.sub ? ` {${a.sub.join('|')}}` : ''} — ${a.describe}${a.backup ? ' (백업 자동)' : ''}`),
    ...(p.write ? [`- {"cmd":"write","path":"<경로>","content":"<새 내용 전체>","why":"…"} — 설정·env 파일 쓰기(뿌리 ${p.write.roots.join(' · ')} · 백업 자동 · 되돌리기 원장)`] : []),
    `거부 목록(실행 0 · 그 범주 결정자에게 카드 1장 ⊕ L0 참조 — 명령으로 넣으면 자동으로 올라간다 · {"cmd":"<의미>"} 도 같다): ${byCat.join(' / ')}`,
    ...eff.tables.map(t => rightsPrompt(t))].join('\n');
}
