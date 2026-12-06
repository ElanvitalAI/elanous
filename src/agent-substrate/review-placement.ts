// REVIEW-REMOTE-PLACEMENT (대표 12-06 19:0x «리뷰를 다 원격으로 돌리고»). Umbrella: graphs/policies/review-host-caps.yaml placement.
//
// S: POOL-CAPS review_cap says mshq = 0, yet 13 `eln self review` bodies ran on mshq at 18:5x (land graph · review loop ·
//    sub-agents call it locally) — checkout · diff · LLM stream on the HQ box at load 140.
// C: the cap was only read by the heavy-slot gate on the hand hosts; the `self review` door itself never asked where it may run.
// Q: how does every caller get «review on a remote host» without each caller choosing a host?
// A: the door chooses. Before any review work, `self review` reads this host's review_cap (POOL-CAPS — the one switch):
//    cap > 0 → runs here as before · cap 0 → the same argv runs over ssh on the routable hosts (review-host-caps route_purpose)
//    whose cap > 0, least loaded (load1 ÷ ncpu) first; stdout/stderr/exit come back unchanged and the PR's saved review files
//    travel both ways (so `--save` / `--since-review` callers read them here as before). An unreachable host (ssh 255 · no
//    install 126/127) → the next one · none → this call WAITS (no review body runs here) and re-reads the hosts every
//    wait_poll_sec, up to wait_max_min → exit 75 (EX_TEMPFAIL · the caller's retry).
// 세 얼굴: 관측 = debug.log `self-review.placement` (decision · host · rc · waits) / 판단 근거 = POOL-CAPS review_cap ⊕
//          review-host-caps.yaml placement (no number in code) / 수복과 인계 = next host on refusal · wait then EX_TEMPFAIL.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { REVIEW_HOST_CAPS_POLICY_FILE } from '../kit/review-host-caps/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../kit/resource-facts/defaults.js';

export const REVIEW_PLACED_ENV = 'ELANOUS_REVIEW_PLACED';
export const EX_TEMPFAIL = 75;

export interface ReviewPlacementPolicy {
  readonly remoteEntry: string; readonly remoteConfigDir: string; readonly remoteCwd: string;
  readonly sshConnectTimeoutSec: number; readonly hostsTriedMax: number; readonly waitPollSec: number; readonly waitMaxMin: number;
}

const num = (v: unknown, at: string, min: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`review-host-caps: placement.${at} must be a number ≥ ${min}`);
  return v;
};
const str = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`review-host-caps: placement.${at} is required`); return v; };

export function parseReviewPlacementPolicy(doc: unknown): ReviewPlacementPolicy {
  const p = ((doc ?? {}) as Record<string, unknown>).placement as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object') throw new Error('review-host-caps: placement block is required');
  return {
    remoteEntry: str(p.remote_entry, 'remote_entry'), remoteConfigDir: str(p.remote_config_dir, 'remote_config_dir'), remoteCwd: `$HOME/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`, // the host's HQ bare repo (the `eln hq seat` layout)
    sshConnectTimeoutSec: num(p.ssh_connect_timeout_sec, 'ssh_connect_timeout_sec', 1), hostsTriedMax: num(p.hosts_tried_max, 'hosts_tried_max', 1),
    waitPollSec: num(p.wait_poll_sec, 'wait_poll_sec', 1), waitMaxMin: num(p.wait_max_min, 'wait_max_min', 0),
  };
}

export function loadReviewPlacementPolicy(file = REVIEW_HOST_CAPS_POLICY_FILE): ReviewPlacementPolicy {
  return parseReviewPlacementPolicy(parse(readFileSync(file, 'utf8')));
}

export interface PlacementHost { readonly host: string; readonly cap: number | null; readonly load1: number | null; readonly ncpu: number | null;
  /** REVIEW-PLACEMENT-SPREAD: review bodies this HQ already placed there and still waits on (load1 lags a burst by a minute). */
  readonly inflight?: number }

