import policy from '../../../graphs/policies/studio-mcp.yaml';
import compute from '../../../graphs/policies/compute-grant.yaml';
import product from '../../../graphs/policies/atelier-product.yaml';
import { chatCommands } from './registry.js';

export const atelierServerId: string = product.mcp.server_key;

/** Decode only the known server prefix; command names may themselves contain dots. */
export function studioToolCommand(name: string): string | undefined {
  const raw = name.startsWith('functions.') ? name.slice('functions.'.length) : name;
  for (const separator of ['.', '__']) {
    const prefix = `${atelierServerId}${separator}`;
    if (raw.startsWith(prefix)) return raw.slice(prefix.length).replaceAll('__', '.');
  }
  return undefined;
}

export function isPaidStudioTool(name: string): boolean {
  const command = studioToolCommand(name);
  return command !== undefined && studioCommandPaid(command);
}

/** Only the app commands on the chat list are free; an unlisted command asks. */
export function studioCommandPaid(id: string): boolean {
  return !chatCommands().includes(id);
}

export function studioCommandPrice(id: string): number | undefined {
  const jobs = compute.jobs as Record<string, { usd_per_run?: number }>;
  const source = (policy.prices as Record<string, string>)[id];
  const price = source ? jobs[source]?.usd_per_run : undefined;
  return typeof price === 'number' && Number.isFinite(price) && price >= 0 ? price : undefined;
}
