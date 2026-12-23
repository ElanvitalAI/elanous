// DESKTOP-HOME-FIRST-SCREEN (0.4.5 P0 · 대표 12-03 22:49 «첫 화면부터 들어가고 싶지 않다») — GET /v1/desktop/home: the desktop
// Home in one answer (내부 문서 `DESKTOP-EXPERIENCE` §4). Every panel reads a source that already exists, and says
// which; a panel with no source yet answers `source: null` with the cell that will bring it — never invented rows.
//   Needs you          ← open decisions (the decisions ledger) · closed choices only (2–3 options) · the rest is counted
//   Working now        ← worker registry (working · needs-approval · stalled) ⊕ active Elans (elan ledger · `eln elan ls`)
//                         ⊕ organs at work (organ-event@1 store · `eln organs list`) — each with Watch → the Work view
//   Noticed            ← cross-project memory proposals (desktop-noticed.ts · DESKTOP-NOTICED-CROSS-PROJECT); no source wired → null
// No decision/worker/Elan ledger is written and no tick is started. Noticed alone records a one-time `suggested` event per card.

import type { OpenDecisionLike } from './desktop-home-types.js';
import type { WorkerRegistrySnapshot } from '../worker-registry/types.js';
import type { CrossProjectProposalCard } from '../../context-bus/cross-project-memory.js';
import { noticedItems, type DesktopHomeNoticed } from './desktop-noticed.js';

export const DESKTOP_HOME_PATH = '/v1/desktop/home';

/** Worker states a person would call «working now». */
const WORKING_STATES: ReadonlySet<string> = new Set(['working', 'needs-approval', 'stalled']);

export interface DesktopHomeElan {
  readonly id: string;
  readonly template: string;
  readonly state: string;
  readonly goal: string;
  readonly lastTickAt: string;
  readonly steps: number;
}

export interface DesktopHomeOrgan {
  readonly organ: string;
  readonly title: string;
  readonly captain: string | null;
  readonly done: number;
  readonly total: number;
  readonly needsYou: boolean;
  readonly lastAt: string;
}

export interface DesktopHomeDeps {
  /** Open decisions as GET /v1/decisions?status=open answers them; throws when the ledger cannot be read. */
  readonly listOpenDecisions: () => Promise<readonly OpenDecisionLike[]>;
  readonly workerSnapshot?: () => WorkerRegistrySnapshot;
  /** Every Elan instance row (all templates); throws when the ledger cannot be read. */
  readonly listElans?: () => readonly DesktopHomeElan[];
  /** Organs at work (DESKTOP-ORGAN-WATCH-VIEW): not dissolved · progress n/m from the Work board fold. */
  readonly listOrgans?: () => readonly DesktopHomeOrgan[];
  /** Cross-project proposal cards (DESKTOP-NOTICED-CROSS-PROJECT) — with `stateRoot` (where the suggestion events go). */
  readonly listCrossProjectProposals?: () => readonly CrossProjectProposalCard[];
  readonly stateRoot?: string;
  /** Nexus project id of the card's target folder; absent = the suggestion shows but cannot be used. */
  readonly resolveProjectId?: (card: CrossProjectProposalCard) => string | null;
  /** The project the person has open (Home's destination). Noticed then shows only suggestions for it; absent = all. */
  readonly activeProjectId?: string;
  readonly now?: () => Date;
}

export interface DesktopHomeCard {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly recommended: string | null;
  readonly irreversible: boolean;
}

export interface DesktopHomeWork {
  readonly id: string;
  readonly kind: 'worker' | 'elan' | 'organ';
  readonly title: string;
  /** What it is doing now, in a word or two (worker state · Elan steps). */
  readonly step: string;
  /** The body doing the work (worker kind · «elan»). */
  readonly body: string;
  readonly since: string;
  readonly needsYou: boolean;
  /** A known parent conversation, not a generic fanout or capsule id. */
  readonly sessionId?: string | null;
  /** Where Watch goes (organ rows): the PWA route of the Work view. */
  readonly watch?: string;
}

