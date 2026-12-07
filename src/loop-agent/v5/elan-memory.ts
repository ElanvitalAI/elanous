// Elan memory — the Elan's own memory device (대표 12-02 22:3x «기억 장치까지») wired onto the existing 3-layer memory port
// (GRAPH-MEMORY-SCOPES · src/graph-runner/graph-memory-port.ts · contract §11 instance · template). No new store:
//   wake  → recall: this instance's rows (a warm Elan keeps its id, so its own episodes come back) ⊕ the template rows of THIS
//           area, ranked against the goal, top-k (template rows capped by max_lessons) → injected into the supervise tick.
//   end   → record: episode · lessons · recipe use · failure shapes (instance layer · TTL = forget_after_d).
//   done  → promote: only lessons of an instance whose done-when passed (approval = the done-when judge) → template layer.
// Area isolation: the memory graph id is `elan.<template>.<area>` — another area's template rows are invisible (contamination 0).
// Where the store lives is the world's answer (ElanWorld.memory) — the nexus memory store or a local root.
import type { GraphMemoryPort, PortMemoryRow } from '../../graph-runner/graph-memory-port.js';

export interface ElanMemoryRow { readonly key: string; readonly text: string; readonly scope: 'instance' | 'template' | 'global' }

export interface ElanMemory {
  readonly graphId: string;
  recall(goal: string, topK: number, maxLessons: number): Promise<readonly ElanMemoryRow[]>;
  record(key: string, text: string): Promise<void>;
  /** Promote this instance's rows with these keys to the template layer (verified lessons only — the caller passed done-when). */
  promote(keys: readonly string[], approvedBy: string): Promise<number | void>;
}

const tokens = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.filter(t => t.length > 1) ?? [];
const DAY_MS = 86_400_000; // not-policy: unit conversion

export function createElanMemory(input: { port: GraphMemoryPort; tenant: string; template: string; area: string; instance: string; forgetAfterD: number; strictRecall?: boolean }): ElanMemory {
  const graphId = `elan.${input.template}.${input.area}`;
  const call = { tenant: input.tenant, graphId, runId: input.instance };
  return {
    graphId,
    async recall(goal, topK, maxLessons) {
      let rows: readonly PortMemoryRow[] = [];
      try { rows = await input.port.read({ ...call, scopes: ['instance', 'template'] }); } catch (error) { if (input.strictRecall) throw error; return []; }
      const q = new Set(tokens(goal));
      const score = (r: PortMemoryRow) => tokens(`${r.key} ${r.text}`).filter(t => q.has(t)).length + (r.key.startsWith('lesson.') ? 1 : 0);
      const template = rows.filter(r => r.scope === 'template').sort((a, b) => score(b) - score(a)).slice(0, maxLessons);
      const own = rows.filter(r => r.scope === 'instance' && r.runId === input.instance);
      return [...template, ...own].sort((a, b) => score(b) - score(a)).slice(0, topK).map(r => ({ key: r.key, text: r.text, scope: r.scope }));
    },
    async record(key, text) {
      await input.port.write({ ...call, nodeId: input.template, key, text, ttlMs: input.forgetAfterD * DAY_MS });
    },
    async promote(keys, approvedBy) {
      let n = 0;
      const own = await input.port.read({ ...call, scopes: ['instance'] });
      for (const key of keys) {
        const src = own.filter(r => r.runId === input.instance && r.key === key).at(-1);
        if (!src) continue;
        await input.port.promote({ ...call, nodeId: input.template, sourceId: src.id, to: 'template', approval: { by: approvedBy } });
        n += 1;
      }
      return n;
    },
  };
}
