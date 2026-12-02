// NEXUS · world guide API — GET /v1/ops/world/guide[?kind=a,b&parent=X] (operator-gated under /v1/ops · read-only).
// An Elan on another host asks the nexus instead of reading files: the latest version · its age · the resolved receptors ·
// capsules · limits · contracts. Writes stay the guardian's signed refresh (`eln world guide refresh`).
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { jsonResponse } from '../../api/json-response.js';
import { isSignalKind, resolveAll, SIGNAL_KINDS, type SignalKind } from './model.js';
import { GuideStore } from './store.js';

export function handleWorldGuideApi(url: URL, stateRoot: string = elanousStateRoot(), now: () => Date = () => new Date()): Response {
  const raw = url.searchParams.get('kind');
  const kinds = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [...SIGNAL_KINDS];
  if (!kinds.every(isSignalKind)) return jsonResponse({ error: 'invalid-kind', kinds: SIGNAL_KINDS }, 400);
  let store: GuideStore | null = null;
  try {
    store = new GuideStore(stateRoot, now);
    const g = store.latest();
    if (!g) return jsonResponse({ error: 'no-guide' }, 404);
    const res = jsonResponse({ version: g.version, adapter: g.adapter, ageMin: g.ageMin, sourceHash: g.sourceHash, at: g.at,
      receptors: resolveAll(g.model, kinds as SignalKind[], { parent: url.searchParams.get('parent') }), model: g.model });
    res.headers.set('cache-control', 'no-store');
    return res;
  } catch { return jsonResponse({ error: 'world-guide-unavailable' }, 503); }
  finally { try { store?.close(); } catch { /* closed */ } }
}
