// A scene run started by a test without a settings folder gets a disposable one before it loads the CLI (test-cli-boot.ts asks for it).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { prodInstanceRoot } from '../instance/resolve.js';

export function bootstrapSimUniverse(argv: readonly string[], env: NodeJS.ProcessEnv): void {
  if (argv[2] !== 'sim' || argv[3] !== 'run') return;
  // An explicit config selection belongs to the caller and must still pass the usual guard.
  if (argv.some(arg => arg === '--config-dir' || arg.startsWith('--config-dir=') || arg === '--test-state-dir' || arg.startsWith('--test-state-dir='))) return;
  const parent = join(homedir(), '.cache');
  if (isInsideOpsRoot(parent) || isInsideOpsRoot(parent, [prodInstanceRoot()])) return;
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(parent, 'elanous-sim-boot-'));
  env.ELANOUS_STATE_DIR = root;
  env.ELANOUS_STATE_DIR_SOURCE = 'test';
  process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best-effort cleanup */ } });
}
