import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';

export interface ReleaseLineTransition {
  readonly published: string;
  readonly next: string;
}

const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function compareStableParts(left: readonly bigint[], right: readonly bigint[]): number {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
  }
  return 0;
}

/** Parse and validate `releaseLine.transitions` from release-ops policy YAML (fail-closed). */
export function parseReleaseLineTransitions(yamlText: string): readonly ReleaseLineTransition[] {
  const policy = parseYaml(yamlText) as { releaseLine?: { transitions?: unknown } } | null;
  const raw = policy?.releaseLine?.transitions;
  if (!Array.isArray(raw)) throw new Error('release policy missing releaseLine.transitions');
  const seen = new Set<string>();
  const out: ReleaseLineTransition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') throw new Error('invalid release line transition');
    const published = (item as { published?: unknown }).published;
    const next = (item as { next?: unknown }).next;
    if (typeof published !== 'string' || typeof next !== 'string'
      || !STABLE_SEMVER.test(published) || !STABLE_SEMVER.test(next)
      || compareStableParts(published.split('.').map(BigInt), next.split('.').map(BigInt)) >= 0
      || seen.has(published)) {
      throw new Error('invalid release line transition');
    }
    seen.add(published);
    out.push({ published, next });
  }
  return out;
}

/** Version transitions are keyed by the published release, not the wall clock. */
export function releaseLineTransitions(
  policyPath = join(import.meta.dir, '../../packs/release-ops/policy.yaml'),
): readonly ReleaseLineTransition[] {
  try {
    return parseReleaseLineTransitions(readFileSync(policyPath, 'utf8'));
  } catch (error) {
    debug.log('release.release-line-policy', 'read-failed', {
      policyPath,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** Return the policy-declared next release version after `published`, or null when normal patch +1 applies. */
export function policyNextReleaseVersion(
  published: string,
  policyPath = join(import.meta.dir, '../../packs/release-ops/policy.yaml'),
): string | null {
  const hit = releaseLineTransitions(policyPath).find((item) => item.published === published);
  return hit ? hit.next : null;
}
