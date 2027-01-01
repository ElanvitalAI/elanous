// CODEX-ONLY-MIRROR: a server that gets a loan of the Codex logins and nothing else (first use: the standby HQ, so that it can work when
// HQ is gone). It has logins of its own: a Grok copy replaces `~/.grok/auth.json` whole, and the clean-up of old copies takes away
// `~/.codex/auth.json`. So the tag says it once, and every door that could touch those files asks here.
import { resourceFacts } from './facts.js';
import type { HostFact } from './types.js';

export const CODEX_ONLY_TAG = 'role:codex-only-mirror';
const short = (h: string): string => (h.split('@').pop() ?? '').trim().toLowerCase().split('.')[0] ?? '';

export function isCodexOnlyHost(host: string, hosts: readonly Pick<HostFact, 'host' | 'tags'>[] = resourceFacts().hosts): boolean {
  const key = short(host);
  return !!key && hosts.some(h => short(h.host) === key && !!h.tags?.includes(CODEX_ONLY_TAG));
}

/** What a push to such a server may ask for: Codex, all accounts or some. Another login named by hand refuses the whole push. */
export function codexOnlyAsk<T extends { readonly only?: string }>(host: string, asked: T, codexOnly: boolean): T {
  if (!codexOnly) return asked;
  if (asked.only !== undefined && asked.only.trim() !== 'codex') throw new Error(`${host}: this server receives Codex only (${CODEX_ONLY_TAG})`);
  return { ...asked, only: 'codex' };
}
