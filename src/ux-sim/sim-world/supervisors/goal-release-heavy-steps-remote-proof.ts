// GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF — C1/C2/E1/U1 inside ctx.universeRoot.
// Heavy release steps pick a ledger host with a fresh mirror, fail over on infra, and alarm when HQ is the last resort.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dispatchReleaseHeavyStep,
  failoverReleaseHeavyStep,
  type ReleaseHost,
} from '../../../kit/heavy-offload/index.js';
import type { SimWorldScenario } from '../types.js';

const MAX_MIRROR_AGE_MIN = 30;

const hosts = (): ReleaseHost[] => [
  { host: 'spot-stale', healthy: true, mirrorAgeMin: 240 },
  { host: 'ledger-a', healthy: true, mirrorAgeMin: 4 },
  { host: 'ledger-b', healthy: true, mirrorAgeMin: 8 },
  { host: 'hq', healthy: true, mirrorAgeMin: 2, hq: true },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF',
    title: 'release heavy steps run on a fresh-mirror ledger host, fail over on infra, and alarm when HQ is last resort',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'release-heavy');
      mkdirSync(root, { recursive: true });
      const offered = hosts();
      writeFileSync(join(root, 'hosts.json'), `${JSON.stringify(offered)}\\n`);

      // C1 + E1: stale mirror is skipped; the step never starts on HQ while a fresh remote exists.
      const first = dispatchReleaseHeavyStep(offered, { maxMirrorAgeMin: MAX_MIRROR_AGE_MIN });
      // U1: the chosen remote fails mirror push — retry the next healthy ledger host, not HQ.
      const failed = failoverReleaseHeavyStep(offered, [first.host], { maxMirrorAgeMin: MAX_MIRROR_AGE_MIN });
      // C2: every remote is down or stale — HQ is the last resort and raises an alarm.
      const onlyHq = failoverReleaseHeavyStep(
        offered.map((h) => (h.hq ? h : { ...h, healthy: false })),
        [],
        { maxMirrorAgeMin: MAX_MIRROR_AGE_MIN },
      );
      const record = {
        firstHost: first.host,
        firstSkipped: first.skipped.map((s) => `${s.host}:${s.why}`),
        firstAlarm: first.alarm,
        failoverHost: failed.host,
        failoverSkipped: failed.skipped.map((s) => `${s.host}:${s.why}`),
        hqHost: onlyHq.host,
        hqAlarm: onlyHq.alarm,
        hqLastResort: onlyHq.hqLastResort,
      };
      writeFileSync(join(root, 'dispatch.json'), `${JSON.stringify(record)}\\n`);
      ctx.recorder.event('release.heavy-steps.remote', record);

      const ok =
        first.host === 'ledger-a'
        && first.hqLastResort === false
        && first.alarm === null
        && first.skipped.some((s) => s.host === 'spot-stale' && s.why.startsWith('stale-mirror:'))
        && failed.host === 'ledger-b'
        && failed.hqLastResort === false
        && failed.skipped.some((s) => s.host === 'ledger-a' && s.why === 'infra-failed')
        && onlyHq.host === 'hq'
        && onlyHq.hqLastResort === true
        && typeof onlyHq.alarm === 'string'
        && onlyHq.alarm.includes('HQ last resort');

      if (!ok) return { ok: false, reason: 'release-heavy-steps-remote-mismatch', diff: JSON.stringify(record) };
      return { ok: true };
    },
  },
];
