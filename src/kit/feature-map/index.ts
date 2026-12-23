/**
 * FEATURE-CONTEXT: the context of in-progress features (대표 11-29 22:0x: «피처 단위가 엇갈린 건데 기능 구현의 컨셉까지 봐야
 * 하지 않나 · 그 맥락을 누가 공급하나»).
 *
 * S: when two PRs conflict, the conflict ladder only saw hunks. Which features were behind the two sides (their cell,
 *    intent, done-when, owner, cited docs and decisions, and how far each had got) never reached the resolver or the card.
 * C: every one of those facts already sits in a ledger: the release checklist cell (title · doneCriterion · owner · refs),
 *    the fed-state work events (claimed · pr-opened · done, #40809), and the open PR (its «칸:» line · changed files ·
 *    head, from the governed open-PR snapshot). What was missing was one reader that joins them.
 * A: `featureContext(pr, deps, others?)` joins the three for this PR and its peer PRs (given, or the overlap map's edges
 *    through `deps.overlapPeers` — the pair search is that map's job, `eln land overlap`, never computed twice) and renders a
 *    compact English `block` for the ladder's LLM prompt and its card. There is no new store: everything is computed from the existing ledgers on
 *    every call. The train manager computes the map and supplies it on the landing side. DSP reads the same
 *    map at claim time (FEATURE-OVERLAP-AT-CLAIM, next PR).
 * Three faces: observation = the three ledgers read through their own doors · grounds for judgment = structured fields only
 *   (`cellIdFromBody`, the shared «칸:» parser, plus checklist fields), no wording heuristics · repair and handoff = an
 *   unreadable ledger reads as unknown (fail-open: the ladder runs without context, never blocked by it).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { cellIdFromBody } from '../../pr-tool/census.js';

export type FeatureStage = 'claimed' | 'pr-opened' | 'review' | 'landed' | 'unknown';
export interface Feature { cell: string | null; title: string | null; doneWhen: string | null; owner: string | null; refs: string[] /* doc paths / D-ids cited */; pr: number; author: string | null; stage: FeatureStage; files: string[]; summary: string | null }
export interface FeaturePair { a: Feature; b: Feature; files: string[] /* shared changed files */ }
export interface FeatureContext { self: Feature; overlaps: FeaturePair[]; block: string /* prompt/card text: both cells' intent·done-when · both PR summaries · D-ids · doc refs; '' when nothing known */ }
export interface OpenPrRow { number: number; body: string; title: string; author: string | null; files: string[]; head: string }
export interface FeatureMapDeps {
  openPrs(): OpenPrRow[];
  cell(id: string): { title: string; doneWhen: string | null; owner: string | null; refs: string[] } | null;
  stage(cell: string | null, pr: number): FeatureStage;
  /** Optional seam: the peer PRs of `pr` (later: the edges of the overlap map · `eln land overlap`). Absent → self only. */
  overlapPeers?(pr: number): number[];
  /** Optional policy (tests); default = policy.yaml next to this file. */
  policy?: FeatureMapPolicy;
}

export interface FeatureMapPolicy { blockMaxBytes: number; summaryMaxChars: number; maxOverlaps: number }
export const POLICY_PATH = join(import.meta.dir, 'policy.yaml');

/** policy.yaml → policy. A missing or malformed file throws (the numbers live only there). */
export function loadFeatureMapPolicy(path = POLICY_PATH): FeatureMapPolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const num = (k: string): number => {
    const v = raw?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`feature-map policy: ${k} must be a positive number (${path})`);
    return v;
  };
  if (raw?.schema !== 'feature-map-policy/1') throw new Error(`feature-map policy: schema must be feature-map-policy/1 (${path})`);
  return { blockMaxBytes: num('block_max_bytes'), summaryMaxChars: num('summary_max_chars'), maxOverlaps: num('max_overlaps') };
}

/** The line the ladder's LLM step checks for: two done-when that require the same behaviour differently. */
export const FEATURE_CLASH = 'FEATURE-CLASH';
export const BLOCK_TAIL = `Resolve so BOTH features' intents hold. If the two done-when require the same behaviour differently, do not resolve: answer exactly ${FEATURE_CLASH}.`;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/** PR title ⊕ the first prose line of the body (no marker lines like «칸:», headings, tables or HTML comments). */
function summaryOf(pr: OpenPrRow, max: number): string | null {
  const line = pr.body.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('<!--') && !l.startsWith('>') && cellIdFromBody(l) === null);
  const s = [pr.title.trim(), line].filter(Boolean).join(' — ');
  return s ? clip(s, max) : null;
}

function toFeature(pr: OpenPrRow, deps: FeatureMapDeps, pol: FeatureMapPolicy): Feature {
  const cell = cellIdFromBody(pr.body);
  let c: ReturnType<FeatureMapDeps['cell']> = null;
  try { c = cell ? deps.cell(cell) : null; } catch { c = null; }
  let stage: FeatureStage = 'unknown';
  try { stage = deps.stage(cell, pr.number); } catch { stage = 'unknown'; }
  return { cell, title: c?.title ?? null, doneWhen: c?.doneWhen ?? null, owner: c?.owner ?? null, refs: [...new Set(c?.refs ?? [])],
    pr: pr.number, author: pr.author, stage, files: [...new Set(pr.files)].sort(), summary: summaryOf(pr, pol.summaryMaxChars) };
}

