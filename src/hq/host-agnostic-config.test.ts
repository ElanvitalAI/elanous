// HQ-HOST-AGNOSTIC-CONFIG (0.4.3 P1) —
//   - Unified config dir resolver (~/.elanous vs ~/.elanous-hqcfg) with zero hardcoded hostnames
//   - Package-bundled `bin/hq-fence` listed in package.json `bin`
//   - `hosts.json` derived automatically from `federation.yaml` per host (0 manual merging)
//   - `targets.self` resolved dynamically via `resolveSelfHostName` (0 hardcoded hostnames)
//   - `els supervisor` emits `--http <tailnet-bind>` and `COLORTERM=truecolor`
import { afterEach, describe, expect, test } from 'bun:test';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deriveHostsFromFederation, loadHostRegistryWithFederation } from '../els/hosts.js';
import { renderPlist, serveCommandFor } from '../els/supervisor.js';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { resolveBundledHqFenceBin, resolveHqConfigDir, resolveSelfHostName } from './fence-audit.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const REPO_ROOT = resolve(import.meta.dir, '../..');

const FEDERATION_YAML = [
  'version: 1',
  'hosts:',
  '  host-alpha: { ssh: host-alpha }',
  '  host-beta: { ssh: host-beta }',
  '  host-gamma: { ssh: host-gamma }',
  'spaces:',
  '  OP: { coordinator: OP, seats: [OP] }',
  'seats:',
  '  OP: { runtime: shell, host: local, cwd: /tmp, title: OP }',
  '',
].join('\n');

describe('HQ-HOST-AGNOSTIC-CONFIG', () => {
  test('same commands resolve config dir, self host, and peer hosts consistently across 3 distinct hosts with 0 hardcoded hostnames', () => {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/federation.yaml');
    expect(parsed.errors).toEqual([]);

    const fixtures = [
      { host: 'host-alpha', cfgStyle: 'elanous' as const, expectedPeers: ['host-beta', 'host-gamma'] },
      { host: 'host-beta', cfgStyle: 'hqcfg' as const, expectedPeers: ['host-alpha', 'host-gamma'] },
      { host: 'host-gamma', cfgStyle: 'hostfile' as const, expectedPeers: ['host-alpha', 'host-beta'] },
    ];

    for (const fx of fixtures) {
      const home = mkdtempSync(join(tmpdir(), `hq-agnostic-${fx.host}-`));
      temps.push(home);
      const stateRoot = join(home, '.elanous');
      mkdirSync(stateRoot, { recursive: true });
      writeFileSync(join(stateRoot, 'federation.yaml'), FEDERATION_YAML, 'utf8');

      if (fx.cfgStyle === 'elanous') {
        writeFileSync(join(stateRoot, 'config.json'), JSON.stringify({ hq: { hostName: fx.host } }), 'utf8');
        expect(resolveHqConfigDir({ home })).toBe(stateRoot);
      } else if (fx.cfgStyle === 'hqcfg') {
        const hqCfg = join(home, '.elanous-hqcfg');
        mkdirSync(hqCfg, { recursive: true });
        writeFileSync(join(hqCfg, 'config.json'), JSON.stringify({ hq: { hostName: fx.host } }), 'utf8');
        expect(resolveHqConfigDir({ home })).toBe(hqCfg);
      } else {
        mkdirSync(join(home, '.elanous-hq'), { recursive: true });
        writeFileSync(join(home, '.elanous-hq', 'host'), `${fx.host}\n`, 'utf8');
        expect(resolveHqConfigDir({ home })).toBe(stateRoot);
      }

      // Dynamic self identity (never hardcoded to a single primary host).
      expect(resolveSelfHostName({ home, osHostname: 'fallback-os.local' })).toBe(fx.host);

      // hosts.json derived directly from federation.yaml excluding self (0 manual merging).
      const derived = loadHostRegistryWithFederation(stateRoot, {
        selfHost: fx.host,
        tailnetDomain: 'tailnet.ts.net',
      });
      expect(derived.rejected).toEqual([]);
      expect(derived.hosts.map((h) => h.name)).toEqual(fx.expectedPeers);
      expect(derived.hosts.every((h) => h.baseUrl.endsWith('.tailnet.ts.net:8790'))).toBe(true);
    }

    // Direct federation derivation preserves existing attach metadata when present.
    const preserved = deriveHostsFromFederation(parsed.config!, 'host-alpha', {
      tailnetDomain: 'tailnet.ts.net',
      existing: {
        hosts: [{
          name: 'host-beta',
          baseUrl: 'http://host-beta.tailnet.ts.net:9001',
          attach: { sshTarget: 'op@host-beta.tailnet.ts.net', knownHostsFile: '/tmp/known_hosts' },
        }],
        rejected: [],
      },
    });
    expect(preserved.hosts.find((h) => h.name === 'host-beta')?.baseUrl).toBe('http://host-beta.tailnet.ts.net:9001');
    expect(preserved.hosts.find((h) => h.name === 'host-beta')?.attach?.sshTarget).toBe('op@host-beta.tailnet.ts.net');
    expect(preserved.hosts.find((h) => h.name === 'host-gamma')?.baseUrl).toBe('http://host-gamma.tailnet.ts.net:8790');
  });

  test('hq-fence binary is bundled in package bin/ and declared in package.json', () => {
    const bundled = resolveBundledHqFenceBin({ packageRoot: REPO_ROOT });
    expect(bundled).toBe(join(REPO_ROOT, 'bin', 'hq-fence'));
    accessSync(bundled!, constants.X_OK);
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { bin?: Record<string, string> };
    expect(pkg.bin?.['hq-fence']).toBe('./bin/hq-fence');
    const body = readFileSync(bundled!, 'utf8');
    expect(body).toContain('resolve_config_dir');
    expect(body).toContain('.elanous-hqcfg');
  });

  test('els supervisor builds remote --http tailnet command, renders COLORTERM=truecolor, and refuses public binds', () => {
    const argv = serveCommandFor({
      home: '/tmp/host-home',
      exists: () => true,
      execPath: '/usr/local/bin/bun',
      httpBind: '100.64.10.20:8790',
    });
    expect(argv).toEqual(['/tmp/host-home/.local/share/elanous/bin/elanous', 'side', 'serve', '--http', '100.64.10.20:8790']);

    const plist = renderPlist(argv, '/tmp/els.log', '/usr/bin:/bin', { TERM: 'xterm-256color' });
    expect(plist).toContain('<string>--http</string>');
    expect(plist).toContain('<string>100.64.10.20:8790</string>');
    expect(plist).toContain('<key>COLORTERM</key><string>truecolor</string>');
    expect(plist).toContain('<key>TERM</key><string>xterm-256color</string>');

    expect(() => serveCommandFor({
      home: '/tmp/host-home',
      exists: () => true,
      execPath: '/usr/local/bin/bun',
      httpBind: '0.0.0.0:8790',
    })).toThrow('loopback or tailnet');
  });
});
