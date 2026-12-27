#!/usr/bin/env bun
// MEMBER-SIGNUP-DIGEST-1213 — the HQ half: collect the new signups since the last report, render one message, send it to the
// main ops bot (op-report), advance the cursor. Driven by the nexus trigger graphs/triggers/member-signup-digest.yaml (no cron
// line). Policy = graphs/policies/member-signup-digest.yaml (one source).
//
//   bun scripts/members/signup-digest.ts send --state-dir <dir> [--db <members.sqlite>] [--dry-run] [--now <ISO>]
//
// --db reads a local ledger (tests · sim world) instead of the IAP source. --dry-run prints the message, sends nothing and
// leaves the cursor alone. A failed collect or send exits non-zero and leaves the cursor alone → the next window covers the gap.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectSignups, type SignupDigestRow } from './signup-digest-collect.js';

const REPO = resolve(import.meta.dir, '..', '..');
const POLICY_PATH = join(REPO, 'graphs/policies/member-signup-digest.yaml');
const COLLECTOR_PATH = join(import.meta.dir, 'signup-digest-collect.ts');

export interface SignupDigestPolicy {
  readonly cron: string;
  readonly timeZone: string;
  readonly firstWindowHours: number;
  readonly notifyKind: string;
  readonly maxRows: number;
  readonly source: { readonly mode: 'iap' | 'local'; readonly instance: string; readonly project: string; readonly zone: string;
    readonly dbPath: string; readonly dbCommand: string; readonly timeoutSec: number };
}

export function parseSignupDigestPolicy(text: string): SignupDigestPolicy {
  const raw = Bun.YAML.parse(text) as Record<string, any>;
  const fail = (key: string): never => { throw new Error(`member-signup-digest policy: ${key} is missing or invalid`); };
  const str = (v: unknown, key: string) => (typeof v === 'string' && v.trim() ? v.trim() : fail(key));
  const num = (v: unknown, key: string) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(key));
  if (raw?.privacy?.email !== 'domain-only') fail('privacy.email (must stay domain-only)');
  const mode = raw?.source?.mode;
  if (mode !== 'iap' && mode !== 'local') fail('source.mode');
  return {
    cron: str(raw?.schedule?.cron, 'schedule.cron'),
    timeZone: str(raw?.schedule?.time_zone, 'schedule.time_zone'),
    firstWindowHours: num(raw?.schedule?.first_window_hours, 'schedule.first_window_hours'),
    notifyKind: str(raw?.notify?.kind, 'notify.kind'),
    maxRows: num(raw?.notify?.max_rows, 'notify.max_rows'),
    source: { mode, instance: str(raw.source.instance, 'source.instance'), project: str(raw.source.project, 'source.project'),
      zone: str(raw.source.zone, 'source.zone'), dbPath: str(raw.source.db_path, 'source.db_path'), dbCommand: str(raw.source.db_command, 'source.db_command'),
      timeoutSec: num(raw.source.timeout_sec, 'source.timeout_sec') },
  };
}

export function loadSignupDigestPolicy(path = POLICY_PATH): SignupDigestPolicy {
  return parseSignupDigestPolicy(readFileSync(path, 'utf8'));
}

const kst = (iso: string, withDate: boolean) => {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour12: false,
    ...(withDate ? { month: '2-digit', day: '2-digit' } : {}), hour: '2-digit', minute: '2-digit' }).format(at);
};
const SOURCE_LABEL: Record<SignupDigestRow['source'], string> = { referral: '추천', code: '코드', direct: '직접' };

/** One message. 0 rows = the one line «새 가입 0». Never carries an e-mail local part (rows only hold the domain). */
export function renderSignupDigest(rows: readonly SignupDigestRow[], window: { since: string; until: string }, maxRows = 40): string {
  const span = `${kst(window.since, true)} → ${kst(window.until, true)} KST`;
  if (rows.length === 0) return `[회원가입 요약] 새 가입 0 · ${span}`;
  const lines = rows.slice(0, maxRows).map((row) =>
    `· ${row.handle ?? '(핸들 미정)'} · ${kst(row.createdAt, true)} · ${SOURCE_LABEL[row.source]} · @${row.emailDomain}`);
  if (rows.length > maxRows) lines.push(`· 외 ${rows.length - maxRows}명`);
  const by = (s: SignupDigestRow['source']) => rows.filter((r) => r.source === s).length;
  return [`[회원가입 요약] 새 가입 ${rows.length} · ${span}`,
    `유입: 추천 ${by('referral')} · 코드 ${by('code')} · 직접 ${by('direct')}`, ...lines].join('\n');
}

interface Cursor { readonly lastUntil: string }
const isoNow = (ms: number) => new Date(ms).toISOString();