/** Shared changed files of two features (the context block names them · the overlap map owns the pair search). */
const sharedFiles = (a: Feature, b: Feature): string[] => { const bf = new Set(b.files); return a.files.filter(f => bf.has(f)); };

/** One list per deps object while its open-PR list is the same: a pull asks for the context of every overlapping PR, and each one
 *  built the features of all open PRs again (WORK-NEXT-LIGHT 12-22: 617 PRs per context, 30 s of CPU in one `eln work next`). */
const featuresOf = new WeakMap<FeatureMapDeps, { readonly prs: readonly OpenPrRow[]; readonly max: number; readonly list: Feature[] }>();
function features(deps: FeatureMapDeps, pol: FeatureMapPolicy): Feature[] {
  let prs: OpenPrRow[] = [];
  try { prs = deps.openPrs(); } catch { prs = []; }
  const hit = featuresOf.get(deps);
  if (hit && hit.prs === prs && hit.max === pol.summaryMaxChars) return hit.list;
  const list = prs.map(p => toFeature(p, deps, pol)).sort((x, y) => x.pr - y.pr);
  featuresOf.set(deps, { prs, max: pol.summaryMaxChars, list });
  return list;
}

function featureLines(label: string, f: Feature, max: number): string[] {
  return [
    `${label} #${f.pr} [${f.stage}]${f.cell ? ` cell ${f.cell}` : ' (no cell line)'}${f.title ? ` — ${clip(f.title, max)}` : ''}`,
    ...(f.doneWhen ? [`  done-when: ${clip(f.doneWhen, max)}`] : []),
    `  owner: ${f.owner ?? '?'} · author: ${f.author ?? '?'}`,
    ...(f.refs.length ? [`  refs: ${clip(f.refs.join(', '), max)}`] : []),
    ...(f.summary ? [`  PR: ${f.summary}`] : []),
  ];
}
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** The block: this PR's feature, then each overlapping feature (largest shared-file overlap first) while it fits. */
export function renderBlock(self: Feature, overlaps: readonly FeaturePair[], pol: FeatureMapPolicy): string {
  const known = (f: Feature): boolean => !!(f.cell || f.doneWhen || f.refs.length);
  if (!known(self) && !overlaps.some(p => known(p.a) || known(p.b))) return '';
  const head = ['FEATURE CONTEXT (in-progress features behind this conflict)', ...featureLines('This PR', self, pol.summaryMaxChars)];
  let text = head.join('\n');
  const tail = `\n${BLOCK_TAIL}`;
  for (const p of overlaps) {
    const other = p.a.pr === self.pr ? p.b : p.a;
    const part = `\n${[...featureLines('Other PR', other, pol.summaryMaxChars), `  shared files: ${p.files.length ? clip(p.files.join(', '), pol.summaryMaxChars) : '(none · same doc or decision)'}`].join('\n')}`;
    if (bytes(text + part + tail) > pol.blockMaxBytes) break;
    text += part;
  }
  if (bytes(text + tail) > pol.blockMaxBytes) text = Buffer.from(text, 'utf8').subarray(0, Math.max(0, pol.blockMaxBytes - bytes(tail) - 4)).toString('utf8').replace(/�+$/, '') + ' …';
  return text + tail;
}

/**
 * This PR's feature and its peers' (given `others`, else `deps.overlapPeers(pr)`, else none): cell · intent · done-when ·
 * owner · D-ids · docs · PR summary · stage, as one block. null = the PR is not among the open PRs. A peer that is not
 * open (landed · closed) is left out. The pair search itself lives in the overlap map, not here (one computation).
 */
export function featureContext(pr: number, deps: FeatureMapDeps, others?: readonly number[]): FeatureContext | null {
  const pol = deps.policy ?? loadFeatureMapPolicy();
  const all = features(deps, pol);
  const self = all.find(f => f.pr === pr);
  if (!self) return null;
  let peers: readonly number[] = others ?? [];
  if (!others && deps.overlapPeers) { try { peers = deps.overlapPeers(pr); } catch { peers = []; } }
  const overlaps: FeaturePair[] = [];
  for (const n of [...new Set(peers)]) {
    const o = all.find(f => f.pr === n);
    if (!o || o.pr === pr || o.stage === 'landed') continue;
    overlaps.push({ a: self, b: o, files: sharedFiles(self, o) });
  }
  overlaps.sort((x, y) => y.files.length - x.files.length || x.b.pr - y.b.pr);
  const top = overlaps.slice(0, pol.maxOverlaps);
  return { self, overlaps: top, block: renderBlock(self, top, pol) };
}

