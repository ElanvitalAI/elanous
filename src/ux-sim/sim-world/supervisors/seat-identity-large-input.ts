import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seatStateRoot, type SeatIdentity } from '../../../seat/seat-identity.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ID = 'SEAT-IDENTITY-WITHOUT-SEAT-STATE-FU-1A3A461E';
const SEAT = 'SIM-LARGE-INPUT';
const INPUT_BYTES = 256 * 1024;

type ProbeResult =
  | { status: 'completed'; identity: SeatIdentity | null }
  | { status: 'timed-out' | 'probe-failed' };

export type IdentityProbe = (cwd: string, home: string) => ProbeResult | Promise<ProbeResult>;

function probeIdentity(cwd: string, home: string): ProbeResult {
  const modulePath = fileURLToPath(new URL('../../../seat/seat-identity.ts', import.meta.url));
  const child = spawnSync(process.execPath, ['-e', `
    import { resolveSeatIdentity } from ${JSON.stringify(modulePath)};
    const { cwd, home } = await Bun.stdin.json();
    console.log(JSON.stringify(resolveSeatIdentity({ cwd, home, env: {} })));
  `], {
    input: JSON.stringify({ cwd, home }),
    encoding: 'utf8',
    timeout: 2_000, // Bound the synthetic probe so a hung resolver yields a scene failure.
    killSignal: 'SIGKILL',
    env: { NODE_ENV: 'test' },
  });
  if (child.error && 'code' in child.error && child.error.code === 'ETIMEDOUT') return { status: 'timed-out' };
  if (child.status !== 0) return { status: 'probe-failed' };
  const output = child.stdout.trim();
  try {
    return { status: 'completed', identity: JSON.parse(output) };
  } catch {
    return { status: 'probe-failed' };
  }
}

export async function runLargeInput(
  universeRoot: string,
  recorder: Pick<SimWorldRecorder, 'event'>,
  probe: IdentityProbe = probeIdentity,
): Promise<SimWorldScenarioOutcome> {
  const home = join(universeRoot, 'home');
  const suffix = `/seats/${SEAT}`;
  const cwd = '/' + 'x'.repeat(INPUT_BYTES - suffix.length - 1) + suffix;
  const inputBytes = Buffer.byteLength(cwd);
  recorder.event('seat-identity:input', { inputBytes });

  const result = await probe(cwd, home);
  const identity = result.status === 'completed' ? result.identity : null;
  const seatStateExists = existsSync(join(seatStateRoot(home), SEAT));
  const evidence = { inputBytes, identity, seatStateExists, status: result.status };
  recorder.event('seat-identity:result', evidence);

  const diff = JSON.stringify(evidence);
  if (result.status !== 'completed') return { ok: false, reason: result.status, diff };
  if (identity?.seat !== SEAT || identity.source !== 'cwd:seats') {
    return { ok: false, reason: 'identity-not-observed', diff };
  }
  if (seatStateExists) return { ok: false, reason: 'seat-state-present', diff };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A 256 KiB working-directory input resolves its seat without seat state',
  run: ({ universeRoot, recorder }) => runLargeInput(universeRoot, recorder),
}];
