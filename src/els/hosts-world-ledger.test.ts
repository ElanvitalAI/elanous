// ELS-HOSTS-FROM-WORLD-LEDGER — unit + test-universe proof:
//   C1: els/hosts.json derives active els hosts from world host ledger; retired hosts leave immediately;
//       els ls queries hosts in parallel under a bounded timeout (DNS + fetch).
//   E1: a host retired in the world ledger but still present in hosts.json is dropped on the next derive.
//   U1: retiring a host in a test-universe world ledger + running els ls with an unreachable host excludes
//       the retired host and completes within the short timeout.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveHostsFromWorldLedger, elsHostsPath, fetchHostJson, loadHostRegistry } from './hosts.js';
import { federation } from './federation-client.js';
import { resetResourceFactsCache } from '../kit/resource-facts/facts.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const scratchDirs: string[] = [];
afterEach(() => {
  resetResourceFactsCache();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeScratch(): string {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const dir = mkdtempSync(join(base, 'els-world-hosts-'));
  scratchDirs.push(dir);
  return dir;
}

describe('ELS-HOSTS-FROM-WORLD-LEDGER', () => {
  test('C1/E1: drops retired world-ledger hosts still in hosts.json and syncs derived active hosts with els endpoints', () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    const hostsFile = elsHostsPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });

    // Stale hosts.json still lists retired `gcp3` and `mbp` alongside active `msb1`.
    writeFileSync(
      hostsFile,
      JSON.stringify({
        hosts: [
          { name: 'msb1', baseUrl: 'http://127.0.0.1:8791' },
          { name: 'gcp3', baseUrl: 'http://127.0.0.1:8792' },
          { name: 'mbp', baseUrl: 'http://127.0.0.1:8793' },
        ],
      }),
    );

    // Record active hosts (`msb1`, plus newly added `aws-els` carrying an elsBaseUrl in world ledger)
    // and retire `gcp3` + `mbp` in the world host ledger.
    writeHost({ op: 'add', host: 'msb1', by: 'GUARDIAN', reason: 'active els host', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'add', host: 'gcp3', by: 'GUARDIAN', reason: 'old cloud host', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'retire', host: 'gcp3', by: 'GUARDIAN', reason: 'retired vm' }, { ledgerPath });
    writeHost({ op: 'add', host: 'mbp', by: 'GUARDIAN', reason: 'sold mac', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'retire', host: 'mbp', by: 'GUARDIAN', reason: 'sold laptop' }, { ledgerPath });

    // Inject world-actor with elsBaseUrl for an active host not yet in hosts.json.
    const eventsRaw = readFileSync(ledgerPath, 'utf8');
    const actorEvent = {
      event: 'world-actor',
      at: '2026-12-09T04:00:00.000Z',
      by: 'GUARDIAN',
      actor: {
        id: 'host:node-new',
        kind: 'host',
        mode: 'owner',
        host: 'node-new',
        registered: true,
        owner: 'GUARDIAN',
        meta: { tags: ['role:els'], registryState: 'active', registryHealth: 'ready', elsBaseUrl: 'http://127.0.0.1:8799' },
      },
    };
    writeFileSync(ledgerPath, `${eventsRaw}${JSON.stringify(actorEvent)}\n`, 'utf8');

    const derived = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'self-hq', syncFile: true });
    expect(derived.hosts.map((h) => h.name)).toEqual(['msb1', 'node-new']);

    const synced = loadHostRegistry(hostsFile);
    expect(synced.hosts.map((h) => h.name)).toEqual(['msb1', 'node-new']);
  });

  test('an address given once stays when later rows of the host carry none; a new one replaces it; a rewritten ledger is read again', () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    writeHost({ op: 'add', host: 'node-a', by: 'GUARDIAN', reason: 'els host', addTags: ['role:els'] }, { ledgerPath });
    const base = readFileSync(ledgerPath, 'utf8');
    const row = (at: number, meta: Record<string, unknown>) => `${JSON.stringify({ event: 'world-actor', at: new Date(Date.parse('2026-12-24T00:00:00.000Z') + at * 1000).toISOString(), by: 'GUARDIAN',
      actor: { id: 'host:node-a', kind: 'host', mode: 'owner', host: 'node-a', registered: true, owner: 'GUARDIAN', meta: { tags: ['role:els'], registryState: 'active', registryHealth: 'ready', ...meta } } })}\n`;
    const url = () => { resetResourceFactsCache(); return deriveHostsFromWorldLedger({ stateRoot, selfHost: 'self-hq' }).hosts.map((h) => `${h.name} ${h.baseUrl}`); };
    writeFileSync(ledgerPath, base + row(1, { elsBaseUrl: 'http://127.0.0.1:8801' }) + row(2, { load1: 3 }));
    expect(url()).toEqual(['node-a http://127.0.0.1:8801']);
    writeFileSync(ledgerPath, readFileSync(ledgerPath, 'utf8') + row(3, { load1: 4 }) + row(4, { elsBaseUrl: 'http://127.0.0.1:8802' }) + row(5, { load1: 5 }));
    expect(url()).toEqual(['node-a http://127.0.0.1:8802']);
    writeFileSync(ledgerPath, base + row(1, { elsBaseUrl: 'http://127.0.0.1:8803' }));
    expect(url()).toEqual(['node-a http://127.0.0.1:8803']);
  });

  test('RAIL-RELIABILITY-1210: federation.yaml naming this HQ (by its hq name) or hosts the world lost is not a registry error; a live world els host without a URL still is', () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });
    writeFileSync(elsHostsPath(stateRoot), JSON.stringify({ hosts: [{ name: 'msb1', baseUrl: 'http://127.0.0.1:8791' }] }));
    // 12-10 HQ: the OS hostname is «Studio-Mac», federation.yaml calls this machine «hq-self»; «sold-mbp» is unknown to the world,
    // «stopped-vm» is down in the registry, «live-nourl» is an active world host nobody gave an els URL.
    writeFileSync(join(stateRoot, 'federation.yaml'), [
      'version: 1', 'hosts:', '  hq-self: { ssh: hq-self }', '  msb1: { ssh: msb1 }', '  sold-mbp: { ssh: sold-mbp }',
      '  stopped-vm: { ssh: stopped-vm }', '  live-nourl: { ssh: live-nourl }',
      'spaces:', '  OP: { coordinator: OP, seats: [OP] }', 'seats:', '  OP: { runtime: shell, host: local, cwd: /tmp, title: OP }', '',
    ].join('\n'));
    for (const host of ['msb1', 'stopped-vm']) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'world host', addTags: ['role:els'] }, { ledgerPath });
    for (const host of ['hq-self', 'live-nourl']) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'world els host', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'set', host: 'stopped-vm', by: 'GUARDIAN', reason: 'stopped', health: 'down' }, { ledgerPath });

    const derived = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'Studio-Mac', selfAliases: ['hq-self'] });
    expect(derived.hosts.map((h) => h.name)).toEqual(['msb1']);
    expect(derived.rejected).toEqual(['live-nourl: cannot derive tailnet baseUrl (provide tailnetDomain or existing hosts.json entry)']);

    // without the alias the HQ rejects itself — the 12-10 «els-host-registry-invalid» shape
    resetResourceFactsCache();
    const before = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'Studio-Mac' });
    expect(before.rejected.some((r) => r.startsWith('hq-self:'))).toBe(true);
  });

  test('ELS-UPDATE-ALL-LEDGER-ROLE: a live world host that is not an els peer (no role:els · no elsBaseUrl) is not a registry error — the 12-11 aws2 rail scene', () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });
    writeFileSync(elsHostsPath(stateRoot), JSON.stringify({ hosts: [{ name: 'msb1', baseUrl: 'http://127.0.0.1:8791' }] }));
    // 12-11 rail log (relay-1151 · 12:00): «els update-all: els-host-registry-invalid» · `els ls --json` rejectedHosts =
    // ['aws2: cannot derive tailnet baseUrl …'] · aws2 = codex mirror / gate / hand VM, els-refresh «no-service».
    writeFileSync(join(stateRoot, 'federation.yaml'), [
      'version: 1', 'hosts:', '  msb1: { ssh: msb1 }', '  aws2: { ssh: aws2 }', '  els-vm: { ssh: els-vm }',
      'spaces:', '  OP: { coordinator: OP, seats: [OP] }', 'seats:', '  OP: { runtime: shell, host: local, cwd: /tmp, title: OP }', '',
    ].join('\n'));
    writeHost({ op: 'add', host: 'msb1', by: 'GUARDIAN', reason: 'world host', addTags: ['role:els'] }, { ledgerPath });
    writeHost({ op: 'add', host: 'aws2', by: 'GUARDIAN', reason: 'codex mirror', addTags: ['role:codex-mirror', 'cloud:aws'] }, { ledgerPath });
    writeHost({ op: 'add', host: 'els-vm', by: 'GUARDIAN', reason: 'els peer', addTags: ['role:els'] }, { ledgerPath });

    const derived = deriveHostsFromWorldLedger({ stateRoot, selfHost: 'Studio-Mac' });
    expect(derived.hosts.map((h) => h.name)).toEqual(['msb1']);
    // aws2 is dropped quietly; a declared els peer without a URL is still the operator's to fix
    expect(derived.rejected).toEqual(['els-vm: cannot derive tailnet baseUrl (provide tailnetDomain or existing hosts.json entry)']);
  });

  test('C1/U1: fetchHostJson bounds total wait to timeoutMs and federation.list queries active hosts in parallel', async () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });
    writeFileSync(
      join(stateRoot, 'els-remote-ls.yaml'),
      'version: 1\nremote_ls:\n  timeout_ms: 200\n  poll_every_ticks: 3\n  down_after_failures: 3\n',
      'utf8',
    );

    let retiredHits = 0;
    const upServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async () => {
        await Bun.sleep(100);
        return Response.json({
          host: 'up-host',
          panes: [{ ws: 'HQ', tab: 't1', pane: 'p1', title: 'ok', cwd: '/tmp', state: 'idle' }],
        });
      },
    });
    const slowDownServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async () => {
        await Bun.sleep(1500);
        return Response.json({ host: 'down-host', panes: [] });
      },
    });
    const retiredServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => {
        retiredHits += 1;
        return Response.json({ host: 'retired-host', panes: [] });
      },
    });

    const prevConfig = getElanousConfigDirOverride();
    setElanousConfigDir(stateRoot);
    try {
      writeFileSync(
        elsHostsPath(stateRoot),
        JSON.stringify({
          hosts: [
            { name: 'up-host', baseUrl: `http://127.0.0.1:${upServer.port}` },
            { name: 'down-host', baseUrl: `http://127.0.0.1:${slowDownServer.port}` },
            { name: 'retired-host', baseUrl: `http://127.0.0.1:${retiredServer.port}` },
          ],
        }),
      );

      writeHost({ op: 'add', host: 'up-host', by: 'GUARDIAN', reason: 'active', addTags: ['role:els'] }, { ledgerPath });
      writeHost({ op: 'add', host: 'down-host', by: 'GUARDIAN', reason: 'active-unreachable', addTags: ['role:els'] }, { ledgerPath });
      writeHost({ op: 'add', host: 'retired-host', by: 'GUARDIAN', reason: 'retiring' }, { ledgerPath });
      writeHost({ op: 'retire', host: 'retired-host', by: 'GUARDIAN', reason: 'retired' }, { ledgerPath });

      const slowDelayMs = 1500;
      // Directly assert fetchHostJson single-host deadline enforcement.
      const tSingle = Date.now();
      await expect(
        fetchHostJson({ name: 'down-host', baseUrl: `http://127.0.0.1:${slowDownServer.port}` }, '/els/ls', 150),
      ).rejects.toThrow();
      expect(Date.now() - tSingle < slowDelayMs).toBe(true);

      // Run federation.list() with active + hanging hosts in parallel.
      const tFed = Date.now();
      const fed = federation(undefined, stateRoot);
      const result = await fed.list();
      const elapsedMs = Date.now() - tFed;

      // Local socket isn't running so exitCode=0 with up-host + down-host (retired-host completely absent and 0 HTTP calls).
      expect(result.exitCode).toBe(0);
      const parsed = JSON.parse(result.message) as { hosts: Array<{ name: string; reach: string }> };
      expect(parsed.hosts.map((h) => [h.name, h.reach])).toEqual([
        [expect.any(String), 'down'],
        ['up-host', 'up'],
        ['down-host', 'down'],
      ]);
      expect(retiredHits).toBe(0);
      expect(elapsedMs < slowDelayMs).toBe(true);
    } finally {
      if (prevConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(prevConfig);
      upServer.stop(true);
      slowDownServer.stop(true);
      retiredServer.stop(true);
    }
  });

  test('U1 CLI test-universe: simCli side ls --json with temp --config-dir drops retired host and times out unreachable host fast', async () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });
    writeFileSync(
      join(stateRoot, 'els-remote-ls.yaml'),
      'version: 1\nremote_ls:\n  timeout_ms: 200\n  poll_every_ticks: 3\n  down_after_failures: 3\n',
      'utf8',
    );

    let retiredHits = 0;
    const upServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => Response.json({ host: 'up-cli', panes: [{ ws: 'W1', tab: 't1', pane: 'p1', title: 'cli', cwd: '/tmp', state: 'idle' }] }),
    });
    const slowDelayMs = 1500;
    let slowReplies = 0;
    let slowAborted = 0;
    const slowServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => new Promise((resolve) => {
        const timer = setTimeout(() => {
          slowReplies++;
          resolve(Response.json({ host: 'slow-cli', panes: [] }));
        }, slowDelayMs);
        req.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          slowAborted++;
          resolve(new Response(null, { status: 499 }));
        }, { once: true });
      }),
    });
    const retiredServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => { retiredHits += 1; return Response.json({ host: 'retired-cli', panes: [] }); },
    });

    try {
      writeFileSync(
        elsHostsPath(stateRoot),
        JSON.stringify({
          hosts: [
            { name: 'up-cli', baseUrl: `http://127.0.0.1:${upServer.port}` },
            { name: 'slow-cli', baseUrl: `http://127.0.0.1:${slowServer.port}` },
            { name: 'retired-cli', baseUrl: `http://127.0.0.1:${retiredServer.port}` },
          ],
        }),
      );
      writeHost({ op: 'add', host: 'up-cli', by: 'GUARDIAN', reason: 'active', addTags: ['role:els'] }, { ledgerPath });
      writeHost({ op: 'add', host: 'slow-cli', by: 'GUARDIAN', reason: 'active', addTags: ['role:els'] }, { ledgerPath });
      writeHost({ op: 'add', host: 'retired-cli', by: 'GUARDIAN', reason: 'retiring' }, { ledgerPath });
      writeHost({ op: 'retire', host: 'retired-cli', by: 'GUARDIAN', reason: 'retired' }, { ledgerPath });

      const proc = await simCli(['side', 'ls', '--json'], {
        mode: 'spawn',
        stateRoot,
        allowPaths: [['side', 'ls']],
      });

      expect(proc.exitCode, proc.stderr).toBe(0);
      const parsed = JSON.parse(proc.stdout) as { hosts: Array<{ name: string; reach: string }> };
      expect(parsed.hosts.some((h) => h.name === 'retired-cli')).toBe(false);
      expect(parsed.hosts.find((h) => h.name === 'up-cli')?.reach).toBe('up');
      expect(parsed.hosts.find((h) => h.name === 'slow-cli')?.reach).toBe('down');
      expect(retiredHits).toBe(0);
      // The slow response is aborted by the CLI's timeout before it can reply; CLI boot and exit time are irrelevant.
      expect(slowAborted).toBe(1);
      expect(slowReplies).toBe(0);
    } finally {
      upServer.stop(true);
      slowServer.stop(true);
      retiredServer.stop(true);
    }
  });

  test('isolation: federation(undefined, customStateRoot) ignores ambient HERDR_ENV=1 and ambient hosts.json', async () => {
    const stateRoot = makeScratch();
    const ledgerPath = resourceLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'els'), { recursive: true });
    const isoServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => Response.json({ host: 'iso-only', panes: [] }),
    });
    writeFileSync(elsHostsPath(stateRoot), JSON.stringify({ hosts: [{ name: 'iso-only', baseUrl: `http://127.0.0.1:${isoServer.port}` }] }));
    writeHost({ op: 'add', host: 'iso-only', by: 'GUARDIAN', reason: 'isolated', addTags: ['role:els'] }, { ledgerPath });

    const prevHerdr = process.env.HERDR_ENV;
    process.env.HERDR_ENV = '1';
    try {
      const listed = await federation(undefined, stateRoot).list();
      expect(listed.exitCode).toBe(0);
      const parsed = JSON.parse(listed.message) as { hosts: Array<{ name: string }> };
      expect(parsed.hosts.some((h) => h.name === 'iso-only')).toBe(true);
      expect(parsed.hosts.some((h) => h.name === 'herdr')).toBe(false);
    } finally {
      isoServer.stop(true);
      if (prevHerdr === undefined) delete process.env.HERDR_ENV;
      else process.env.HERDR_ENV = prevHerdr;
    }
  });
});
