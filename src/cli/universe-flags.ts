import { resolveInstance } from '../instance/resolve.js';
import { applyConfigDirFlagFromArgv } from './config-dir-flag.js';
import { applyLlmModeFlagFromArgv } from './llm-mode-flag.js';
import { applyTestFlagFromArgv } from './test-flag.js';
import { applyTestStateDirFlagFromArgv } from './test-state-dir-flag.js';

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
  applyLlmModeFlagFromArgv(testStateRoot !== undefined || testRoot !== undefined || instance.kind === 'test');
}
