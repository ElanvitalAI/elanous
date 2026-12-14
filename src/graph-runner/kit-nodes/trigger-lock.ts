// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:trigger-lock` graph node handler (in-process · zero shell).
import { join } from 'node:path';
import { acquireTickLock } from '../../kit/tick-lock/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export function runTriggerLockKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs, artifactsDir } = req;
  const home = asString(inputs.home, join(artifactsDir, 'locks'));
  const fileName = asString(inputs.fileName, 'tick.lock');
  const pid = typeof inputs.pid === 'number' ? inputs.pid : process.pid;
  const staleMs = typeof inputs.staleMs === 'number' ? inputs.staleMs : undefined;
  const autoRelease = inputs.release !== false;
  const taken = acquireTickLock(home, new Date(), {
    pid,
    fileName,
    ...(staleMs !== undefined ? { staleMs } : {}),
  });
  if (taken.held) {
    return {
      ok: false,
      outcome: 'fail',
      error: `trigger-lock already held by pid ${taken.pid} since ${taken.at}`,
      result: { held: true, acquired: false, holderPid: taken.pid, at: taken.at, lockPath: join(home, fileName) },
      evidence: { executor: 'kit', kit: 'trigger-lock', held: true },
    };
  }
  if (autoRelease) taken.release();
  return {
    ok: true,
    outcome: 'ok',
    result: { held: false, acquired: true, released: autoRelease, pid, lockPath: join(home, fileName) },
    evidence: { executor: 'kit', kit: 'trigger-lock', held: false },
  };
}
