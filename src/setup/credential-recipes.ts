// CRED-RECIPES — one setup flow for grok, Tailscale, GitHub, and codex.
// Service values land only in the user config directory (secrets.json). A recipe
// file, a repo checkout, and the returned receipt never receive a service value.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { getBackend } from '../nexus/config/secrets/index.js';

export const CREDENTIAL_RECIPE_SERVICES = ['grok', 'tailscale', 'github', 'codex'] as const;
export type CredentialRecipeService = (typeof CREDENTIAL_RECIPE_SERVICES)[number];

/** Where each service's value is stored. The id is not a `cred:` slot: rotating
 *  logins (grok, codex) are refused by the slot writer, and these four share one store. */
export const CREDENTIAL_RECIPE_SECRET_IDS: Readonly<Record<CredentialRecipeService, string>> = {
  grok: 'service:grok',
  tailscale: 'service:tailscale',
  github: 'service:github',
  codex: 'service:codex',
};

export interface CredentialRecipeStep {
  readonly id: 'store';
  readonly service: CredentialRecipeService;
  readonly secretId: string;
}

export interface CredentialRecipe {
  readonly schema: 'credential-setup-recipe@1';
  readonly service: CredentialRecipeService;
  readonly steps: readonly [CredentialRecipeStep];
}

export interface CredentialRecipeReceipt {
  readonly ok: true;
  readonly service: CredentialRecipeService;
  readonly secretId: string;
  readonly stored: boolean;
}

export interface CredentialRecipeRunOptions {
  /** Repair off leaves the service unset. The same scene then stays red. */
  readonly repair?: boolean;
}

const SERVICE_SET = new Set<string>(CREDENTIAL_RECIPE_SERVICES);

export function isCredentialRecipeService(service: string): service is CredentialRecipeService {
  return SERVICE_SET.has(service);
}

/** The four recipes. No service value appears in a recipe. */
export function credentialSetupRecipes(): readonly CredentialRecipe[] {
  return CREDENTIAL_RECIPE_SERVICES.map((service) => ({
    schema: 'credential-setup-recipe@1' as const,
    service,
    steps: [{ id: 'store' as const, service, secretId: CREDENTIAL_RECIPE_SECRET_IDS[service] }],
  }));
}

function assertServiceValue(value: string): void {
  if (!value.trim() || value.includes('\0') || value.includes('\n') || value.includes('\r')) {
    throw new Error('ELANOUS_CREDENTIAL_RECIPE_VALUE_INVALID');
  }
}

/**
 * Run one service's setup recipe: write its value into the user-scoped secret
 * store and nothing else. The receipt names the service and the slot, never the value.
 */
export async function runCredentialSetupRecipe(
  service: string,
  value: string,
  options: CredentialRecipeRunOptions = {},
): Promise<CredentialRecipeReceipt> {
  if (!isCredentialRecipeService(service)) throw new Error('ELANOUS_CREDENTIAL_RECIPE_UNKNOWN');
  assertServiceValue(value);
  const secretId = CREDENTIAL_RECIPE_SECRET_IDS[service];
  if (options.repair === false) return { ok: true, service, secretId, stored: false };
  const backend = getBackend('file');
  if (!backend) throw new Error('ELANOUS_CREDENTIAL_RECIPE_BACKEND_UNAVAILABLE');
  await backend.set(secretId, value);
  return { ok: true, service, secretId, stored: true };
}

/** Write the four recipes under the user config directory. Values are not arguments. */
export function writeCredentialSetupRecipes(dir = getElanousConfigDir()): string {
  const root = join(dir, 'recipes', 'credentials');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'services.json');
  writeFileSync(file, `${JSON.stringify({ schema: 'credential-setup-recipes@1', recipes: credentialSetupRecipes() }, null, 2)}\n`, { mode: 0o600 });
  return file;
}
