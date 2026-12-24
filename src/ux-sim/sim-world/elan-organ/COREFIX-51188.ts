import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = 'a'.repeat(40), head = 'b'.repeat(40);
const names = ['git port', 'worker pid', 'brain receipt (selectedBrain)'];

async function finish(mask: number, driver: string) {
  let remoteCalls = 0, localCalls = 0;
  const git: NonNullable<CaptainCodePorts['git']> = args => {
    if (args[0] === 'ls-remote') return `${head}\t${args[4]}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'changed.ts\0';
    return '';
  };
  const start = captainCodeStart(async () => { localCalls++; throw Error('local path used'); }, {
    code: () => true, source: () => ({ branch: 'member', base }),
    room: () => ({ slots: { worker: 1 }, skipped: [] }), localHost: 'captain', sleep: async () => {},
    ...(mask & 1 ? {} : { git }),
    remote: { leaseMs: 1, ready: async () => true, async run(_host, goal) {
      remoteCalls++;
      return { state: 'finished', envelope: {
        state: 'done', summary: 'finished', pid: mask & 2 ? undefined : 123,
        selectedBrain: mask & 4 ? undefined : { model: 'codex:test', provider: 'codex', billing: 'subscription' },
        answeredBy: [{ provider: 'codex', model: 'test' }],
        measurement: { driver, rss_mb: 1024, minutes: 1, source: 'synthetic' },
        code: { kind: 'CODE', branch: goal.branch!, base, head, files: ['changed.ts'], tests: { head, command: 'test', exitCode: 0, receipt: 'passed' } },
      } } as any;
    } },
  });
  const launched = await start({ template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make', body: 'child-harness' }], brain: { model: 'codex:test' } } as any);
  if ('refused' in launched) return { verdict: 'refused', reason: launched.refused, remoteCalls, localCalls };
  return { ...await launched.done, remoteCalls, localCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51188', title: 'Remote CODE keeps both missing prerequisites and body mismatch',
  async run() {
    const failures: string[] = [];
    for (let mask = 1; mask < 8; mask++) {
      const result = await finish(mask, 'other-body');
      const missing = names.filter((_, i) => mask & (1 << i)).join(', ');
      const expected = `Missing remote CODE prerequisites: ${missing} · Asked for a child-harness body, worker ran other-body`;
      for (const part of ['C1', 'E1', 'U1']) {
        if (result.verdict !== 'failed' || result.reason !== expected || result.remoteCalls !== 1 || result.localCalls !== 0)
          failures.push(`${part} mask ${mask}: expected failed ${JSON.stringify(expected)} via remote once, observed ${result.verdict} ${JSON.stringify(result.reason)} with remote=${result.remoteCalls} local=${result.localCalls}`);
      }
    }
    const normal = await finish(0, 'child-harness');
    for (const part of ['E1', 'U1']) {
      if (normal.verdict !== 'done' || normal.reason !== 'finished' || normal.remoteCalls !== 1 || normal.localCalls !== 0)
        failures.push(`${part} normal: expected done finished via remote once, observed ${JSON.stringify(normal)}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
