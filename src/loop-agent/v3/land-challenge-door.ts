// LAND100-10H-CHALLENGE doors for the carrier loop agent (cell LAND100-10H-CHALLENGE · ADMIN 인계 #255174).
//
// S: the board's first line (누적 착지/100 · 10/h 연속 유지) was written by hand; no tick tied it to a measured source.
// C: no new runner · timer · script — the challenge rides the EXISTING tick of the carrier named in
//    graphs/policies/land-challenge.yaml (`carrier: admin` → the obligation-ledger.observe body calls runLandChallenge).
// A: policy (repo) ⊕ where (instance.yaml land_board · land_ledger — private paths, instance side) ⊕ doors (git first-parent read ·
//    ledger jsonl read/append · board first-line tmp+rename) → kit/land-challenge landTick. Unset instance keys = inert.
//
// 세 얼굴: 관측 = the ledger rows (update · update-failed · review) ⊕ the board first line ⊕ the tick facts / 판단 근거 =
//          kit/land-challenge computeLand (r(τ) vs rate · cumulative vs target) / 수복과 인계 = a failure is a row ⊕ a «관측 실패 …
//          미완료» board line; the next tick recomputes from git (idempotent across restarts · reviews once per checkpoint).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { landTick, parseLandPolicy, replaceFirstLine, type LandDoors, type LandPolicy, type LandRow } from '../../kit/land-challenge/index.js';

const REPO = resolve(import.meta.dir, '../../..');
export const LAND_POLICY_PATH = join(REPO, 'graphs', 'policies', 'land-challenge.yaml');
/** The instance keys (in the carrier's instance.yaml) that name the board and the ledger. */
export const LAND_INSTANCE_KEYS = { board: 'land_board', ledger: 'land_ledger' } as const;

/** The policy, or null + why (missing / refused). */
export function readLandPolicy(path = LAND_POLICY_PATH): { policy: LandPolicy | null; why: string | null } {
  try {
    const r = parseLandPolicy(readFileSync(path, 'utf8'));
    return r.policy ? { policy: r.policy, why: null } : { policy: null, why: r.errors.slice(0, 3).join(' · ') };
  } catch (e) { return { policy: null, why: e instanceof Error ? e.message : String(e) }; }
}

/** File doors (real fs) around an injected git read — the live git read is liveLandGit. */
export function fileLandDoors(git: LandDoors['git']): LandDoors {
  return {
    git,
    readLedger(path) {
      try { return { ok: true, text: existsSync(path) ? readFileSync(path, 'utf8') : null }; }
      catch (e) { return { ok: false, why: e instanceof Error ? e.message : String(e) }; }
    },
    appendLedger(path: string, row: LandRow) {
      try {
        mkdirSync(dirname(path), { recursive: true });
        let prefix = '';
        if (existsSync(path)) {
          const prev = readFileSync(path, 'utf8');
          if (prev.length > 0 && !prev.endsWith('\n')) prefix = '\n';
        }
        appendFileSync(path, `${prefix}${JSON.stringify(row)}\n`);
        return null;
      } catch (e) { return e instanceof Error ? e.message : String(e); }
    },
    writeBoardFirstLine(path, line) {
      // only an existing board — a missing file means a wrong path, not a board to create
      if (!existsSync(path)) return `상황판 없음: ${path}`;
      const tmp = `${path}.land-tmp-${process.pid}`;
      try {
        const mode = statSync(path).mode & 0o777; // 출처: #255174 — keep the board's permission bits
        writeFileSync(tmp, replaceFirstLine(readFileSync(path, 'utf8'), line), { mode });
        renameSync(tmp, path);
        return null;
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* none */ }
        return e instanceof Error ? e.message : String(e);
      }
    },
  };
}

/** The live landing read: `git -C <repo> <args>` ⊕ rev-parse of the ref (repo = the throughput controller's resolver). */
export function liveLandGit(ref: string): LandDoors['git'] {
  return (args) => {
    const { resolveDevRepoRoot } = require('../../loops/throughput-controller-live.js') as typeof import('../../loops/throughput-controller-live.js');
    const repo = resolveDevRepoRoot();
    if (!repo) return { ok: false, why: `no git repo with ${ref}` };
    const opts = { encoding: 'utf8' as const, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }; // 출처: #255174 — one bounded log read per tick
    const sha = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', ref], opts);
    if (sha.status !== 0 || !sha.stdout.trim()) return { ok: false, why: `rev-parse ${ref} failed: ${(sha.stderr || '').trim().slice(0, 200)}` }; // 출처: #255174 — short reason
    const log = spawnSync('git', ['-C', repo, ...args], opts);
    if (log.status !== 0) return { ok: false, why: `git log failed: ${(log.stderr || '').trim().slice(0, 200)}` }; // 출처: #255174 — short reason
    return { ok: true, lines: log.stdout.split('\n').filter(Boolean), sha: sha.stdout.trim(), repo };
  };
}

/**
 * One challenge step on the carrier's tick. Returns the facts for the tick report ([] = not this carrier / inert).
 * `instance(key)` reads the carrier's instance.yaml (null = unset); `doors` defaults to the live doors.
 */
export function runLandChallenge(agentId: string, instance: (key: string) => string | null, now: Date,
  o: { policy?: () => { policy: LandPolicy | null; why: string | null }; doors?: (p: LandPolicy) => LandDoors } = {}): string[] {
  try {
    const { policy, why } = (o.policy ?? readLandPolicy)();
    if (!policy) return why && existsSync(LAND_POLICY_PATH) ? [`LAND 정책 거부: ${why}`] : [];
    if (policy.carrier !== agentId) return [];
    const board = instance(LAND_INSTANCE_KEYS.board); const ledger = instance(LAND_INSTANCE_KEYS.ledger);
    if (!board || !ledger) return now.getTime() >= policy.startMs ? [`LAND ${policy.challenge}: 상황판·원장 설정 없음(instance ${LAND_INSTANCE_KEYS.board} · ${LAND_INSTANCE_KEYS.ledger}) — 이 호스트에선 쉰다`] : [];
    return landTick(policy, { board, ledger }, (o.doors ?? (p => fileLandDoors(liveLandGit(p.ref))))(policy), now.getTime()).facts;
  } catch (e) {
    // the carrier's own work (the obligations) never stops for the challenge
    return [`LAND 틱 예외: ${e instanceof Error ? e.message : String(e)}`];
  }
}