export type ReviewPlacement =
  | { readonly kind: 'local'; readonly why: string }
  | { readonly kind: 'remote'; readonly hosts: readonly string[]; readonly why: string }
  | { readonly kind: 'wait'; readonly why: string };

/** Pure: where does this review body run? `localCap` = this host's POOL-CAPS review_cap (null = no row / unreadable). */
export function decideReviewPlacement(i: { localHost: string; localCap: number | null; hosts: readonly PlacementHost[]; env: NodeJS.ProcessEnv; hostsTriedMax: number }): ReviewPlacement {
  if (i.env[REVIEW_PLACED_ENV] === '1') return { kind: 'local', why: 'placed here by the caller host' };
  // no row = not governed by the switch (dev machines · test universes) — the old behaviour
  if (i.localCap === null) return { kind: 'local', why: `${i.localHost} has no review_cap row` };
  if (i.localCap > 0) return { kind: 'local', why: `${i.localHost} review_cap ${i.localCap}` };
  const perCpu = (h: PlacementHost): number => (typeof h.load1 === 'number' && typeof h.ncpu === 'number' && h.ncpu > 0 ? h.load1 / h.ncpu : Number.POSITIVE_INFINITY);
  // REVIEW-PLACEMENT-SPREAD (12-07 01:2x P0): a burst of reviews (REVIEW-LOOP starts 5–6 at once) all read the same load1 and went to
  // the one least-loaded host (minim5 → held at 2.02/cpu while msb1 sat at 0.40). The order adds what this HQ already placed there
  // (inflight ÷ cap) to load ÷ cpu, and a host whose placed reviews fill its review_cap is skipped this round.
  const busy = (h: PlacementHost): number => (h.inflight ?? 0) / (h.cap as number);
  const ok = i.hosts.filter(h => h.host !== i.localHost && typeof h.cap === 'number' && h.cap > 0 && (h.inflight ?? 0) < h.cap)
    .sort((a, b) => (perCpu(a) + busy(a)) - (perCpu(b) + busy(b)) || a.host.localeCompare(b.host)).slice(0, i.hostsTriedMax).map(h => h.host);
  if (!ok.length) return { kind: 'wait', why: `${i.localHost} review_cap 0 · no routable host with review_cap > 0` };
  return { kind: 'remote', hosts: ok, why: `${i.localHost} review_cap 0 → ${ok.join(' > ')} (load ÷ cpu order)` };
}