export function readCursor(stateDir: string): Cursor | null {
  const path = join(stateDir, 'cursor.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
  const value = JSON.parse(raw) as { lastUntil?: unknown } | null;
  if (typeof value?.lastUntil !== 'string' || !Number.isFinite(Date.parse(value.lastUntil))) {
    throw new Error(`member-signup-digest cursor is invalid: ${path}`);
  }
  return { lastUntil: value.lastUntil };
}

function writeCursor(stateDir: string, cursor: Cursor): void {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, 'cursor.json');
  writeFileSync(`${path}.tmp`, JSON.stringify(cursor) + '\n');
  renameSync(`${path}.tmp`, path);
}

/** What the member host runs. Its database answers when the members are there (3 = not yet); else the collector on stdin reads the old file. */
export function remoteCollect(source: SignupDigestPolicy['source'], since: string, until: string): string {
  return `PATH="$HOME/.bun/bin:$PATH"; if [ -x ${source.dbCommand} ]; then ${source.dbCommand} signups ${since} ${until} </dev/null; r=$?; [ $r -eq 3 ] || exit $r; fi; `
    + `bun run - collect --since ${since} --until ${until} --db ${source.dbPath}`;
}

/** IAP source: pipe the self-contained collector into `bun run -` on the member host. Only minimized rows come back. */
function collectOverIap(policy: SignupDigestPolicy, since: string, until: string): SignupDigestRow[] {
  const s = policy.source;
  const remote = remoteCollect(s, since, until);
  const r = spawnSync('gcloud', ['compute', 'ssh', s.instance, '--project', s.project, '--zone', s.zone, '--tunnel-through-iap',
    '--quiet', '--command', remote], { input: readFileSync(COLLECTOR_PATH), timeout: s.timeoutSec * 1000, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`collect over IAP failed (rc=${r.status ?? r.signal}): ${String(r.stderr ?? '').split('\n').filter((l) => /ERROR|error/.test(l)).slice(0, 2).join(' | ')}`);
  const line = String(r.stdout).split('\n').reverse().find((l) => l.startsWith('{"schema":1'));
  if (!line) throw new Error('collect over IAP returned no digest line');
  const parsed = JSON.parse(line) as { rows?: SignupDigestRow[] };
  if (!Array.isArray(parsed.rows)) throw new Error('collect over IAP returned no rows');
  return parsed.rows;
}

export interface SendDeps {
  readonly send?: (text: string, kind: string) => boolean | Promise<boolean>;
  readonly now?: () => number;
}

export async function runSend(opts: { stateDir: string; db?: string; dryRun?: boolean; policy?: SignupDigestPolicy }, deps: SendDeps = {}) {
  const policy = opts.policy ?? loadSignupDigestPolicy();
  const nowMs = deps.now?.() ?? Date.now();
  const until = isoNow(nowMs);
  let since = readCursor(opts.stateDir)?.lastUntil;
  if (since === undefined) {
    // First run: seed the cursor with the first window's start BEFORE collecting, so a failed first send retries from
    // the same start instead of a later «now − first_window_hours» (nothing of the first window is ever skipped).
    since = isoNow(nowMs - policy.firstWindowHours * 3_600_000);
    if (!opts.dryRun) writeCursor(opts.stateDir, { lastUntil: since });
  }
  // The source is the policy's (`source.mode`); --db overrides it with a local ledger (tests · sim world).
  const localDb = opts.db ?? (policy.source.mode === 'local' ? policy.source.dbPath : undefined);
  const rows = localDb !== undefined ? collectSignups(localDb, since, until) : collectOverIap(policy, since, until);
  const text = renderSignupDigest(rows, { since, until }, policy.maxRows);
  if (opts.dryRun) return { sent: false, rows: rows.length, text, since, until };
  const outboundAlertModule = new URL('../../src/domains/outbound-alert.js', import.meta.url).href;
  const send = deps.send ?? (async (t: string, k: string) =>
    ((await import(outboundAlertModule)) as { sendOutbound: (text: string, kind: string) => boolean | Promise<boolean> }).sendOutbound(t, k));
  if (!(await send(text, policy.notifyKind))) throw new Error(`notify ${policy.notifyKind} failed — cursor not advanced`);
  writeCursor(opts.stateDir, { lastUntil: until });
  return { sent: true, rows: rows.length, text, since, until };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
  if (argv[0] !== 'send' || !arg('--state-dir')) {
    console.error('usage: signup-digest.ts send --state-dir <dir> [--db <members.sqlite>] [--dry-run] [--now <ISO>]');
    process.exit(2);
  }
  const nowArg = arg('--now');
  try {
    const result = await runSend({ stateDir: arg('--state-dir')!, ...(arg('--db') ? { db: arg('--db')! } : {}), dryRun: argv.includes('--dry-run') },
      nowArg ? { now: () => Date.parse(nowArg) } : {});
    if (argv.includes('--dry-run')) console.log(result.text);
    console.log(`member-signup-digest result=${result.sent ? 'sent' : 'dry-run'} rows=${result.rows} since=${result.since} until=${result.until}`);
  } catch (error) {
    console.error(`member-signup-digest result=fail why=${(error as Error).message}`);
    process.exit(1);
  }
}
