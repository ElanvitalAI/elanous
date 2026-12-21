import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-browser-policy.js';

const { id_prefix, password_suffix } = (policy as { credentials: { id_prefix: string; password_suffix: string } }).credentials;
export const handlePrefix = id_prefix;

// One exact grant per step, in order. Only the desktop resolves a handle.
// User-owned vault/renewal-recipes.json = [{url, name, selector, fill?: {selector, account?}}].
export function renewalRecipes(vaultDir: string) {
  const file = join(vaultDir, 'renewal-recipes.json');
  const recipes = new Map<string, {url: string; name: string; account?: string; selector: string; operation: 'fill' | 'capture'}[]>();
  if (!existsSync(file)) return recipes;
  for (const { url, name, selector, fill } of JSON.parse(readFileSync(file, 'utf8'))) {
    const target = new URL(url);
    const prefix = id_prefix + target.hostname + ':';
    if (target.protocol !== 'https:' || target.href !== url || target.username || target.password || target.search || target.hash ||
        typeof name !== 'string' || !name.startsWith(prefix) || !/^[A-Za-z][\w.-]*$/.test(name.slice(prefix.length)) ||
        recipes.has(name) || typeof selector !== 'string' || !selector.trim() ||
        (fill !== undefined && (typeof fill?.selector !== 'string' || !fill.selector.trim()))) throw new Error('Invalid renewal recipe');
    const capture = { url, name, selector, operation: 'capture' as const };
    recipes.set(name, fill ? [
      { url, name: id_prefix + target.hostname + password_suffix, selector: fill.selector, account: fill.account, operation: 'fill' }, capture,
    ] : [capture]);
  }
  return recipes;
}
