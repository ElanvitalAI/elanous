// INSTALL-LIMIT-IS-NOT-THE-COMMIT — An install stopped by the server's own limit can be asked for again with the same commit
// Exercises the shipped `railLedgerRun` entry against fake world facts and a fake host-install device inside `ctx.universeRoot`.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import {
  DESIRED_FILENAME,
  pinDesiredSha,
  readDesiredRecord,
  type HostInstallCall,
  type HostInstallOutcome,
} from '../../../kit/stage-ledger/rail-desired.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (hex: string, seed: number) => `${hex}${String(seed).padStart(2, '0')}`.repeat(10).slice(0, 40);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'INSTALL-LIMIT-IS-NOT-THE-COMMIT',
    title: "An install stopped by the server's own limit can be asked for again with the same commit",
    async run(ctx) {
      const SHA_1 = sha('aa', ctx.seed);
      const SHA_2 = sha('bb', ctx.seed);
      const SHA_3 = sha('cc', ctx.seed);
      const hosts = ['hq', 'worker-1', 'worker-2'] as const;
      const facts = resolveFacts({
        policy: null,
        actors: hosts.map(host => ({
          id: `host:${host}`,
          kind: 'host',
          host,
          declaredState: 'on',
          state: 'on',
          reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
        })),
      });

      const errors: string[] = [];
      let totalCalls = 0;

      const withStateRoot = async <T>(label: string, fn: (stateRoot: string, railDir: string) => Promise<T>): Promise<T> => {
        const stateRoot = join(ctx.universeRoot, label);
        const railDir = join(stateRoot, 'rail');
        try {
          return await fn(stateRoot, railDir);
        } finally {
          rmSync(stateRoot, { recursive: true, force: true });
        }
      };

      const runRail = (
        stateRoot: string,
        railDir: string,
        pin: string,
        errs: string[],
        installHost: (call: HostInstallCall) => Promise<HostInstallOutcome & { readonly limit?: string }>,
      ) => {
        totalCalls++;
        return railLedgerRun(
          [],
          {
            stateRoot,
            host: 'hq',
            env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:limit-sim' },
            out: () => {},
            err: line => errs.push(line),
            railAllowed: () => true,
            readWorldFacts: () => facts,
            installHost,
            installProbe: () => undefined,
            restartHQ: async () => {},
            observeHostFailure: () => {},
            raiseIncident: () => 'raised',
            incident: () => {},
            spawn() {
              throw new Error('unexpected shell wrapper');
            },
          },
          { worldHosts: true, railDir, pin, rollbackOnFail: true },
        );
      };

      // C1: HQ stops at its own time, memory, process, or disk limit when another server installed the commit ->
      // the same commit can be asked for and installed once more.
      const limitCases = [
        ['time', 'time 797 s'],
        ['memory', 'memory 1024 of 512 MB'],
        ['process', 'processes 129 of 128'],
        ['disk', 'disk'],
      ] as const;

      for (const [kind, limit] of limitCases) {
        await withStateRoot(`c1-${kind}`, async (stateRoot, railDir) => {
          const pinRes = pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' });
          if (!pinRes.ok) {
            errors.push(`C1(${kind}): failed to pin initial SHA_1`);
            return;
          }
          const errs: string[] = [];
          let hqTries = 0;
          let hqShouldFail = true;
          const handler = async (call: HostInstallCall) => {
            if (call.host === 'hq') {
              hqTries++;
              if (hqShouldFail) {
                return { ok: false, installedSha: null, detail: `self-update failed (125) · over the install limit: ${limit}`, limit };
              }
            }
            return { ok: true, installedSha: call.sha };
          };

          const rc1 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
          const afterFirst = readDesiredRecord(join(railDir, DESIRED_FILENAME));
          const retryNote = errs.some(line => line.includes('may be tried once more'));
          hqShouldFail = false;
          const rc2 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
          const afterSecond = readDesiredRecord(join(railDir, DESIRED_FILENAME));

          ctx.recorder.event('c1.limit', { kind, rc1, rc2, hqTries, retryNote });
          if (rc1 === 0 || afterFirst?.sha !== SHA_1 || afterFirst?.rolledBackFrom !== undefined || !retryNote || rc2 !== 0 || hqTries !== 2 || afterSecond?.sha !== SHA_2) {
            errors.push(
              `C1(${kind}): expected rc1!=0, rolled back to SHA_1 without rolledBackFrom, retryNote=true, rc2=0, hqTries=2, final=SHA_2; got ${JSON.stringify({ rc1, afterFirstSha: afterFirst?.sha, rolledBackFrom: afterFirst?.rolledBackFrom, retryNote, rc2, hqTries, afterSecondSha: afterSecond?.sha })}`,
            );
          }
        });
      }

      // E1a: A failure that is not a limit -> same commit is refused until a newer one comes.
      await withStateRoot('e1-non-limit', async (stateRoot, railDir) => {
        pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' });
        const errs: string[] = [];
        let hqTries = 0;
        const handler = async (call: HostInstallCall) => {
          if (call.host === 'hq') {
            hqTries++;
            if (call.sha === SHA_2) return { ok: false, installedSha: null, detail: 'self-update failed (1)' };
          }
          return { ok: true, installedSha: call.sha };
        };
        const rc1 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const rc2 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const refused = errs.filter(line => line.includes('rolled-back-sha')).length;
        const rc3 = await runRail(stateRoot, railDir, SHA_3, errs, handler);
        ctx.recorder.event('e1.non-limit', { rc1, rc2, refused, rc3, hqTries });
        if (rc1 === 0 || rc2 !== 2 || refused !== 1 || hqTries !== 2 || rc3 !== 0) {
          errors.push(`E1(non-limit): expected rc1!=0, rc2=2, refused=1, hqTries=2, rc3=0; got ${JSON.stringify({ rc1, rc2, refused, hqTries, rc3 })}`);
        }
      });

      // E1b: A commit no server could install (even with a limit on HQ) -> same commit is refused until a newer one comes.
      await withStateRoot('e1-no-server', async (stateRoot, railDir) => {
        pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' });
        const errs: string[] = [];
        let hqTries = 0;
        const handler = async (call: HostInstallCall) => {
          if (call.host === 'hq') hqTries++;
          if (call.sha === SHA_2) {
            return call.host === 'hq'
              ? { ok: false, installedSha: null, detail: 'self-update failed (125)', limit: 'time 797 s' }
              : { ok: false, installedSha: null, detail: 'self-update failed (1)' };
          }
          return { ok: true, installedSha: call.sha };
        };
        const rc1 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const rc2 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const refused = errs.filter(line => line.includes('rolled-back-sha')).length;
        const rc3 = await runRail(stateRoot, railDir, SHA_3, errs, handler);
        ctx.recorder.event('e1.no-server', { rc1, rc2, refused, rc3, hqTries });
        if (rc1 === 0 || rc2 !== 2 || refused !== 1 || hqTries !== 2 || rc3 !== 0) {
          errors.push(`E1(no-server): expected rc1!=0, rc2=2, refused=1, hqTries=2, rc3=0; got ${JSON.stringify({ rc1, rc2, refused, hqTries, rc3 })}`);
        }
      });

      // E1c: A second limit stop on the same commit -> refused until a newer one comes.
      await withStateRoot('e1-second-limit', async (stateRoot, railDir) => {
        pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' });
        const errs: string[] = [];
        let hqTries = 0;
        const handler = async (call: HostInstallCall) => {
          if (call.host === 'hq') {
            hqTries++;
            if (call.sha === SHA_2) return { ok: false, installedSha: null, detail: 'self-update failed (125)', limit: 'time 797 s' };
          }
          return { ok: true, installedSha: call.sha };
        };
        const rc1 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const rc2 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const rc3 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const refused = errs.filter(line => line.includes('rolled-back-sha')).length;
        const rc4 = await runRail(stateRoot, railDir, SHA_3, errs, handler);
        ctx.recorder.event('e1.second-limit', { rc1, rc2, rc3, refused, rc4, hqTries });
        if (rc1 === 0 || rc2 === 0 || rc3 !== 2 || refused !== 1 || hqTries !== 3 || rc4 !== 0) {
          errors.push(`E1(second-limit): expected rc1!=0, rc2!=0, rc3=2, refused=1, hqTries=3, rc4=0; got ${JSON.stringify({ rc1, rc2, rc3, refused, hqTries, rc4 })}`);
        }
      });

      // U1: HQ runs out of its install time on a commit that two other servers installed -> retried once and installed.
      await withStateRoot('u1-two-servers', async (stateRoot, railDir) => {
        pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' });
        const errs: string[] = [];
        let hqTries = 0;
        const installedElsewhereOnFirstRun: string[] = [];
        let hqTimeout = true;
        const handler = async (call: HostInstallCall) => {
          if (call.host === 'hq') {
            hqTries++;
            if (hqTimeout) return { ok: false, installedSha: null, detail: 'self-update failed (125)', limit: 'time 797 s' };
          } else if (hqTimeout) {
            installedElsewhereOnFirstRun.push(call.host);
          }
          return { ok: true, installedSha: call.sha };
        };
        const rc1 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        hqTimeout = false;
        const rc2 = await runRail(stateRoot, railDir, SHA_2, errs, handler);
        const after = readDesiredRecord(join(railDir, DESIRED_FILENAME));
        ctx.recorder.event('u1.two-servers', { rc1, rc2, hqTries, installedElsewhereOnFirstRun: installedElsewhereOnFirstRun.length });
        if (rc1 === 0 || installedElsewhereOnFirstRun.length !== 2 || rc2 !== 0 || hqTries !== 2 || after?.sha !== SHA_2) {
          errors.push(
            `U1: expected rc1!=0, 2 other servers installed, rc2=0, hqTries=2, final=SHA_2; got ${JSON.stringify({ rc1, installedElsewhere: installedElsewhereOnFirstRun, rc2, hqTries, afterSha: after?.sha })}`,
          );
        }
      });

      if (errors.length) return simWorldFailure(errors.join('\u2028'), errors[0] ?? 'limit-check-failed');

      ctx.recorder.event('simkit.metric', { tasks: 8, completed: 8, hints: 0, calls: totalCalls });
      return { ok: true };
    },
  },
];