/** D-ids (decision ids «D-04») a cell's prose cites — the decision ledger's id shape, not a wording heuristic. */
const decisionIds = (text: string | undefined): string[] => [...(text ?? '').matchAll(/\bD-\d{1,4}\b/g)].map(m => m[0]);

/**
 * Live deps over the existing ledgers (read once per deps object):
 *   open PRs  → kit/work-pull/open-pr-pages.ts readAllOpenPrs (the governed open-PR snapshot · kit/gh-governor)
 *   cells     → release-loop/checklist.ts listChecklist(<current version>) (title · doneCriterion · owner · refs · body/source D-ids)
 *   stages    → fed-state/work-event.ts handWorkEvents(readFacts()) (claimed · pr-opened · done) ⊕ the PR's draft flag
 */
export function liveFeatureDeps(o: { repoRoot?: string; slug?: string; /** rows already read (no snapshot refresh) */ openPrs?: () => readonly unknown[] } = {}): FeatureMapDeps {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let prs: OpenPrRow[] | null = null;
  const draft = new Map<number, boolean>();
  let cells: Map<string, { title: string; doneWhen: string | null; owner: string | null; refs: string[] }> | null = null;
  let events: Map<string, Array<{ cell: string; event: string; ref?: string }>> | null = null; // by cell, in ledger order
  return {
    openPrs() {
      if (prs) return prs;
      const pages = require('../work-pull/open-pr-pages.js') as typeof import('../work-pull/open-pr-pages.js');
      const rows = (o.openPrs ? o.openPrs() : pages.readAllOpenPrs({ ...(o.repoRoot ? { cwd: o.repoRoot } : {}), args: o.slug ? ['--repo', o.slug] : [] })) as Array<import('../gh-governor/open-pr-snapshot.js').OpenPrRecord>;
      prs = rows.map(r => { draft.set(r.number, !!r.isDraft); return { number: r.number, body: r.body ?? '', title: r.title ?? '', author: r.author?.login ?? null, files: r.files.map(f => f.path), head: r.headRefOid }; });
      return prs;
    },
    cell(id) {
      if (!cells) {
        cells = new Map();
        const cv = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
        const gt = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
        const graph = cv.readReleaseGraphVersion();
        let version: string | null = graph;
        try { version = cv.resolveCurrentVersion({ hqRoot: dirname(gt.HQ_REPO_DIR), graphVersion: graph }).version; } catch { /* the graph version alone */ }
        if (version) {
          const cl = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
          for (const i of cl.listChecklist(version).items)
            cells.set(i.id, { title: i.title, doneWhen: i.doneCriterion ?? null, owner: i.owner ?? null, refs: [...(i.refs ?? []), ...decisionIds(i.body), ...decisionIds(i.source)] });
        }
      }
      return cells.get(id) ?? null;
    },
    stage(cell, pr) {
      if (!events) {
        const led = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
        const we = require('../../fed-state/work-event.js') as typeof import('../../fed-state/work-event.js');
        events = new Map();
        for (const e of we.handWorkEvents(led.readFacts({ only: we.HAND_WORK_FACTS }).facts)) {
          const row = { cell: e.cell, event: e.event, ...(e.ref ? { ref: e.ref } : {}) };
          const of = events.get(e.cell);
          if (of) of.push(row); else events.set(e.cell, [row]);
        }
      }
      return stageOf((cell ? events.get(cell) : undefined) ?? [], cell, pr, draft.get(pr));
    },
    // The pair search is the overlap map's (kit/feature-overlap · #40886 · `eln land overlap`): read its edges, never recompute.
    // Absent module (before #40886 lands) or any failure → no peers (fail-open: the ladder runs with this PR's context only).
    overlapPeers(pr) {
      try {
        const fo = require('../feature-overlap/live.js') as { liveOverlapPeers?: (pr: number) => number[] };
        return typeof fo.liveOverlapPeers === 'function' ? fo.liveOverlapPeers(pr) : [];
      } catch { return []; }
    },
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}

/**
 * The stage of one open PR's feature: the cell's last work event — done → landed · pr-opened (this PR or any) → review
 * when the PR is out of draft, else pr-opened · claimed → claimed. No event: an open PR is at least pr-opened
 * (review when not a draft) · unknown when the draft flag is unknown too.
 */
export function stageOf(events: ReadonlyArray<{ cell: string; event: string; ref?: string }>, cell: string | null, pr: number, isDraft: boolean | undefined): FeatureStage {
  const mine = cell ? events.filter(e => e.cell === cell && e.event !== 'blocked') : [];
  const last = mine.at(-1);
  const opened = isDraft === undefined ? 'unknown' as const : isDraft ? 'pr-opened' as const : 'review' as const;
  if (!last) return opened;
  if (last.event === 'done') return 'landed';
  if (last.event === 'pr-opened') return isDraft === undefined ? 'pr-opened' : opened;
  if (last.event === 'claimed') return mine.some(e => e.event === 'pr-opened' && e.ref === String(pr)) ? (isDraft === undefined ? 'pr-opened' : opened) : 'claimed';
  return opened;
}
