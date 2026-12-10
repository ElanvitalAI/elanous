// DESKTOP-DIRECTOR-CHAT C3 — the `pr-status` card's data adapters (contract: src/domains/chat-card.ts · chat-card@1).
// · github (default · every user): `gh pr view <n> --json …` → title · head · review · checks · merge.
// · land-train (add-on · only where one runs): `eln pr card <n> --json` (pr-card@1 · pregate receipt · review · train)
//   and, when that door is absent, `eln land graph status --json` (the PR's latest land row) → checks/queue/merge overlay.
// Both read through an injected `run(argv)` (tests pass fakes; no raw state files, no tokens in the card). An adapter that
// fails is named in `source.degraded` and the card renders from the rest — the GitHub card never waits on the add-on.
import { execFile } from 'node:child_process';
import { CHAT_CARD_CONTRACT, PR_STAGES, type ChatCard, type ChatCardAction, type PrStage, type PrStageId, type PrStageState, type PrStatusData } from './chat-card';

export type Run = (argv: string[]) => Promise<string>;
export interface PrStatusAdapter {
  id: string;
  /** Returns the overlay this adapter knows; `null` = nothing to say about this PR (not a failure). */
  read(pr: number, base: PrStatusData | null): Promise<Partial<PrStatusData> & { actions?: ChatCardAction[] } | null>;
}

const TOKEN = /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g;
/** One short reason line for `degraded`; anything token-shaped is masked. */
export function redactReason(e: unknown): string {
  return String(e instanceof Error ? e.message : e).split(/\r?\n/)[0]!.replace(TOKEN, '***').slice(0, 160);
}

