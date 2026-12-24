import { askedAddress } from './web-value';

/** Origins explicitly named in a request, in first-seen order. */
export function sitesInRequest(say: string): string[] {
  const sites = new Set<string>();
  for (const candidate of say.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
    const address = askedAddress(candidate);
    if (address) sites.add(new URL(address).origin);
  }
  return [...sites];
}
