import { HOUR_MS } from '../../kit/kpi/index.js';
import { greenOutsideQueue } from './green-intake.js';
import { liveGreenSource, livePaths, loadLandTrainPolicyFile, type GreenGitHub, type LivePaths } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { fileQueueStore, landTrainQueuePath } from './queue.js';

/** One status read for the CLI and doctor, including the train's orphan lookback and receipt identity rules. */
export async function readGreenOutsideQueue(io: {
  stateRoot?: string;
  paths?: () => LivePaths;
  github?: GreenGitHub;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const defaults = io.paths?.() ?? livePaths();
  const paths = io.stateRoot ? { ...defaults, stateRoot: io.stateRoot } : defaults;
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const source = liveGreenSource(paths, io.github, io.env, policy.check.timeoutSec * 1000);
  const queue = fileQueueStore(landTrainQueuePath(paths.stateRoot, io.env));
  const now = (io.now ?? Date.now)();
  const since = now - policy.train.receiptMaxAgeMin * 60_000;
  const lookbackH = policy.intake.greenOrphanLookbackH;
  return greenOutsideQueue({ ...source, queue }, since, lookbackH === undefined ? -Infinity : now - lookbackH * HOUR_MS);
}
