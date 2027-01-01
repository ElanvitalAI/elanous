// What moving, updating or stopping Elanous would end, as its own service says it. The desktop app asks on its side, and the service command
// (`doctor wsl-work`) asks in Ubuntu, so this part lives in the package both have.
import policy from '../../graphs/policies/desktop-update-without-asking.yaml';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';

/** idle = nothing would end that the person misses · unknown = could not be measured. */
export type UpdateWork = 'idle' | 'terminal' | 'program' | 'answer' | 'unknown';

export interface ServicePane { readonly terminalId: string; readonly cwd: string | null; readonly alive: boolean; readonly shellPid?: number }
export interface ServiceFacts { readonly answers: number; readonly panes: readonly ServicePane[] }

/** What the service on this computer says of itself, with the owner's own key. Null = no answer. */
export async function askService(deps: { fetch?: typeof fetch; baseUrl?: string; key?: string } = {}): Promise<ServiceFacts | null> {
  const base = deps.baseUrl ?? localNexusBaseUrl();
  const key = deps.key ?? readLocalNexusToken();
  if (!base || !key || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) return null; // the key stays on this computer
  const read = async (path: string): Promise<Record<string, unknown>> => {
    const answer = await (deps.fetch ?? fetch)(new URL(path, base), { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(policy.service_wait_ms), redirect: 'error' });
    if (!answer.ok) throw new Error(String(answer.status));
    return await answer.json() as Record<string, unknown>;
  };
  try {
    const { panes, answers } = await read('/v1/desktop/overview');
    if (!Array.isArray(panes)) return null;
    if (typeof answers === 'number') return { answers, panes: panes as ServicePane[] };
    const { sessions } = await read('/v1/sessions/active'); // a service from before the count
    if (!Array.isArray(sessions)) return null;
    return { answers: sessions.filter(row => Number((row as { ageMs?: unknown }).ageMs) < policy.recent_turn_ms).length, panes: panes as ServicePane[] };
  } catch { return null; }
}

/** An open terminal counts as work: what its shell does inside itself is not known here. */
export function serviceWork(facts: ServiceFacts | null): UpdateWork {
  if (!facts) return 'unknown';
  if (facts.answers > 0) return 'answer';
  return facts.panes.some(pane => pane.alive) ? 'terminal' : 'idle';
}