/** PR numbers named by the argv (numbers · #N · PR URLs · comma lists) — the saved review files that travel with the call. */
export function prNumbersOf(prArgs: readonly string[]): number[] {
  const out = new Set<number>();
  for (const a of prArgs) for (const t of String(a).split(/[,\s]+/u)) {
    const m = /(?:^#?|\/pull\/)(\d+)\/?$/u.exec(t.trim());
    if (m) out.add(Number(m[1]));
  }
  return [...out];
}

const q = (s: string): string => `'${s.replace(/'/gu, `'\\''`)}'`;
/** A remote path from the policy keeps `$HOME` expandable (double quotes) and nothing else. */
const rpath = (s: string): string => `"${s.replace(/["\\`]/gu, '\\$&')}"`;

/** The remote command: the same `self review` argv, marked as placed (no second hop), in the policy's checkout and universe. */
export function remoteReviewCommand(p: ReviewPlacementPolicy, reviewArgv: readonly string[], overCapAllow: readonly number[] = [], outbox?: string): string {
  // REVIEW-REMOTE-HQ-VERDICTS: the HQ's own grants travel with the call (the remote never reads its seat-state for them)
  // REVIEW-REMOTE-OUTBOX: the body's ledger rows go to this call's outbox (never the review host's ledgers)
  return `cd ${rpath(p.remoteCwd)} && ${REVIEW_PLACED_ENV}=1 ELANOUS_REVIEW_OVERCAP_ALLOW=${q(overCapAllow.join(','))}${outbox ? ` ELANOUS_REVIEW_OUTBOX=${rpath(outbox)}` : ''} ${rpath(p.remoteEntry)} --config-dir ${rpath(p.remoteConfigDir)} self review ${reviewArgv.map(q).join(' ')}`;
}

/** ssh exit codes that mean «this host could not take it» (not a review result): no connection · no install / not runnable. */
export const hostRefused = (rc: number | null): boolean => rc === null || rc === 255 || rc === 126 || rc === 127;

export interface PlacementRunDeps {
  readonly ssh: (host: string, command: string, opts: { input?: Buffer; capture?: boolean }) => { rc: number | null; stdout?: Buffer };
  readonly localFiles: (prs: readonly number[]) => Buffer | null;   // tar of the PR's local saved reviews (null = none)
  readonly takeFiles: (tar: Buffer) => void;                        // unpack remote saved reviews here (newer wins)
  readonly hosts: () => { localCap: number | null; hosts: readonly PlacementHost[] };
  /** REVIEW-REMOTE-HQ-VERDICTS: the caller host's OP over-cap allowlist (traffic.json) · null = none readable (no grant). */
  readonly overCapAllow: () => readonly number[] | null;
  /** REVIEW-REMOTE-OUTBOX: tar of the caller's ledger rows for these PRs (what the body reads before it writes) · null = none. */
  readonly seedOutbox: (prs: readonly number[]) => Buffer | null;
  /** Append the returned rows to the caller's ledgers (exact-row dedupe · retry-safe) and sign/save the JUD rows here. */
  readonly mergeOutbox: (tar: Buffer) => Promise<{ appended: Record<string, number>; jud: Array<{ pr: string; ok: boolean; error?: string }> }>;
  readonly callId: () => string;
  readonly sleep: (ms: number) => void;
  readonly now: () => number;
  readonly log: (event: string, data: Record<string, unknown>) => void;
  /** REVIEW-PLACED-FILES-BACK: one caller-visible line «review placement failed: <why>» (live: stderr — the land train's review
   *  port reads it into its hold reason) — a placement failure never vanishes into «no verdict». */
  readonly fail?: (why: string) => void;
}
export const REVIEW_PLACEMENT_FAILED = 'review placement failed';

/** The argv after `self review` (global options before `self` — e.g. --config-dir — stay with this caller). */
export function selfReviewArgvOf(argv: readonly string[]): string[] {
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === 'self' && argv[i + 1] === 'review') return argv.slice(i + 2);
  return [];
}

/** REVIEW-PLACED-FILES-BACK (12-06 P0): the remote command that tars the PRs' saved review files back. `find -name` with quoted
 *  patterns, never a bare glob — the hosts' login shell is zsh, whose NOMATCH aborted `ls *-N-*.json *-N.json` whenever ONE
 *  pattern matched nothing (`*-N.json` almost always), so no placed review ever came back: the result stayed on the remote,
 *  the HQ train read «no clearing review» and parked 20 PRs every backoff while a re-placed review answered «already stored». */
export function filesBackCommand(remoteDir: string, prs: readonly number[]): string {
  const names = prs.flatMap(n => [`-name '*-${n}-*.json'`, `-name '*-${n}.json'`]).join(' -o ');
  return `cd ${rpath(remoteDir)} 2>/dev/null && find . -maxdepth 1 -type f \\( ${names} \\) 2>/dev/null | sed 's|^\\./||' | tar -cf - -T - 2>/dev/null; true`;
}

