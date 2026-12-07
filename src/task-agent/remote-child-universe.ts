import { isAbsolute } from 'node:path';

export interface RemoteChildUniverse {
  universe: 'test' | 'sim' | 'prod';
  configDir: string;
  treeSha: string;
}

type EnvelopeInput = { universe?: unknown; configDir?: unknown; treeSha?: unknown };

/** Validate both independently supplied envelopes before accepting the child's exact parent identity. */
export function validateRemoteChildUniverse(parent: EnvelopeInput, child: EnvelopeInput): RemoteChildUniverse {
  for (const [name, value] of [['parent', parent], ['child', child]] as const) {
    if (!value || !['test', 'sim', 'prod'].includes(value.universe as string)
      || typeof value.configDir !== 'string' || !isAbsolute(value.configDir)
      || typeof value.treeSha !== 'string' || !/^[0-9a-f]{40}$/.test(value.treeSha)) {
      throw new Error(`Invalid ${name} universe envelope`);
    }
  }
  if (parent.universe !== child.universe || parent.configDir !== child.configDir || parent.treeSha !== child.treeSha) {
    throw new Error('Remote child universe does not match parent');
  }
  return { universe: child.universe as RemoteChildUniverse['universe'], configDir: child.configDir as string, treeSha: child.treeSha as string };
}
