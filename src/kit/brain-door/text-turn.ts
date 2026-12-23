import type { BrainCandidate, BrainChoice, Tried } from './door.js';
import type { BrainDoor } from './live.js';
import { withCodexAccountOverride } from '../../oauth/codex-account-override.js';

/** One text turn on the brain the door picks: a failure is reported and the next brain asked · none left → an error with every reason. */
export async function doorTextTurn(
  door: Pick<BrainDoor, 'ask' | 'report'>,
  ask: { readonly role: string; readonly candidates?: readonly BrainCandidate[] },
  consumer: string,
  execute: (choice: Extract<BrainChoice, { ok: true }>) => Promise<{ text: string; model: string }>,
  none = `no brain for ${ask.role}`,
): Promise<{ text: string; model: string; tried: string[] }> {
  const tried: Tried[] = [];
  const failures: string[] = [];
  for (;;) {
    const choice = door.ask({ ...ask, tried });
    if (!choice.ok) throw new Error(`${none}: ${choice.refused}${failures.length ? `; tried: ${failures.join(' · ')}` : ''}`);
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
