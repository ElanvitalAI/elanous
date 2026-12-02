// MARKET-CORE-GOAL-TAB (0.4.9 P1):
// Nexus HTTP routes for `/v1/space/goals` (list view, start one-line goal -> TA graph run, decide approval card).

import { GOAL_DELIVERABLE_KINDS, type GoalDeliverableKind } from '../../market/goal-tab.js';
import { GoalTabStore, normalizeSpaceId } from '../../market/goal-tab-store.js';
import { jsonResponse } from './json-response.js';
import { SPACE_GOALS_PATH } from './rest-route-paths.js';

export { SPACE_GOALS_PATH };

let cachedDefaultStore: GoalTabStore | null = null;

function defaultStore(): GoalTabStore {
  if (!cachedDefaultStore) cachedDefaultStore = new GoalTabStore();
  return cachedDefaultStore;
}

const VALID_DELIVERABLES = new Set<string>(GOAL_DELIVERABLE_KINDS);

function parseObjectBody(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

/** Route authenticated `/v1/space/goals` requests to the persistent GoalTabStore. */
export async function handleSpaceGoals(req: Request, store: GoalTabStore = defaultStore()): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === SPACE_GOALS_PATH) {
    const querySpace = normalizeSpaceId(url.searchParams.get('spaceId'));
    if (req.method === 'GET') {
      return jsonResponse({ ok: true, spaceId: querySpace, view: store.view(querySpace) });
    }
    if (req.method === 'POST') {
      let parsed: Record<string, unknown> | null;
      try {
        parsed = parseObjectBody(await req.json());
      } catch {
        return jsonResponse({ error: 'bad_request' }, 400);
      }
      if (!parsed) return jsonResponse({ error: 'bad_request' }, 400);
      const goalLine = typeof parsed.goalLine === 'string' ? parsed.goalLine.trim() : '';
      if (!goalLine) return jsonResponse({ error: 'bad_request', reason: 'goalLine required' }, 400);

      let deliverable: GoalDeliverableKind | undefined;
      if (parsed.deliverable !== undefined) {
        if (typeof parsed.deliverable !== 'string' || !VALID_DELIVERABLES.has(parsed.deliverable)) {
          return jsonResponse({ error: 'bad_request', reason: 'invalid deliverable kind' }, 400);
        }
        deliverable = parsed.deliverable as GoalDeliverableKind;
      }
      const pilot = parsed.pilot === true;
      const requireApproval = typeof parsed.requireApproval === 'boolean' ? parsed.requireApproval : undefined;
      const spaceId = normalizeSpaceId(typeof parsed.spaceId === 'string' ? parsed.spaceId : url.searchParams.get('spaceId'));

      const { run, view } = store.startGoal(spaceId, { goalLine, deliverable, pilot, requireApproval });
      return jsonResponse({ ok: true, spaceId, run, view }, 201);
    }
    return jsonResponse({ error: 'method-not-allowed' }, 405);
  }

  const approvalMatch = path.startsWith(`${SPACE_GOALS_PATH}/`)
    ? /^\/([^/]+)\/approval$/.exec(path.slice(SPACE_GOALS_PATH.length))
    : null;
  if (approvalMatch) {
    if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
    let runId: string;
    try {
      runId = decodeURIComponent(approvalMatch[1]!);
    } catch {
      return jsonResponse({ error: 'not-found' }, 404);
    }
    let parsed: Record<string, unknown> | null;
    try {
      parsed = parseObjectBody(await req.json());
    } catch {
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    const decision = parsed?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      return jsonResponse({ error: 'bad_request', reason: 'decision must be approved or rejected' }, 400);
    }
    const by = typeof parsed?.by === 'string' && parsed.by.trim() ? parsed.by.trim() : 'member';
    const spaceId = normalizeSpaceId(typeof parsed?.spaceId === 'string' ? parsed.spaceId : url.searchParams.get('spaceId'));
    const updated = store.decideApproval(spaceId, runId, { decision, by });
    if (!updated.ok) {
      return jsonResponse({ error: updated.code, reason: updated.error }, updated.code === 'not-found' ? 404 : 409);
    }
    return jsonResponse({ ok: true, spaceId, run: updated.run, view: updated.view });
  }

  return jsonResponse({ error: 'not-found' }, 404);
}