type Panel<T> =
  | { readonly source: string; readonly ok: true; readonly items: readonly T[]; readonly total: number }
  | { readonly source: string; readonly ok: false; readonly items: readonly []; readonly total: 0; readonly error: string }
  | { readonly source: null; readonly cell: string; readonly ok: true; readonly items: readonly []; readonly total: 0 };

export interface DesktopHomeBody {
  readonly ok: true;
  readonly at: string;
  readonly needsYou: Panel<DesktopHomeCard> & { readonly otherOpen?: number };
  readonly working: { readonly workers: Panel<DesktopHomeWork>; readonly elans: Panel<DesktopHomeWork>; readonly organs?: Panel<DesktopHomeWork> };
  readonly noticed: Panel<DesktopHomeNoticed>;
  readonly graphKindUsage?: { readonly unreadable: number; readonly error?: string; readonly runs: readonly { readonly graphId: string; readonly runId: string; readonly kindUsage: NonNullable<import('../../graph-runner/runner-types.js').GraphRunState['kindUsage']>; readonly kindDistribution: import('../../graph-runner/runner-types.js').GraphRunState['kindDistribution'] }[] };
}

/** Closed, actionable alternatives only. Generic permission prompts are not decision cards. */
export function isClosedChoice(decision: OpenDecisionLike): boolean {
  if (!Array.isArray(decision.options) || decision.options.length < 2 || decision.options.length > 3) return false;
  const options = decision.options;
  if (options.some(option => !option.id?.trim() || !option.label?.trim()) || new Set(options.map(option => option.id)).size !== options.length) return false;
  const permission = /^(approve|approved|allow|continue|yes|reject|decline|deny|cancel|stop|no|승인|허용|계속|예|네|거부|반려|취소|중단|아니요)$/i;
  return !options.every(option => permission.test(option.label.trim()));
}

function card(decision: OpenDecisionLike): DesktopHomeCard {
  const rec = decision.recommendation && 'option' in decision.recommendation ? decision.recommendation : null;
  const why = rec?.why?.trim() || decision.situation?.trim() || decision.scqa?.c?.trim() || '';
  return {
    id: decision.id,
    title: decision.title,
    why: why.split(/\r?\n/, 1)[0] ?? '',
    options: decision.options.map((option) => ({ id: option.id, label: option.label })),
    recommended: rec?.option ?? null,
    irreversible: decision.irreversible === true,
  };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200);

