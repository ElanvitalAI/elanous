// ASK-THE-DOCTOR, the body's side. A body that is about to end «blocked» asks RUN-DOCTOR once, over the relay it already thinks through.
// The answer is the next step of the same session. No relay, no key, a refusal or a late answer = the body ends as it would have.
import { debug } from '../debug/log.js';
import { askPolicy } from '../kit/ask-doctor/index.js';
import { relayUrlHere } from '../llm/brain-relay/serve-facts.js';
import { BRAIN_RELAY_PATH } from '../llm/brain-relay/server.js';
import type { BlockedVerdict } from './blocked-claim.js';

export interface DoctorQuestion { readonly goal: string; readonly stage: string; readonly tail: string; readonly tried?: string; readonly claim?: string }
export type AskDoctor = (q: DoctorQuestion) => Promise<string | null>;

export function askDoctorHere(deps: { readonly url?: () => string | null | undefined; readonly token?: () => string | undefined; readonly fetch?: typeof fetch } = {}): AskDoctor {
  return async q => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const url = (deps.url ?? relayUrlHere)(), token = (deps.token ?? (() => (require('../config.js') as typeof import('../config.js')).keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN')))();
      if (!url || !token || new URL(url).pathname !== '/') return null;   // a gateway carries brain turns only
      const res = await (deps.fetch ?? fetch)(new URL(`${BRAIN_RELAY_PATH}/ask`, url), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(askPolicy().answerMs + 20_000), // not-policy: the relay's own bound ends first
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ capsule: 'ask-doctor', ...q, tail: q.tail.slice(-8_000) }),
      });
      const said = await res.json() as { way?: string | null; next?: string | null; source?: string; error?: { code?: string } };
      debug.log('capsule.workspace', 'asked-doctor', { goal: q.goal, stage: q.stage, status: res.status, way: said.way ?? null, source: said.source ?? null, code: said.error?.code ?? null });
      return res.ok && typeof said.next === 'string' && said.next ? said.next : null;
    } catch (error) { debug.log('capsule.workspace', 'asked-doctor', { goal: q.goal, stage: q.stage, error: String(error).slice(0, 160) }); return null; }
  };
}

/** One body's end: the first time it says blocked, the doctor is asked before the word is taken. */
export function onceBeforeBlocked(ask: AskDoctor, goal: string | undefined): (text: string, claim: BlockedVerdict) => Promise<BlockedVerdict> {
  let asked = !goal;
  return async (text, claim) => {
    if (asked) return claim;
    asked = true;
    const next = await ask({ goal: goal!, stage: 'before-blocked', tail: text, ...(claim.accept ? { claim: claim.kind } : {}) });
    return next ? { accept: false, next: `You were about to end blocked. RUN-DOCTOR knows this case. Next step: ${next}\nThis step gives you no new permission. When it does not apply here, say why and end as before.` } : claim;
  };
}
