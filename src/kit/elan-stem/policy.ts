// ELAN-HSC-POOL-2 — canonical policy parse and validation door combining smart-merge and stem pool schemas.
import { loadHematopoiesisPolicy, type HematopoiesisPolicy, type HematopoiesisRecipe } from '../smart-merge/index.js';
import { stemPolicyFrom, type LineageDecl, type StemPolicy } from './index.js';

export { loadHematopoiesisPolicy, stemPolicyFrom };
export type { HematopoiesisPolicy, HematopoiesisRecipe, LineageDecl, StemPolicy };

export interface ValidatedHematopoiesisPolicy {
  readonly policy: HematopoiesisPolicy;
  readonly stem: StemPolicy;
}

/** Parses and validates `hematopoiesis.yaml` against both structural and stem-pool contracts (fails closed on any missing required key). */
export function parseAndValidateHematopoiesisPolicy(
  path: string | URL = new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url),
): ValidatedHematopoiesisPolicy {
  const policy = loadHematopoiesisPolicy(path);
  const stem = stemPolicyFrom(policy);
  return { policy, stem };
}
