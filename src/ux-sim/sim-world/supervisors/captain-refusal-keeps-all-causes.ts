// CAPTAIN-REFUSAL-KEEPS-ALL-CAUSES — Captain refusal retains both missing-readiness details and body-mismatch reason
import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const missingNames = ['git port', 'worker pid', 'brain receipt (selectedBrain)'] as const;

async function runCase(mask: number, driver: string, requestedBody?: string) {
  let remoteCalls = 0;
  let localCalls = 0;
  const git: NonNullable<CaptainCodePorts['git']> = args => {
    if (args[0] === 'ls-remote') return `${head}\t${args[4]}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'changed.ts\0';
    return '';
  };
  const start = captainCodeStart(
    async () => {
      localCalls++;
      throw new Error('local path used');
    },
    {
      code: () => true,
      source: () => ({ branch: 'member', base }),
      room: () => ({ slots: { worker: 1 }, skipped: [] }),
      localHost: 'captain',
      sleep: async () => {},
      ...(mask & 1 ? {} : { git }),
      remote: {
        leaseMs: 1,
        ready: async () => true,
        async run(_host, goal) {
          remoteCalls++;
          return {
            state: 'finished',
            envelope: {
              state: 'done',
              summary: 'finished',
              pid: mask & 2 ? undefined : 123,
              selectedBrain: mask & 4 ? undefined : { model: 'codex:test', provider: 'codex', billing: 'subscription' },
              answeredBy: [{ provider: 'codex', model: 'test' }],
              measurement: { driver, rss_mb: 1024, minutes: 1, source: 'synthetic' },
              code: {
                kind: 'CODE',
                branch: goal.branch!,
                base,
                head,
                files: ['changed.ts'],
                tests: { head, command: 'test', exitCode: 0, receipt: 'passed' },
              },
            },
          } as any;
        },
      },
    },
  );
  const launched = await start({
    template: 'code',
    goal: 'make it',
    units: [{ id: 'unit', verb: 'make', ...(requestedBody ? { body: requestedBody } : {}) }],
    brain: { model: 'codex:test' },
  } as any);
  if ('refused' in launched) return { verdict: 'refused', reason: launched.refused, remoteCalls, localCalls };
  return { ...(await launched.done), remoteCalls, localCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPTAIN-REFUSAL-KEEPS-ALL-CAUSES',
    title: 'Captain refusal retains both missing-readiness details and body-mismatch reason',
    async run(ctx) {
      const failures: string[] = [];
      let total = 0;
      let passed = 0;

      // 1. Both missing readiness and body mismatch together -> both causes retained in refusal message.
      for (let mask = 1; mask < 8; mask++) {
        total++;
        const missing = missingNames.filter((_, i) => mask & (1 << i)).join(', ');
        const expected = `Missing remote CODE prerequisites: ${missing} · Asked for a child-harness body, worker ran other-body`;
        const res = await runCase(mask, 'other-body', 'child-harness');
        if (res.verdict !== 'failed' || res.reason !== expected || res.remoteCalls !== 1 || res.localCalls !== 0) {
          failures.push(`both(mask=${mask}): expected failed ${JSON.stringify(expected)}, got ${res.verdict} ${JSON.stringify(res.reason)}`);
        } else {
          passed++;
        }

        // Compare the combined refusal to the two independently observed single-cause refusals.
        const omissionOnly = await runCase(mask, 'child-harness', 'child-harness');
        const mismatchOnly = await runCase(0, 'other-body', 'child-harness');
        total += 2;
        const joined = `${omissionOnly.reason} · ${mismatchOnly.reason}`;
        if (omissionOnly.verdict === 'failed' && mismatchOnly.verdict === 'failed' && res.reason === joined) {
          passed += 2;
        } else {
          failures.push(`composition(mask=${mask}): expected failed single causes joined as ${JSON.stringify(joined)}, observed combined ${JSON.stringify(res.reason)} (single verdicts ${omissionOnly.verdict}, ${mismatchOnly.verdict})`);
        }
      }

      // 2a. Missing readiness only -> exact original missing-prerequisites message unchanged.
      for (let mask = 1; mask < 8; mask++) {
        total++;
        const missing = missingNames.filter((_, i) => mask & (1 << i)).join(', ');
        const expected = `Missing remote CODE prerequisites: ${missing}`;
        const res = await runCase(mask, 'child-harness', 'child-harness');
        if (res.verdict !== 'failed' || res.reason !== expected || res.remoteCalls !== 1 || res.localCalls !== 0) {
          failures.push(`missing-only(mask=${mask}): expected failed ${JSON.stringify(expected)}, got ${res.verdict} ${JSON.stringify(res.reason)}`);
        } else {
          passed++;
        }
      }

      // 2b. Body mismatch only -> exact original body-mismatch message unchanged.
      {
        total++;
        const expected = 'Asked for a child-harness body, worker ran other-body';
        const res = await runCase(0, 'other-body', 'child-harness');
        if (res.verdict !== 'failed' || res.reason !== expected || res.remoteCalls !== 1 || res.localCalls !== 0) {
          failures.push(`mismatch-only: expected failed ${JSON.stringify(expected)}, got ${res.verdict} ${JSON.stringify(res.reason)}`);
        } else {
          passed++;
        }
      }

      // 3. Refusal conditions unchanged: matching body with all prerequisites -> done; no requested body with all prerequisites -> done.
      for (const [label, requestedBody, driver] of [
        ['normal-matching-body', 'child-harness', 'child-harness'],
        ['normal-no-requested-body', undefined, 'other-body'],
      ] as const) {
        total++;
        const res = await runCase(0, driver, requestedBody);
        if (res.verdict !== 'done' || res.reason !== 'finished' || res.remoteCalls !== 1 || res.localCalls !== 0) {
          failures.push(`${label}: expected done "finished", got ${res.verdict} ${JSON.stringify(res.reason)}`);
        } else {
          passed++;
        }
      }

      // 4. The proof itself is stable when the same refusal is observed concurrently.
      const repeated = await Promise.all([
        runCase(7, 'other-body', 'child-harness'),
        runCase(7, 'other-body', 'child-harness'),
      ]);
      total += repeated.length;
      const repeatedExpected = 'Missing remote CODE prerequisites: git port, worker pid, brain receipt (selectedBrain) · Asked for a child-harness body, worker ran other-body';
      if (repeated.every(res => res.verdict === 'failed' && res.reason === repeatedExpected && res.remoteCalls === 1 && res.localCalls === 0)) {
        passed += repeated.length;
      } else {
        failures.push(`repeat: expected two identical failed refusals, got ${JSON.stringify(repeated)}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: total, completed: passed, hints: 0, calls: total });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    },
  },
];