/** Run the review where the switch says. Returns null = run it here (local) · a number = the exit code of the placed run. */
export async function placeSelfReview(i: { localHost: string; reviewArgv: readonly string[]; prArgs: readonly string[]; env: NodeJS.ProcessEnv; policy: ReviewPlacementPolicy }, d: PlacementRunDeps): Promise<number | null> {
  const t0 = d.now(); const prs = prNumbersOf(i.prArgs);
  const remoteDir = `${i.policy.remoteConfigDir}/review-results`;
  const back = filesBackCommand(remoteDir, prs);
  for (let round = 0; ; round++) {
    const facts = d.hosts();
    const placed = decideReviewPlacement({ localHost: i.localHost, localCap: facts.localCap, hosts: facts.hosts, env: i.env, hostsTriedMax: i.policy.hostsTriedMax });
    if (round === 0 || placed.kind !== 'wait') d.log('decision', { kind: placed.kind, why: placed.why, round, prs });
    if (placed.kind === 'local') return null;
    if (placed.kind === 'remote') {
      for (const host of placed.hosts) {
        const files = prs.length ? d.localFiles(prs) : null;
        if (files) d.ssh(host, `mkdir -p ${rpath(remoteDir)} && tar -C ${rpath(remoteDir)} -xf - --keep-newer-files 2>/dev/null; true`, { input: files });
        const allow = (d.overCapAllow() ?? []).filter(n => prs.includes(n));
        // REVIEW-REMOTE-OUTBOX: a per-call outbox seeded with the caller's rows for these PRs
        const outbox = `${i.policy.remoteConfigDir}/review-outbox/${d.callId()}`;
        const seed = d.seedOutbox(prs);
        d.ssh(host, `mkdir -p ${rpath(outbox)}${seed ? ` && tar -C ${rpath(outbox)} -xf -` : ''}`, seed ? { input: seed } : {});
        const r = d.ssh(host, remoteReviewCommand(i.policy, i.reviewArgv, allow, outbox), {});
        if (hostRefused(r.rc)) { d.log('host-refused', { host, rc: r.rc }); d.ssh(host, `rm -rf ${rpath(outbox)}`, {}); continue; }
        if (prs.length) {
          const got = d.ssh(host, back, { capture: true });
          if (got.stdout && got.stdout.length > 0) {
            try { d.takeFiles(got.stdout); } catch (e) {
              d.log('files-back-failed', { host, error: String(e).slice(0, 160) });
              d.fail?.(`review files from ${host} could not be unpacked here (${String(e).slice(0, 120)})`);
            }
          } else d.fail?.(`no review file came back from ${host} (remote rc ${r.rc})`);
        }
        let rc = r.rc ?? 1;
        const rows = d.ssh(host, `cd ${rpath(outbox)} 2>/dev/null && tar -cf - . 2>/dev/null; true`, { capture: true });
        if (rows.stdout && rows.stdout.length > 0) {
          try {
            const m = await d.mergeOutbox(rows.stdout);
            d.log('outbox-merged', { host, appended: m.appended, jud: m.jud });
            if (m.jud.some(j => !j.ok)) rc = rc || 1; // a JUD verdict not signed / saved here is a failed save
          } catch (e) { d.log('outbox-merge-failed', { host, error: String(e).slice(0, 160) }); rc = rc || 1; }
        }
        d.ssh(host, `rm -rf ${rpath(outbox)}`, {});
        d.log('done', { host, rc, ms: d.now() - t0 });
        return rc;
      }
    }
    if (d.now() - t0 >= i.policy.waitMaxMin * 60_000) {
      d.log('wait-expired', { waitedMs: d.now() - t0, prs });
      d.fail?.(`no remote review host free for ${Math.round((d.now() - t0) / 60_000)} min (review_cap 0 here)`);
      return EX_TEMPFAIL;
    }
    d.log('wait', { round, why: placed.why, pollSec: i.policy.waitPollSec });
    d.sleep(i.policy.waitPollSec * 1000);
  }
}

/** REVIEW-PLACEMENT-SPREAD: the review bodies this host placed and still waits on — its own `ssh <host> … ELANOUS_REVIEW_PLACED=1 …`
 *  processes (one per placed review · gone when the review returns). Unreadable process table = none (the load order alone). */
export function placedReviewsByHost(psText?: string): Map<string, number> {
  const out = new Map<string, number>();
  let text = psText;
  if (text === undefined) {
    try {
      const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
      const r = spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      text = r.status === 0 ? String(r.stdout ?? '') : '';
    } catch { text = ''; }
  }
  for (const line of text.split('\n')) {
    if (!line.startsWith('ssh ') || !line.includes(`${REVIEW_PLACED_ENV}=1`) || !/\bself review\b/.test(line)) continue;
    // ssh [-T] [-o k=v]… <host> <command>: the first word after the options
    const words = line.split(/\s+/); let k = 1;
    while (k < words.length && words[k]!.startsWith('-')) k += words[k] === '-o' ? 2 : 1;
    const host = words[k]; if (host) out.set(host, (out.get(host) ?? 0) + 1);
  }
  return out;
}

