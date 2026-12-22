import type { BrainCandidate, BrainChoice, Tried } from '../brain-door/door.js';
import type { BrainDoor } from '../brain-door/live.js';
import { withCodexAccountOverride } from '../../oauth/codex-account-override.js';

/** Execute only the profile's candidates, letting the shared door select and learn from every attempt. */
export async function captainBrainTurn(
  door: Pick<BrainDoor, 'ask' | 'report'>,
  candidates: readonly BrainCandidate[],
  consumer: string,
  execute: (choice: Extract<BrainChoice, { ok: true }>) => Promise<{ text: string; model: string }>,
  role = 'decompose',
): Promise<{ text: string; model: string; tried: string[] }> {
  const tried: Tried[] = [];
  const failures: string[] = [];
  for (;;) {
    const choice = door.ask({ role, candidates, tried });
    if (!choice.ok) throw new Error(`captain brain unavailable: ${choice.refused}${failures.length ? `; tried: ${failures.join(' · ')}` : ''}`);
    try {
      const result = await (choice.provider === 'codex' && choice.account
        ? withCodexAccountOverride(choice.account, () => execute(choice))
        : execute(choice));
      if (!result.text.trim()) throw new Error('empty response');
      door.report({ candidate: { id: choice.id, provider: choice.provider, account: choice.account }, result: { ok: true }, consumer });
      return { ...result, tried: failures };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      door.report({ candidate: { id: choice.id, provider: choice.provider, account: choice.account }, result: { ok: false, error: message }, consumer });
      tried.push({ id: choice.id, error: message });
      failures.push(`${choice.id}: ${message.slice(0, 160)}`);
    }
  }
}
