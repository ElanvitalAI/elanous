// GOAL-ELS-HOSTS-FROM-WORLD-LEDGER-PROOF — C1/E1/U1 proof scene inside ctx.universeRoot.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveHostsFromWorldLedger, elsHostsPath, loadHostRegistry } from '../../../els/hosts.js';
import { federation } from '../../../els/federation-client.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELS-HOSTS-FROM-WORLD-LEDGER-PROOF',
    title: 'els/hosts.json derives from world ledger, drops retired hosts, and els ls times out unreachable hosts in parallel',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const ledgerPath = resourceLedgerPath(stateRoot);
      mkdirSync(join(stateRoot, 'els'), { recursive: true });
      writeFileSync(
        join(stateRoot, 'els-remote-ls.yaml'),
        'version: 1\nremote_ls:\n  timeout_ms: 150\n  poll_every_ticks: 3\n  down_after_failures: 3\n',
        'utf8',
      );

      let retiredHits = 0;
      const upServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async () => {
          await Bun.sleep(60);
          return Response.json({
            host: 'active-h',
            panes: [{ ws: 'HQ', tab: 't1', pane: 'p1', title: 'sim', cwd: '/tmp', state: 'idle' }],
          });
        },
      });
      const hangingServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async () => {
          await Bun.sleep(1500);
          return Response.json({ host: 'down-h', panes: [] });
        },
      });
      const retiredServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: () => {
          retiredHits += 1;
          return Response.json({ host: 'sim-retired', panes: [] });
        },
      });

      const prevHerdrEnv = process.env.HERDR_ENV;
      delete process.env.HERDR_ENV;
      try {
        resetResourceFactsCache();
        writeFileSync(
          elsHostsPath(stateRoot),
          JSON.stringify({
            hosts: [
              { name: 'active-h', baseUrl: `http://127.0.0.1:${upServer.port}` },
              { name: 'down-h', baseUrl: `http://127.0.0.1:${hangingServer.port}` },
              { name: 'sim-retired', baseUrl: `http://127.0.0.1:${retiredServer.port}` },
            ],
          }),
        );

        writeHost({ op: 'add', host: 'active-h', by: 'GUARDIAN', reason: 'active els host', addTags: ['role:els'] }, { ledgerPath });
        writeHost({ op: 'add', host: 'down-h', by: 'GUARDIAN', reason: 'active-but-unreachable', addTags: ['role:els'] }, { ledgerPath });
        writeHost({ op: 'add', host: 'sim-retired', by: 'GUARDIAN', reason: 'old vm', addTags: ['role:els'] }, { ledgerPath });
        writeHost({ op: 'retire', host: 'sim-retired', by: 'GUARDIAN', reason: 'retired vm' }, { ledgerPath });

        // Active ledger host with elsBaseUrl appears on derive even if missing from hosts.json.
        const rawLedger = readFileSync(ledgerPath, 'utf8');
        const derivedNewServer = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          fetch: async () => {
            await Bun.sleep(60);
            return Response.json({ host: 'ledger-only-h', panes: [] });
          },
        });
        try {
          writeFileSync(
            ledgerPath,
            `${rawLedger}${JSON.stringify({
              event: 'world-actor',
              at: '2026-12-09T04:00:00.000Z',
              by: 'GUARDIAN',
              actor: {
                id: 'host:ledger-only-h',
                kind: 'host',
                mode: 'owner',
                host: 'ledger-only-h',
                registered: true,
                owner: 'GUARDIAN',
                meta: {
                  tags: ['role:els'],
                  registryState: 'active',
                  registryHealth: 'ready',
                  elsBaseUrl: `http://127.0.0.1:${derivedNewServer.port}`,
                },
              },
            })}\n`,
            'utf8',
          );

          const derived = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'sim-self', syncFile: true });
          const synced = loadHostRegistry(elsHostsPath(stateRoot));

          const t0 = Date.now();
          const listed = await federation(undefined, stateRoot).list();
          const elapsedMs = Date.now() - t0;
          const payload = JSON.parse(listed.message) as { hosts: Array<{ name: string; reach: string }> };

          const derivedNames = derived.hosts.map((h) => h.name);
          const syncedNames = synced.hosts.map((h) => h.name);
          const hostReaches = payload.hosts.filter((h) => ['active-h', 'down-h', 'ledger-only-h', 'sim-retired'].includes(h.name));

          ctx.recorder.event('els.hosts.world-ledger', {
            derivedNames,
            syncedNames,
            hostReaches,
            retiredHits,
            elapsedMs,
          });

          const mainOk =
            derivedNames.join(',') === 'active-h,down-h,ledger-only-h'
            && syncedNames.join(',') === 'active-h,down-h,ledger-only-h'
            && listed.exitCode === 0
            && retiredHits === 0
            && !payload.hosts.some((h) => h.name === 'sim-retired')
            && payload.hosts.find((h) => h.name === 'active-h')?.reach === 'up'
            && payload.hosts.find((h) => h.name === 'ledger-only-h')?.reach === 'up'
            && payload.hosts.find((h) => h.name === 'down-h')?.reach === 'down'
            && elapsedMs < 1000;

          // ── 실패 경로(필수): 세계 원장 읽기 실패 주입 → 실패 결과 기록 ──
          const ledgerSnapshot = readFileSync(ledgerPath, 'utf8');
          const hiddenHostLine = `${JSON.stringify({
            event: 'world-actor',
            at: '2026-12-09T05:00:00.000Z',
            by: 'GUARDIAN',
            actor: {
              id: 'host:hidden-h',
              kind: 'host',
              mode: 'owner',
              host: 'hidden-h',
              registered: true,
              owner: 'GUARDIAN',
              meta: {
                tags: ['role:els'],
                registryState: 'active',
                registryHealth: 'ready',
                elsBaseUrl: `http://127.0.0.1:${derivedNewServer.port}`,
              },
            },
          })}\n`;
          writeFileSync(ledgerPath, ledgerSnapshot + hiddenHostLine, 'utf8');
          chmodSync(ledgerPath, 0o000);
          let ledgerReadThrew: string | null = null;
          let degradedNames: string[] = [];
          try {
            resetResourceFactsCache();
            degradedNames = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'sim-self', ledgerPath })
              .hosts.map((h) => h.name);
          } catch (error) {
            ledgerReadThrew = error instanceof Error ? error.message : String(error);
          } finally {
            chmodSync(ledgerPath, 0o644);
            writeFileSync(ledgerPath, ledgerSnapshot, 'utf8');
            resetResourceFactsCache();
          }
          ctx.recorder.event('els.hosts.ledger-read-failure', { degradedNames, threw: ledgerReadThrew });
          const ledgerReadFailureOk = ledgerReadThrew === null
            && [...degradedNames].sort().join(',') === 'active-h,down-h,ledger-only-h';

          // ── 실패 경로(필수): 호스트 목록 반영 쓰기 실패 주입 → 실패 결과 기록 ──
          writeFileSync(ledgerPath, ledgerSnapshot + hiddenHostLine, 'utf8');
          chmodSync(join(stateRoot, 'els'), 0o555);
          let syncWriteThrew: string | null = null;
          try {
            resetResourceFactsCache();
            deriveHostsFromWorldLedger({ stateRoot, selfHost: 'sim-self', ledgerPath, syncFile: true });
          } catch (error) {
            syncWriteThrew = error instanceof Error ? error.message : String(error);
          } finally {
            chmodSync(join(stateRoot, 'els'), 0o755);
            writeFileSync(ledgerPath, ledgerSnapshot, 'utf8');
            resetResourceFactsCache();
          }
          const hostsAfterFailedSync = loadHostRegistry(elsHostsPath(stateRoot)).hosts.map((h) => h.name);
          ctx.recorder.event('els.hosts.sync-write-failure', { threw: syncWriteThrew, hostsAfterFailedSync });
          const syncWriteFailureOk = syncWriteThrew !== null
            && hostsAfterFailedSync.join(',') === 'active-h,down-h,ledger-only-h';

          // ── 실패 경로(필수): retired 전환과 els ls 동시 실행 → 전환 후 조회에서 제외 확인 ──
          const lsDuringRetire = federation(undefined, stateRoot).list();
          writeHost({ op: 'retire', host: 'down-h', by: 'GUARDIAN', reason: 'retired while els ls in flight' }, { ledgerPath });
          const duringListed = await lsDuringRetire;
          resetResourceFactsCache();
          const afterRetire = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'sim-self', ledgerPath, syncFile: true });
          const syncedAfterRetire = loadHostRegistry(elsHostsPath(stateRoot)).hosts.map((h) => h.name);
          const postRetireListed = await federation(undefined, stateRoot).list();
          const postRetirePayload = JSON.parse(postRetireListed.message) as { hosts: Array<{ name: string; reach: string }> };
          const listedAfterRetire = postRetirePayload.hosts
            .filter((h) => ['active-h', 'down-h', 'ledger-only-h', 'sim-retired'].includes(h.name))
            .map((h) => h.name);
          ctx.recorder.event('els.hosts.concurrent-retire-ls', {
            duringExitCode: duringListed.exitCode,
            derivedAfterRetire: afterRetire.hosts.map((h) => h.name),
            syncedAfterRetire,
            listedAfterRetire,
            reachesAfterRetire: postRetirePayload.hosts,
          });
          const concurrentRetireOk = postRetireListed.exitCode === 0
            && syncedAfterRetire.join(',') === 'active-h,ledger-only-h'
            && !listedAfterRetire.includes('down-h')
            && postRetirePayload.hosts.find((h) => h.name === 'active-h')?.reach === 'up'
            && postRetirePayload.hosts.find((h) => h.name === 'ledger-only-h')?.reach === 'up';

          // ── 실패 경로(필수): 재기동 후 조회 → 원장과 결과 대조 ──
          resetResourceFactsCache();
          const restarted = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'sim-self', ledgerPath });
          const syncedAfterRestart = loadHostRegistry(elsHostsPath(stateRoot)).hosts.map((h) => h.name);
          const restartListed = await federation(undefined, stateRoot).list();
          const restartPayload = JSON.parse(restartListed.message) as { hosts: Array<{ name: string; reach: string }> };
          const listedAfterRestart = restartPayload.hosts
            .filter((h) => ['active-h', 'down-h', 'ledger-only-h', 'sim-retired'].includes(h.name))
            .map((h) => h.name);
          ctx.recorder.event('els.hosts.restart-lookup', {
            ledgerActiveNames: restarted.hosts.map((h) => h.name),
            syncedAfterRestart,
            listedAfterRestart,
            reachesAfterRestart: restartPayload.hosts,
          });
          const restartLookupOk = restartListed.exitCode === 0
            && restarted.hosts.map((h) => h.name).join(',') === 'active-h,ledger-only-h'
            && syncedAfterRestart.join(',') === 'active-h,ledger-only-h'
            && [...listedAfterRestart].sort().join(',') === 'active-h,ledger-only-h'
            && restartPayload.hosts.find((h) => h.name === 'active-h')?.reach === 'up'
            && restartPayload.hosts.find((h) => h.name === 'ledger-only-h')?.reach === 'up';

          const ok = mainOk && ledgerReadFailureOk && syncWriteFailureOk && concurrentRetireOk && restartLookupOk;
          if (!ok) {
            return {
              ok: false,
              reason: 'els-hosts-world-ledger-mismatch',
              diff: JSON.stringify({
                derivedNames,
                syncedNames,
                hostReaches,
                retiredHits,
                elapsedMs,
                ledgerReadFailure: { degradedNames, threw: ledgerReadThrew },
                syncWriteFailure: { threw: syncWriteThrew, hostsAfterFailedSync },
                concurrentRetire: { syncedAfterRetire, listedAfterRetire, reachesAfterRetire: postRetirePayload.hosts },
                restartLookup: { syncedAfterRestart, listedAfterRestart },
              }),
            };
          }
          return { ok: true };
        } finally {
          derivedNewServer.stop(true);
        }
      } finally {
        if (prevHerdrEnv === undefined) delete process.env.HERDR_ENV;
        else process.env.HERDR_ENV = prevHerdrEnv;
        resetResourceFactsCache();
        upServer.stop(true);
        hangingServer.stop(true);
        retiredServer.stop(true);
      }
    },
  },
];
