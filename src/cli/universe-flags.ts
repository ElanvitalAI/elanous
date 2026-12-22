import { configureTestLive, testLiveRequested, type TestLiveFixture } from './test-live-llm.js';
import { resolveInstance } from '../instance/resolve.js';
import { applyConfigDirFlagFromArgv } from './config-dir-flag.js';
import { applyLlmModeFlagFromArgv } from './llm-mode-flag.js';
import { applyTestFlagFromArgv } from './test-flag.js';
import { applyTestStateDirFlagFromArgv } from './test-state-dir-flag.js';
import { capsuleProvenance, requireLiveCapsuleBrain } from '../worker/fleet-capsule-brain.js';

/** Consume the CLI universe flags and pin the inherited LLM mode before command dispatch. */
export function applyCliUniverseFlags(fixture?: TestLiveFixture): void {
  const testStateRoot = applyTestStateDirFlagFromArgv();
  const testRoot = applyTestFlagFromArgv();
  // A state-dir override alone does not tell children whether this CLI selected a test universe.
  if (testStateRoot !== undefined || testRoot !== undefined) process.env.ELANOUS_STATE_DIR_SOURCE = 'test';
  const configRoot = applyConfigDirFlagFromArgv();
  const instance = resolveInstance({
    explicitFlagRoot: configRoot,
    stampedStateDir: process.env.ELANOUS_STATE_DIR,
    installedCopy: false,
  });
  // Keep the instance isolated for seat identity and memory. Only the LLM
  // mode follows the parent for a capsule with matching provenance and a live credential source.
  const liveCapsule = capsuleProvenance({ stage: 'boot', env: process.env, configDir: instance.root })?.root;
  const live = testLiveRequested();
  configureTestLive(instance.kind, fixture);
  applyLlmModeFlagFromArgv(live || testStateRoot !== undefined || testRoot !== undefined
    || (instance.kind === 'test' && !liveCapsule));
  requireLiveCapsuleBrain(process.env);
}
