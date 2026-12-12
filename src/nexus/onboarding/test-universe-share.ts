// TEST-UNIVERSE-NO-TAILNET-SHARE (0.4.12 P1 · security4 authz) — a test or sim universe never publishes its daemon on the
// tailnet unless the caller asks for it on that very command (`--https`).
//
// S: the tailnet share is a switch in config (`global.nexus.pwa.shareTailnet=enabled`) that the daemon re-mounts on every
//    boot (share-auto-mount.ts · pwa-start.ts). C: a test-universe daemon started on a copy of the operational config
//    (a temporary or copied --config-dir) inherited `enabled` and served itself on the tailnet — a capture run exposed it.
// Q: how is that impossible by default, without touching the operational switch? A: the switch is read through the universe:
//    in a test/sim universe it reads `disabled` (the explicit `--https` flag still forces one run) — even if a first-boot
//    answer wrote `enabled` — and `config sync-test` writes `disabled` into the test copy. The operational universe reads its switch as is.
import type { InstanceResolution } from '../../instance/resolve.js';

export type ShareUniverse = 'prod' | 'test' | 'sim';

/** The universe of an instance resolution (the same 4-layer resolver every other universe check uses) ⊕ the sim markers. */
export function shareUniverseOf(resolution: Pick<InstanceResolution, 'kind'>, env: NodeJS.ProcessEnv = process.env): ShareUniverse {
  if (env.ELANOUS_SIM_UNIVERSE === '1' || Boolean(env.ELANOUS_UX_SIM_RUN_ID?.trim())) return 'sim';
  return resolution.kind === 'prod' ? 'prod' : 'test';
}

/** Which universe this process is. An unresolvable instance is treated as test (fail closed — no share). */
export function shareUniverse(env: NodeJS.ProcessEnv = process.env): ShareUniverse {
  try {
    // Loaded on first use, not at module init: instance/current.js reaches back into the CLI and the nexus paths, and a
    // static import from this boot-path module made a cycle that stalled the daemon boot (effectiveInstanceRoot does the same).
    const { resolveCurrentInstance } = require('../../instance/current.js') as typeof import('../../instance/current.js');
    return shareUniverseOf(resolveCurrentInstance(), env);
  } catch { return 'test'; }
}

/** The share switch as this universe may act on it: anything but `disabled` is `disabled` outside production. */
export function switchForUniverse<T extends string>(raw: T, universe: ShareUniverse): T | 'disabled' {
  return universe === 'prod' ? raw : 'disabled';
}
