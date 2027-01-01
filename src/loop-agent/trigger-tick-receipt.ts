import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { graphRunPath } from '../graph-runner/runner/state-store.js';

const pathFor = (root: string, graphId: string, runId: string) => `${graphRunPath(graphId, runId, root)}.agent-tick.json`;

/** Reserve the receipt before entering the tick, so a cut can never look like success. */
export function beginAgentTickResult(root: string, agent: string, contextPath = process.env.ELANOUS_GRAPH_CONTEXT): ((skipped: boolean) => void) | undefined {
  if (!contextPath) return undefined;
  const c = JSON.parse(readFileSync(contextPath, 'utf8')) as { graphId?: unknown; runId?: unknown; input?: { graphId?: unknown } };
  if (typeof c.graphId !== 'string' || typeof c.runId !== 'string' || c.input?.graphId !== c.graphId) return undefined;
  const file = pathFor(root, c.graphId, c.runId);
  put(file, agent, null);
  return skipped => put(file, agent, skipped);
}

function put(file: string, agent: string, skipped: boolean | null): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ agent, skipped }));
  renameSync(tmp, file);
}

/**
 * A tick that was cut leaves its reserved receipt behind: that never means success.
 * No receipt at all means the agent's graph does not go through `eln loop agent <id> tick` (the guardian's pulse, the heal loop): such a run
 * has nothing to confirm, so its graph outcome stands as it is. Reading it as «unknown» started those agents again after every good run.
 */
export function readAgentTickResult(root: string, graphId: string, runId: string, agent: string): 'ran' | 'locked' | 'unknown' {
  const file = pathFor(root, graphId, runId);
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ran' : 'unknown'; }
  try {
    const r = JSON.parse(text) as { agent?: unknown; skipped?: unknown };
    return r.agent === agent && typeof r.skipped === 'boolean' ? (r.skipped ? 'locked' : 'ran') : 'unknown';
  } catch { return 'unknown'; }
}
