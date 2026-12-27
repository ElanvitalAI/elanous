// Imports nothing: every start of the CLI asks this first, and a person's command pays only for reading this file.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Which signal marks this process as a test, or null for a real run.
 *  Measured under bun 1.4.2: `bun test` sets NODE_ENV=test unless the caller set another value, and `Bun.main` is the
 *  running test file (argv carries no «test» word). ELANOUS_TEST_HOME is set by the deterministic runner and inherited
 *  by children it spawns. ELANOUS_REMOTE_UNIVERSE=test|sim marks a test/sim parent's child on a worker host. A real CLI/daemon
 *  has none of them. */
export function testProcessSignal(env: NodeJS.ProcessEnv = process.env, main: string | undefined = bunMain()): string | null {
  if (env.NODE_ENV === 'test') return 'NODE_ENV=test';
  if (env.BUN_TEST !== undefined) return 'BUN_TEST';
  if (env.ELANOUS_TEST_RUNNER?.trim()) return 'ELANOUS_TEST_RUNNER';
  if (env.ELANOUS_SIMKIT_RUN_ID?.trim()) return 'ELANOUS_SIMKIT_RUN_ID';
  if (env.ELANOUS_TEST_HOME?.trim()) return 'ELANOUS_TEST_HOME';
  if (env.ELANOUS_SIM_UNIVERSE === '1') return 'ELANOUS_SIM_UNIVERSE=1';
  // REMOTE-CHILD-TEST-UNIVERSE: a test/sim parent's child on a worker host (src/worker/remote-universe.ts) never writes the
  // host's operational ledgers.
  if (env.ELANOUS_REMOTE_UNIVERSE === 'test' || env.ELANOUS_REMOTE_UNIVERSE === 'sim') return `ELANOUS_REMOTE_UNIVERSE=${env.ELANOUS_REMOTE_UNIVERSE}`;
  if (env.ELANOUS_UX_SIM_RUN_ID?.trim()) return 'ELANOUS_UX_SIM_RUN_ID';
  if (main && TEST_FILE.test(main)) return 'Bun.main=test-file';
  return null;
}

function bunMain(): string | undefined {
  try { return (globalThis as { Bun?: { main?: string } }).Bun?.main; } catch { return undefined; }
}
