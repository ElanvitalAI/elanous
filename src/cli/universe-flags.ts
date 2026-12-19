import { basename } from 'node:path';
import { normRoot, resolveInstance } from '../instance/resolve.js';
import { applyConfigDirFlagFromArgv } from './config-dir-flag.js';
import { applyLlmModeFlagFromArgv } from './llm-mode-flag.js';
import { applyTestFlagFromArgv } from './test-flag.js';
import { applyTestStateDirFlagFromArgv } from './test-state-dir-flag.js';

// The brain receipt carries the subscription route in the model ref. Use the
// router's installation probe without loading backend policy on ordinary CLI boots.
function hasCapsuleAcpBrain(): boolean {
  const { parseAcpModelRef, acpBackendInstalled, ACP_LLM_BACKENDS } =
    require('../llm/acp-llm/backends.js') as typeof import('../llm/acp-llm/backends.js');
  const ref = parseAcpModelRef(process.env.ELANOUS_LLM_MODEL);
  return ref !== null && acpBackendInstalled(ACP_LLM_BACKENDS[ref.backend]);
}

/** Consume the CLI universe flags and pin the inherited LLM mode before command dispatch. */
export function applyCliUniverseFlags(): void {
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
  const stamp = process.env.ELANOUS_STATE_DIR;
  const liveCapsule = process.env.ELANOUS_HARNESS_ENTRANCE === 'fleet-child-harness'
    && process.env.ELANOUS_SIM_UNIVERSE !== '1'
    && !process.env.ELANOUS_UX_SIM_RUN_ID?.trim()
    && process.env.ELANOUS_STATE_DIR_SOURCE === 'derived'
    && basename(instance.root) === '.elanous-test'
    && !!stamp?.trim() && normRoot(stamp) === instance.root
    && (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1'
      || (process.env.ELANOUS_LLM_MODE === 'real'
        && Boolean((require('../oauth/codex-owner-mirror.js') as typeof import('../oauth/codex-owner-mirror.js'))
          .derivedCodexOwnerStorePath()))
      || hasCapsuleAcpBrain());
  applyLlmModeFlagFromArgv(testStateRoot !== undefined || testRoot !== undefined
    || (instance.kind === 'test' && !liveCapsule));
}
