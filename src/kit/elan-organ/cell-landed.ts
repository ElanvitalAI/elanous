// kit/elan-organ/cell-landed — ORG-SUPPLY-UNDER-TC · TC-STALE-PRESCRIPTION-CLOSE (지시 12-18 13:2x «TC 가 칸 공급부터 착지까지 흐름 전체»).
// S: 12-18 13:2x tc-super-agent «acted-0: 205분 행동 0» — its front-red prescription named WIN-BUNDLED-PWSH7-RUNTIME@0.4.19 (owner DSP ·
//    door `eln work next --seat TC`) for 3355 min, but #47711 had landed at 07:47 KST: the cell was yellow only because its judge
//    receipt was missing. No hand can claim a landed cell — the prescription could never verify, and TC waited on it.
//    The same fact blocked supply: WIN-PWSH7-CHILD-FIRST (P0) waited on that landed predecessor, so hands saw nothing claimable.
// C: the landing is already written on the cell — the assignment evidence and the evidence rows carry «#N MERGED» / «#N 착지» lines
//    (the hands and the land graph write them · BRD reads them) — but nobody turned the line into a fact the organ reads.
// A: one pure reader: a cell's evidence texts → the landed PR (or null). Strict on purpose: a PR number followed by MERGED · landed ·
//    착지 that is not «착지 대기 / 전 / 거절 / 실패 …» (a waiting or refused landing is not a landing).
// 세 얼굴: 관측 = the organ observation's `landedYellow` ⊕ the closed rows' why / 판단 근거 = the evidence line (a claim) ⊕ the measured fact (the land train ledger · main history — r1t m1) /
//   수복과 인계 = a landed cell leaves the hand door (front red · KPI wait) and goes to the judge/evidence lane (JUDGE-BUTLER) ·
//   a predecessor that landed no longer blocks its successor (BRD brd-ready-refill).

const LANDED_LINE = /#(\d{3,})\s*(?:\([^)\n]*\)\s*)?(?:MERGED\b|merged\b|landed\b|착지(?!\s*(?:대기|전|거절|실패|막힘|불가|요청|후보|못|안 ))(?=[\s·,.)]|$))/u;
// #47893 r1t m1: a negated or unfinished landing on the same line is not a landing («#47711 MERGED 아님» · «착지하지 못함» · «not merged»)
const NEGATED = /아님|아니|않|못\s*함|못했|못 했|못함|하지 못|미착지|미병합|not\s+(?:yet\s+)?(?:merged|landed)|never\s+(?:merged|landed)|isn't|wasn't|unmerged/iu;

/** Pure: the first PR a line CLAIMS landed (negated / waiting lines excluded) · null = none. A claim is not a fact — see landedCellsOf. */
export function landedPrOf(texts: ReadonlyArray<string | null | undefined>): number | null {
  for (const t of texts) {
    if (!t) continue;
    for (const line of t.split('\n')) {
      if (NEGATED.test(line)) continue;
      const m = LANDED_LINE.exec(line);
      if (m) return Number(m[1]);
    }
  }
  return null;
}

/** #47893 r1t m1: the measured fact behind a claim — the land train's own ledger (train.done rows' `landed` list · land-graph/train.jsonl
 *  tail) or, failing that, main's history (a squash subject ends «(#N)»). Cached per process (ledger by mtime · git per PR). */
const TRAIN_TAIL_BYTES = 16 * 1024 * 1024; // not-policy: a read bound — ~2 days of train rows on the HQ (42 MB ≈ 5 days · 12-18)
const trainCache = new Map<string, { key: string; prs: Set<number> }>();
export function trainLandedPrs(stateRoot: string): Set<number> {
  const { existsSync, statSync, openSync, readSync, closeSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const p = join(stateRoot, 'land-graph', 'train.jsonl');
  if (!existsSync(p)) return new Set();
  const st = statSync(p); const key = `${st.mtimeMs}:${st.size}`;
  const hit = trainCache.get(p); if (hit?.key === key) return hit.prs;
  const len = Math.min(st.size, TRAIN_TAIL_BYTES); const buf = Buffer.alloc(len);
  const fd = openSync(p, 'r'); try { readSync(fd, buf, 0, len, st.size - len); } finally { closeSync(fd); }
  const prs = new Set<number>();
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.includes('"landed"')) continue;
    try { const r = JSON.parse(line) as { event?: string; landed?: unknown; pr?: unknown }; if (r.event === 'train.done' && Array.isArray(r.landed)) for (const n of r.landed) if (typeof n === 'number') prs.add(n);
      if (r.event === 'train.landed' && typeof r.pr === 'number') prs.add(r.pr); } catch { /* a torn line */ }
  }
  trainCache.set(p, { key, prs });
  return prs;
}
const gitCache = new Map<string, boolean>();
export function gitMainHasPr(pr: number, repo = (require('node:path') as typeof import('node:path')).join(import.meta.dir, '../../..')): boolean {
  const key = `${(require('node:path') as typeof import('node:path')).resolve(repo)}\0${pr}`;
  const c = gitCache.get(key); if (c !== undefined) return c;
  let ok = false;
  for (const ref of ['origin/main', 'main']) {
    const r = Bun.spawnSync(['git', '-C', repo, 'log', '-1', '--format=%H', '--fixed-strings', `--grep=(#${pr})`, ref], { stdout: 'pipe', stderr: 'pipe', timeout: 5_000 }); // not-policy: a read bound
    if (r.exitCode === 0 && r.stdout.toString().trim()) { ok = true; break; }
  }
  if (ok) gitCache.set(key, true); // a negative is re-read next time (main moves)
  return ok;
}
/** The default confirm: the train ledger first, then main's history. */
export const liveLandedConfirm = (stateRoot: string) => (pr: number): boolean => trainLandedPrs(stateRoot).has(pr) || gitMainHasPr(pr);

/** Live: (cell, version) → the landed PR — claimed on the release ledger (features.sqlite: the assignment evidence ⊕ its evidence rows)
 *  AND confirmed by `confirm` (the train ledger · main history) · absent = not landed (or no ledger). */
export function landedCellsOf(stateRoot: string, cells: ReadonlyArray<{ readonly id: string; readonly version: string }>, confirm: (pr: number) => boolean = liveLandedConfirm(stateRoot)): Map<string, number> {
  const out = new Map<string, number>();
  if (!cells.length) return out;
  const { existsSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const p = join(stateRoot, 'release', 'features.sqlite');
  if (!existsSync(p)) return out;
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  const db = new Database(p, { readonly: true });
  try {
    // an older or partial ledger (no evidence table · no evidence column) reads as «not landed» — never an unreadable organ source
    const has = (table: string, col: string): boolean => {
      try { return (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(c => c.name === col); } catch { return false; }
    };
    const a = has('assignments', 'evidence') ? db.query('SELECT evidence FROM assignments WHERE feature_id = ?1 AND version = ?2') : null;
    const e = has('evidence', 'ref') ? db.query('SELECT ref FROM evidence WHERE feature_id = ?1 AND version = ?2') : null;
    if (!a && !e) return out;
    for (const c of cells) {
      const texts = [(a?.get(c.id, c.version) as { evidence: string | null } | null | undefined)?.evidence ?? null,
        ...((e?.all(c.id, c.version) ?? []) as { ref: string | null }[]).map(r => r.ref)];
      const pr = landedPrOf(texts);
      // r1t m1: the evidence line is a claim — only a PR the train ledger / main history confirms counts
      if (pr !== null && confirm(pr)) out.set(`${c.id}@${c.version}`, pr);
    }
  } finally { db.close(); }
  return out;
}