export async function desktopHomeBody(deps: DesktopHomeDeps): Promise<DesktopHomeBody> {
  const now = deps.now?.() ?? new Date();
  let needsYou: DesktopHomeBody['needsYou'];
  try {
    const open = await deps.listOpenDecisions();
    const closed = open.filter(isClosedChoice);
    needsYou = { source: 'decisions', ok: true, items: closed.map(card), total: closed.length, otherOpen: open.length - closed.length };
  } catch (error) {
    needsYou = { source: 'decisions', ok: false, items: [], total: 0, error: message(error) };
  }

  let workers: Panel<DesktopHomeWork>;
  if (!deps.workerSnapshot) workers = { source: 'worker-registry', ok: false, items: [], total: 0, error: 'worker registry is not running' };
  else {
    try {
      const rows = deps.workerSnapshot().workers.filter((row) => WORKING_STATES.has(row.actualState));
      const items = rows.map((row): DesktopHomeWork => ({
        id: row.id,
        kind: 'worker',
        title: (row.goal ?? row.command ?? row.kind).trim().split(/\r?\n/, 1)[0] ?? row.kind,
        step: row.actualState,
        body: row.kind,
        since: row.updatedAt,
        needsYou: row.actualState === 'needs-approval',
        sessionId: (row.kind === 'inline-agent' || row.kind === 'pane-agent') && row.fanout && row.fanout === row.owner ? row.fanout : null,
      }));
      workers = { source: 'worker-registry', ok: true, items, total: items.length };
    } catch (error) {
      workers = { source: 'worker-registry', ok: false, items: [], total: 0, error: message(error) };
    }
  }

  let elans: Panel<DesktopHomeWork>;
  if (!deps.listElans) elans = { source: 'elan-ledger', ok: false, items: [], total: 0, error: 'elan ledger is not wired' };
  else {
    try {
      const items = deps.listElans().filter((row) => row.state === 'active').map((row): DesktopHomeWork => ({
        id: row.id,
        kind: 'elan',
        title: row.goal.trim().split(/\r?\n/, 1)[0] || row.template,
        step: `${row.steps} ${row.steps === 1 ? 'organ' : 'organs'}`,
        body: 'elan',
        since: row.lastTickAt,
        needsYou: false,
        sessionId: null,
      }));
      elans = { source: 'elan-ledger', ok: true, items, total: items.length };
    } catch (error) {
      elans = { source: 'elan-ledger', ok: false, items: [], total: 0, error: message(error) };
    }
  }

  let organs: Panel<DesktopHomeWork> | undefined;
  if (deps.listOrgans) {
    try {
      const items = deps.listOrgans().map((row): DesktopHomeWork => ({
        id: row.organ,
        kind: 'organ',
        title: row.title,
        step: `${row.done}/${row.total}`,
        body: row.captain ?? 'organ',
        since: row.lastAt,
        needsYou: row.needsYou,
        watch: `/work/?organ=${encodeURIComponent(row.organ)}&view=canvas`,
      }));
      organs = { source: 'organ-events', ok: true, items, total: items.length };
    } catch (error) {
      organs = { source: 'organ-events', ok: false, items: [], total: 0, error: message(error) };
    }
  }

  let noticed: Panel<DesktopHomeNoticed> = { source: null, cell: 'DESKTOP-NOTICED-CROSS-PROJECT', ok: true, items: [], total: 0 };
  if (deps.listCrossProjectProposals && deps.stateRoot) {
    try {
      const items = noticedItems({
        stateRoot: deps.stateRoot,
        listProposals: deps.listCrossProjectProposals,
        resolveProjectId: deps.resolveProjectId ?? (() => null),
        readInstructions: () => '',
        writeInstructions: () => undefined,
        now: () => now,
      }, deps.activeProjectId);
      noticed = { source: 'cross-project-memory', ok: true, items, total: items.length };
    } catch (error) {
      noticed = { source: 'cross-project-memory', ok: false, items: [], total: 0, error: message(error) };
    }
  }

  let graphKindUsage: DesktopHomeBody['graphKindUsage'];
  if (deps.stateRoot) {
    try {
      const { sampleGraphRuns } = await import('../../graph-runner/runner.js');
      const ledger = sampleGraphRuns(deps.stateRoot);
      graphKindUsage = { unreadable: ledger.unreadable, runs: ledger.runs.flatMap(run => run.kindUsage ? [{ graphId: run.graphId, runId: run.runId, kindUsage: run.kindUsage, kindDistribution: run.kindDistribution }] : []) };
    } catch {
      graphKindUsage = { unreadable: 0, runs: [], error: 'graph run source unavailable' };
    }
  }
  return {
    ok: true,
    at: now.toISOString(),
    ...(graphKindUsage ? { graphKindUsage } : {}),
    needsYou,
    working: { workers, elans, ...(organs ? { organs } : {}) },
    noticed,
  };
}

export async function handleDesktopHome(req: Request, deps: DesktopHomeDeps & { authorize: (req: Request) => boolean }): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const project = new URL(req.url).searchParams.get('project');
  return Response.json(await desktopHomeBody({ ...deps, ...(project ? { activeProjectId: project } : {}) }), { headers: { 'cache-control': 'no-store' } });
}