/** The default runner: execFile (no shell) · 20 s · stdout only. */
export const execRun: Run = (argv) => new Promise((resolve, reject) => {
  execFile(argv[0]!, argv.slice(1), { timeout: 20_000, maxBuffer: 4 << 20 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

const stage = (id: PrStage['id'], state: PrStageState, detail?: string): PrStage => (detail ? { id, state, detail } : { id, state });

// ── GitHub ───────────────────────────────────────────────────────────────────────────────────────────────────────────
interface GhCheck { status?: string; conclusion?: string; state?: string }
interface GhPr {
  number: number; title: string; url: string; state: string; isDraft?: boolean; headRefOid: string; headRefName?: string;
  reviewDecision?: string | null; statusCheckRollup?: GhCheck[] | null; mergeable?: string;
}
export const GH_PR_FIELDS = 'number,title,url,state,isDraft,headRefOid,headRefName,reviewDecision,statusCheckRollup,mergeable';

export function checksStage(rollup: GhCheck[] | null | undefined): PrStage {
  const rows = rollup ?? [];
  if (!rows.length) return stage('checks', 'none');
  const verdict = (c: GhCheck): 'pass' | 'fail' | 'pending' => {
    const s = (c.conclusion || c.state || '').toUpperCase();
    if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(s)) return 'fail';
    if (c.status && c.status.toUpperCase() !== 'COMPLETED') return 'pending';
    if (['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', ''].includes(s)) return 'pending';
    return 'pass';
  };
  const v = rows.map(verdict); const passed = v.filter(x => x === 'pass').length;
  const detail = `${passed}/${rows.length}`;
  return stage('checks', v.includes('fail') ? 'fail' : v.includes('pending') ? 'pending' : 'pass', detail);
}

export function githubPrData(pr: GhPr): PrStatusData {
  const st = pr.state.toUpperCase();
  const state: PrStatusData['state'] = st === 'MERGED' ? 'merged' : st === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open';
  const rd = (pr.reviewDecision ?? '').toUpperCase();
  const review = rd === 'APPROVED' ? stage('review', 'pass') : rd === 'CHANGES_REQUESTED' ? stage('review', 'fail')
    : rd === 'REVIEW_REQUIRED' ? stage('review', 'pending') : stage('review', 'none');
  const merge = state === 'merged' ? stage('merge', 'pass') : state === 'closed' ? stage('merge', 'skip', 'closed')
    : state === 'draft' ? stage('merge', 'pending', 'draft') : (pr.mergeable ?? '').toUpperCase() === 'CONFLICTING'
      ? stage('merge', 'blocked', 'conflict') : stage('merge', 'pending');
  return {
    number: pr.number, title: pr.title, url: pr.url, state,
    head: { sha: pr.headRefOid, ...(pr.headRefName ? { ref: pr.headRefName } : {}) },
    // GitHub has no queue of its own here: «not used» until an add-on says otherwise.
    stages: [review, checksStage(pr.statusCheckRollup), stage('queue', 'skip'), merge],
    links: [{ label: 'link.pr', href: pr.url }, { label: 'link.checks', href: `${pr.url}/checks` }],
  };
}

export function githubAdapter(run: Run = execRun, opts: { repo?: string; gh?: string } = {}): PrStatusAdapter {
  return {
    id: 'github',
    async read(pr) {
      const out = await run([opts.gh ?? 'gh', 'pr', 'view', String(pr), '--json', GH_PR_FIELDS, ...(opts.repo ? ['--repo', opts.repo] : [])]);
      const data = githubPrData(JSON.parse(out) as GhPr);
      return { ...data, actions: [
        { id: 'open-pr', kind: 'open', label: 'action.open-pr', href: data.url },
        { id: 'open-checks', kind: 'open', label: 'action.open-checks', href: `${data.url}/checks` },
      ] };
    },
  };
}

// ── land train (add-on) ──────────────────────────────────────────────────────────────────────────────────────────────
interface PrCardV1 {
  card?: string; pr?: number; h?: string | null; next?: string;
  receipt?: { s?: string; grade?: string | null }; review?: { s?: string; round?: number | null }; train?: { s?: string; cls?: string | null };
}
interface LandRow { pr: number; head?: string; event?: string; action?: string; cls?: string; why?: string }

/** pr-card@1 (`eln pr card <n> --json`) → the checks/review/queue overlay. */
export function landTrainFromPrCard(c: PrCardV1): Partial<PrStatusData> {
  const stages: PrStage[] = [];
  const rs = (c.review?.s ?? '').toUpperCase();
  if (rs) stages.push(stage('review', rs === 'PASS' ? 'pass' : rs === 'FAIL' ? 'fail' : 'pending', c.review?.round ? `round ${c.review.round}` : undefined));
  const r = (c.receipt?.s ?? 'NONE').toUpperCase();
  if (r !== 'NONE') stages.push(stage('checks', ['GREEN', 'LIGHT_PASS', 'DELTA'].includes(r) ? 'pass' : r === 'RED' ? 'fail' : 'pending', `pregate ${r}`));
  const t = c.train?.s ?? 'none';
  stages.push(t === 'boarded' ? stage('queue', 'pending', 'boarded') : t === 'held' || t === 'parked' ? stage('queue', 'blocked', c.train?.cls ? `${t} · ${c.train.cls}` : t)
    : t === 'done' ? stage('queue', 'pass') : stage('queue', 'none'));
  return { stages, ...(c.next ? { note: c.next.replace(/[\r\n]+/g, ' ').slice(0, 120) } : {}) };
}

/** `eln land graph status --json` latest row → overlay (when the pr-card door is absent). */
export function landTrainFromLandRow(row: LandRow): Partial<PrStatusData> {
  const cls = row.cls ? ` · ${row.cls}` : '';
  const queue = row.event === 'landed' ? stage('queue', 'pass') : row.event === 'refused' ? stage('queue', 'blocked', `refused${cls}`)
    : row.action === 'land' ? stage('queue', 'pending', 'landing') : stage('queue', 'pending', `${row.action ?? 'wait'}${cls}`);
  return { stages: [queue, ...(row.event === 'landed' ? [stage('merge', 'pass')] : [])], ...(row.why ? { note: row.why.replace(/[\r\n]+/g, ' ').slice(0, 120) } : {}) };
}

export function landTrainAdapter(run: Run = execRun, opts: { eln?: string } = {}): PrStatusAdapter {
  const eln = opts.eln ?? 'eln';
  return {
    id: 'land-train',
    async read(pr, base) {
      let overlay: Partial<PrStatusData> | null = null;
      try {
        const c = JSON.parse(await run([eln, 'pr', 'card', String(pr), '--json'])) as PrCardV1;
        if (c.card === 'pr-card@1' && c.pr === pr && (!base || !c.h || base.head.sha.startsWith(c.h))) overlay = landTrainFromPrCard(c);
      } catch { /* door absent on this build → the land ledger view */ }
      if (!overlay) {
        const v = JSON.parse(await run([eln, 'land', 'graph', 'status', '--json'])) as { latest?: LandRow[] };
        const row = (v.latest ?? []).find(r => r.pr === pr && (!base || !r.head || base.head.sha.startsWith(r.head.slice(0, 12))));
        if (!row) return null;
        overlay = landTrainFromLandRow(row);
      }
      return { ...overlay, actions: [{ id: 'ask-why', kind: 'send', label: 'action.ask-why', prompt: `${eln} pr card ${pr}` }] };
    },
  };
}

// ── compose ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The first adapter is the base (must give the full PR); the rest overlay stages/note/actions by stage id. */
export async function buildPrStatusCard(pr: number, adapters: PrStatusAdapter[], now: () => Date = () => new Date()): Promise<ChatCard<PrStatusData> | null> {
  let data: PrStatusData | null = null; const used: string[] = []; const degraded: Array<{ adapter: string; reason: string }> = [];
  const actions: ChatCardAction[] = [];
  for (const a of adapters) {
    try {
      const got = await a.read(pr, data);
      if (!got) continue;
      const { actions: more, ...part } = got;
      if (!data) {
        if (!part.title || !part.url || !part.head || !part.stages) { degraded.push({ adapter: a.id, reason: 'base adapter gave a partial PR' }); continue; }
        data = part as PrStatusData;
      } else {
        const base: PrStatusData = data;
        const byId = new Map<PrStageId, PrStage>(base.stages.map(s => [s.id, s] as const));
        for (const s of part.stages ?? []) byId.set(s.id, s);
        const next: PrStatusData = { ...base, stages: PR_STAGES.map(id => byId.get(id) ?? stage(id, 'none')), ...(part.note ? { note: part.note } : {}) };
        data = next;
      }
      used.push(a.id); for (const x of more ?? []) if (!actions.some(y => y.id === x.id)) actions.push(x);
    } catch (e) { degraded.push({ adapter: a.id, reason: redactReason(e) }); }
  }
  if (!data) return null;
  return { card: CHAT_CARD_CONTRACT, kind: 'pr-status', version: 1, data,
    source: { adapters: used, at: now().toISOString(), ...(degraded.length ? { degraded } : {}) }, actions };
}
