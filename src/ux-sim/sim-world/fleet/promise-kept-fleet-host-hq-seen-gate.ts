// PROMISE-KEPT-FLEET-HOST-HQ-SEEN-GATE — Fleet host eligibility requires an observed HQ generation
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostsFor, pickHost } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-FLEET-HOST-HQ-SEEN-GATE',
    title: 'Fleet host eligibility requires an observed HQ generation',
    async run(ctx) {
      const obsDir = join(ctx.universeRoot, 'hq-observations');
      mkdirSync(obsDir, { recursive: true });
      writeFileSync(join(obsDir, 'aws2'), 'never');
      writeFileSync(join(obsDir, 'unknown'), 'unknown');
      writeFileSync(join(obsDir, 'ready'), '7');

      const hqSeen = (host: string): number | null => {
        try {
          const n = Number(readFileSync(join(obsDir, host), 'utf8'));
          return Number.isSafeInteger(n) && n > 0 ? n : null;
        } catch {
          return null;
        }
      };

      const fact = (host: string): HostFact => ({
        host,
        roles: ['hand'],
        paid: false,
        paidApproved: false,
        hq: false,
        health: 'healthy',
        priority: 1,
        ncpu: 16,
        note: null,
        source: 'ledger',
      });
      const hosts = ['aws2', 'unknown', 'ready'].map(fact);

      // C1: hosts without a known HQ generation (aws2 = never, unknown = non-numeric) are excluded.
      const excluded: string[] = [];
      const listed = hostsFor('ta-launch', {
        facts: { hosts },
        capacity: null,
        hqSeen,
        onIneligible: (row) => excluded.push(`${row.host}:${row.why}`),
      });
      if (JSON.stringify(listed) !== '["ready"]') {
        return simWorldFailure(JSON.stringify(listed), 'only ready has a known HQ generation');
      }
      if (
        JSON.stringify(excluded) !==
        '["aws2:HQ generation unknown or never seen","unknown:HQ generation unknown or never seen"]'
      ) {
        return simWorldFailure(JSON.stringify(excluded), 'aws2 and unknown have explicit refusal reasons');
      }

      const facts = { hosts, warnings: [] } as unknown as ResourceFacts;
      const picked = Array.from(
        { length: 6 },
        () =>
          pickHost('ta-launch', {
            facts,
            hqSeen,
            leaseFull: new Set(),
            recordDispatch: false,
            probe: (host) => ({ host, reachable: true, load1: 1, ncpu: 16 }),
          }).host,
      );
      if (JSON.stringify(picked) !== '["ready","ready","ready","ready","ready","ready"]') {
        return simWorldFailure(JSON.stringify(picked), 'six goals use the seen host');
      }

      const onlyAws2 = pickHost('ta-launch', {
        facts: { ...facts, hosts: [fact('aws2')] },
        hqSeen,
        leaseFull: new Set(),
        recordDispatch: false,
        probe: (host) => ({ host, reachable: true, load1: 1, ncpu: 16 }),
      });
      if (onlyAws2.host !== null || !onlyAws2.why.includes('HQ generation unknown or never seen')) {
        return simWorldFailure(JSON.stringify(onlyAws2), 'aws2 with never-seen HQ generation is refused');
      }

      // U1: drive the shipped CLI entry point (`eln res host pick --purpose ta-launch --no-record --json`)
      // with an isolated --config-dir and synthetic host/SSH boundaries.
      const tree = join(import.meta.dir, '../../../..');
      const preload = join(ctx.universeRoot, 'host-boundaries.ts');
      writeFileSync(
        preload,
        `import { spyOn } from 'bun:test';
        import * as facts from ${JSON.stringify(join(tree, 'src/kit/resource-facts/facts.ts'))};
        import * as lease from ${JSON.stringify(join(tree, 'src/hq/lease.ts'))};
        import * as machines from ${JSON.stringify(join(tree, 'src/guardian-agent/hosts.ts'))};
        spyOn(facts, 'resourceFacts').mockReturnValue({
          hosts: process.env.SIM_EMPTY ? [] : process.env.SIM_FAILURE ? [${JSON.stringify(hosts[2])}] : process.env.SIM_NO_READY ? ${JSON.stringify(hosts.slice(0, 2))} : ${JSON.stringify(hosts)},
          warnings: [],
        });
        spyOn(lease, 'defaultSshRunner').mockImplementation((host) =>
          process.env.SIM_FAILURE === 'permission' ? { status: 255, stdout: '', stderr: 'Permission denied' }
          : process.env.SIM_FAILURE === 'timeout' ? { status: 124, stdout: '', stderr: 'timeout' }
          : process.env.SIM_FAILURE === 'empty' ? { status: 0, stdout: '', stderr: '' }
          : process.env.SIM_FAILURE === 'missing-id' ? { status: 0, stdout: '{"seen":true}', stderr: '' }
          : { status: 0, stdout: host === 'ready' ? '{"seen":true,"generation":7}' : host === 'unknown' ? '{"seen":true,"generation":"unknown"}' : '{"seen":false,"generation":null}', stderr: '' },
        );
        spyOn(machines, 'probeHost').mockImplementation((host) => ({ host, reachable: true, load1: 1, ncpu: 16 }));`,
      );

      const configRoot = join(ctx.universeRoot, 'config');
      mkdirSync(configRoot, { recursive: true });
      const cli = await simCli(
        ['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'],
        {
          mode: 'spawn',
          allowPaths: [['res', 'host', 'pick']],
          stateRoot: ctx.universeRoot,
          configRoot,
          env: { BUN_OPTIONS: `--preload ${preload}` },
        },
      );
      if (cli.exitCode !== 0) {
        return simWorldFailure(`${cli.exitCode}: ${cli.stderr} ${cli.stdout}`, 'real CLI picks ready host');
      }
      const answer = JSON.parse(cli.stdout) as {
        host: string | null;
        candidates: string[];
        skipped: { host: string; why: string }[];
      };
      if (
        answer.host !== 'ready' ||
        JSON.stringify(answer.candidates) !== '["ready"]' ||
        JSON.stringify(answer.skipped.map((x) => [x.host, x.why])) !==
          '[["aws2","HQ generation unknown or never seen"],["unknown","HQ generation unknown or never seen"]]'
      ) {
        return simWorldFailure(cli.stdout, 'CLI excludes aws2 and unknown while preserving ready');
      }

      const noReady = await simCli(
        ['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'],
        {
          mode: 'spawn',
          allowPaths: [['res', 'host', 'pick']],
          stateRoot: ctx.universeRoot,
          configRoot,
          env: { BUN_OPTIONS: `--preload ${preload}`, SIM_NO_READY: '1' },
        },
      );
      const refused = JSON.parse(noReady.stdout) as { host: string | null; why: string; candidates: string[] };
      if (
        noReady.exitCode !== 1 ||
        refused.host !== null ||
        refused.candidates.length !== 0 ||
        !refused.why.includes('HQ generation unknown or never seen')
      ) {
        return simWorldFailure(`${noReady.exitCode}: ${noReady.stdout} ${noReady.stderr}`, 'CLI refuses when no known generation exists');
      }

      // E1 edge refusals: empty ledger, missing ID, timeout, empty response, permission failure.
      for (const failure of ['empty-ledger', 'missing-id', 'timeout', 'empty', 'permission']) {
        const env = failure === 'empty-ledger' ? { SIM_EMPTY: '1' } : { SIM_FAILURE: failure };
        const dispatchLedger = join(ctx.universeRoot, 'resource-facts', 'host-pick-dispatch.jsonl');
        const before = existsSync(dispatchLedger) ? readFileSync(dispatchLedger, 'utf8') : null;
        const rejected = await simCli(
          ['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'],
          {
            mode: 'spawn',
            allowPaths: [['res', 'host', 'pick']],
            stateRoot: ctx.universeRoot,
            configRoot,
            env: { BUN_OPTIONS: `--preload ${preload}`, ...env },
          },
        );
        let value: { host?: string | null; candidates?: string[]; why?: string };
        try {
          value = JSON.parse(rejected.stdout);
        } catch {
          return simWorldFailure(`${failure}: ${rejected.stdout} ${rejected.stderr}`, 'failure must give a structured refusal');
        }
        if (rejected.exitCode !== 1 || value.host !== null || value.candidates?.length !== 0 || !value.why) {
          return simWorldFailure(`${failure}: ${rejected.exitCode} ${rejected.stdout}`, 'failure must refuse with a reason and no host');
        }
        const after = existsSync(dispatchLedger) ? readFileSync(dispatchLedger, 'utf8') : null;
        if (after !== before) {
          return simWorldFailure(failure, 'refusal must not change the dispatch ledger');
        }
      }

      ctx.recorder.event('fleet.promise-kept-hq-seen', {
        listed,
        picked,
        aws2Refusal: onlyAws2.why,
        cli: answer,
        cliRefusal: refused,
      });
      return { ok: true };
    },
  },
];