/** Live ports (ssh · tar · POOL-CAPS ⊕ resource facts · this host's world name). */
export function livePlacementDeps(stateRoot: string): PlacementRunDeps & { localHost: string } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const { mkdirSync, readdirSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { thisHost } = require('../kit/brain-door/live.js') as typeof import('../kit/brain-door/live.js');
  const rhc = require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js');
  const { reviewCapsOf } = require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js');
  const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
  const policy = loadReviewPlacementPolicy();
  const localDir = join(stateRoot, 'review-results');
  const localHost = thisHost();
  return {
    localHost,
    ssh: (host, command, o) => {
      const r = spawnSync('ssh', ['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${policy.sshConnectTimeoutSec}`, host, command],
        { input: o.input, stdio: [o.input ? 'pipe' : 'ignore', o.capture || o.input ? 'pipe' : 'inherit', o.input || o.capture ? 'ignore' : 'inherit'], maxBuffer: 64 * 1024 * 1024 });
      return { rc: r.status, ...(o.capture && r.stdout ? { stdout: r.stdout as Buffer } : {}) };
    },
    localFiles: (prs) => {
      let names: string[] = [];
      try { names = readdirSync(localDir).filter(n => prs.some(p => n.endsWith(`-${p}.json`) || n.includes(`-${p}-`))); } catch { return null; }
      if (!names.length) return null;
      const r = spawnSync('tar', ['-C', localDir, '-cf', '-', ...names], { maxBuffer: 64 * 1024 * 1024 });
      return r.status === 0 && r.stdout ? (r.stdout as Buffer) : null;
    },
    takeFiles: (tar) => {
      mkdirSync(localDir, { recursive: true });
      const r = spawnSync('tar', ['-C', localDir, '-xf', '-', '--keep-newer-files'], { input: tar });
      if (r.status !== 0) throw new Error(`tar rc ${r.status}`);
    },
    hosts: () => {
      let localCap: number | null = null; let hosts: PlacementHost[] = [];
      try {
        const inputs = rhc.liveReviewHostCapsInputs(stateRoot);
        if (inputs) {
          const caps = reviewCapsOf(JSON.parse(readFileSync(rhc.resolveSeatPath(inputs.policy.poolCapsFile), 'utf8'))) ?? {};
          localCap = typeof caps[localHost] === 'number' ? caps[localHost]! : null;
          const placed = placedReviewsByHost();
          hosts = inputs.hosts.map(h => ({ host: h.host, cap: h.cap, load1: h.load1, ncpu: h.ncpu, inflight: placed.get(h.host) ?? 0 }));
        }
      } catch { /* unreadable switch → local (no row) */ }
      return { localCap, hosts };
    },
    overCapAllow: () => (require('./self-review-cli.js') as typeof import('./self-review-cli.js')).readOpReviewOverCapAllow(),
    seedOutbox: (prs) => seedOutboxTar(stateRoot, prs),
    mergeOutbox: async (tar) => {
      const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
      const dir = mkdtempSync(join(require('node:os').tmpdir(), 'review-outbox-'));
      try {
        const x = spawnSync('tar', ['-C', dir, '-xf', '-'], { input: tar });
        if (x.status !== 0) throw new Error(`tar rc ${x.status}`);
        const appended = mergeOutboxRows(dir, stateRoot);
        const cli = require('./self-review-cli.js') as typeof import('./self-review-cli.js');
        const judRows = readJsonl(join(dir, cli.JUD_SIGN_OUTBOX_FILE)) as unknown as import('./self-review-cli.js').JudSignOutboxRow[];
        const jud = judRows.length ? await cli.applyJudSignOutbox(judRows, { stateRoot, callerSeat: (process.env.ELANOUS_SEAT ?? process.env.ELANOUS_TRACK ?? '').trim() }) : [];
        return { appended, jud };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    callId: () => `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    sleep: (ms) => { Bun.sleepSync(ms); },
    now: () => Date.now(),
    fail: (why) => { try { process.stderr.write(`${REVIEW_PLACEMENT_FAILED}: ${why}\n`); } catch { /* best effort */ } },
    log: (event, data) => { try { debug.log('self-review.placement', event, { localHost, ...data }, { level: event === 'wait-expired' || event === 'host-refused' ? 'warn' : 'info' }); } catch { /* observation only */ } },
  };
}

// ── REVIEW-REMOTE-OUTBOX: the caller's ledgers are the only ones written ─────────────────────────────────────────────────
/** The ledgers a review body writes (relative to an instance root) — the rows that travel back to the caller. */
export const OUTBOX_LEDGERS = ['stage-ledger/review.jsonl', 'review-results/waiver-events.jsonl', 'feature-overlap/hot-records.jsonl'] as const;

function readJsonl(path: string): Array<Record<string, unknown>> {
  try { return readFileSync(path, 'utf8').split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } }); } catch { return []; }
}

/** Does a ledger row belong to one of these PRs? (stage rows `pr` · waiver `target pr:N` · hot rows name the PR anywhere) */
export function rowForPrs(line: string, prs: readonly number[]): boolean {
  return prs.some(n => line.includes(`"pr":${n},`) || line.includes(`"pr":${n}}`) || line.includes(`"pr":"${n}"`) || line.includes(`"pr:${n}"`) || new RegExp(`\\b${n}\\b`, 'u').test(line));
}

/** Seed: the caller's rows of these PRs, so the body reads what the caller's ledgers say (a tar · null = no rows). */
export function seedOutboxTar(stateRoot: string, prs: readonly number[]): Buffer | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { join, dirname } = require('node:path') as typeof import('node:path');
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  if (!prs.length) return null;
  const dir = mkdtempSync(join(require('node:os').tmpdir(), 'review-seed-'));
  try {
    let any = false;
    for (const rel of OUTBOX_LEDGERS) {
      let text = ''; try { text = readFileSync(join(stateRoot, rel), 'utf8'); } catch { continue; }
      const lines = text.split('\n').filter(l => l.trim() && rowForPrs(l, prs));
      if (!lines.length) continue;
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), `${lines.join('\n')}\n`); any = true;
    }
    if (!any) return null;
    const t = spawnSync('tar', ['-C', dir, '-cf', '-', '.'], { maxBuffer: 64 * 1024 * 1024 });
    return t.status === 0 && t.stdout ? (t.stdout as Buffer) : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Append each outbox ledger row the caller's ledger does not already hold (exact row · a seeded row is already there ·
 *  a retried merge appends nothing). Returns the rows appended per ledger. */
export function mergeOutboxRows(outboxDir: string, stateRoot: string): Record<string, number> {
  const { appendFileSync, mkdirSync } = require('node:fs') as typeof import('node:fs');
  const { join, dirname } = require('node:path') as typeof import('node:path');
  const out: Record<string, number> = {};
  for (const rel of OUTBOX_LEDGERS) {
    let text = ''; try { text = readFileSync(join(outboxDir, rel), 'utf8'); } catch { continue; }
    const rows = text.split('\n').filter(l => l.trim());
    if (!rows.length) continue;
    const target = join(stateRoot, rel);
    let have = new Set<string>(); try { have = new Set(readFileSync(target, 'utf8').split('\n').filter(l => l.trim())); } catch { /* new ledger */ }
    const fresh = rows.filter(l => { if (have.has(l)) return false; have.add(l); return true; });
    if (!fresh.length) { out[rel] = 0; continue; }
    mkdirSync(dirname(target), { recursive: true });
    appendFileSync(target, `${fresh.join('\n')}\n`);
    out[rel] = fresh.length;
  }
  return out;
}
