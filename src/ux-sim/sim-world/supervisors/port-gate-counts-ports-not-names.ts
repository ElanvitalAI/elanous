import { strictEqual } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderDaemonPortBaseline,
  runDaemonPortGate,
  scanDaemonPortSource,
  scanDaemonPorts,
} from '../../../../scripts/ci-daemon-port-gate.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function createSyntheticRepo(root: string, files: Record<string, string>): void {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'daemon-port-baseline.txt'), renderDaemonPortBaseline(new Map()));
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    mkdirSync(join(fullPath, '..'), { recursive: true });
    writeFileSync(fullPath, content);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PORT-GATE-COUNTS-PORTS-NOT-NAMES',
    title: 'Port gate counts port literals in numbers and addresses, not inside filenames, import paths, or IDs',
    async run(ctx) {
      const p = DEFAULT_NEXUS_HTTP_PORT;
      const issue64277Source = [
        `import { simWorldScenarios as c2 } from './promise-kept-nexus-port-${p}-probe-rest-c2.js';`,
        `export const id = 'PROMISE-KEPT-NEXUS-PORT-${p}-PROBE-REST-C2';`,
        'export const ref = c2;',
      ].join('\n');

      // C1: #64277 import path and id lines must not be counted, and the gate must pass.
      const c1Hits = scanDaemonPortSource(issue64277Source);
      if (c1Hits.length !== 0) {
        return simWorldFailure(
          `C1: expected 0 hits for #64277 import-path/id lines, got ${c1Hits.length} (${c1Hits.map(h => h.lineNumber).join(',')})`,
          'C1 false positive on #64277 name digits',
        );
      }
      const c1Repo = join(ctx.universeRoot, 'c1-issue-64277');
      createSyntheticRepo(c1Repo, { 'src/scene.ts': issue64277Source });
      const c1Logs: string[] = [];
      const c1Exit = runDaemonPortGate({
        args: [],
        cwd: c1Repo,
        log: msg => c1Logs.push(msg),
        error: msg => c1Logs.push(msg),
      });
      strictEqual(c1Exit, 0);
      ctx.recorder.event('port_gate.c1_issue_64277', { hits: c1Hits.length, exitCode: c1Exit });

      // C2a: literal port inside an address (fetch) must be counted and fail the gate.
      const addrSource = `export const ping = () => fetch('http://127.0.0.1:${p}/health');\n`;
      const addrRepo = join(ctx.universeRoot, 'c2-address');
      createSyntheticRepo(addrRepo, { 'src/addr.ts': addrSource });
      const addrHits = scanDaemonPortSource(addrSource);
      strictEqual(addrHits.length, 1);
      const addrErrors: string[] = [];
      const addrExit = runDaemonPortGate({
        args: [],
        cwd: addrRepo,
        log: () => {},
        error: msg => addrErrors.push(msg),
      });
      strictEqual(addrExit, 1);
      if (!addrErrors.some(line => line.includes('+1 daemon port line(s)'))) {
        return simWorldFailure(`C2a: expected +1 daemon port line(s), got: ${addrErrors.join(' | ')}`, 'C2a missing violation');
      }
      ctx.recorder.event('port_gate.c2_address', { hits: addrHits.length, exitCode: addrExit });

      // C2b: literal port used as a numeric constant must be counted and fail the gate.
      const numSource = `export const DAEMON_PORT = ${p};\n`;
      const numRepo = join(ctx.universeRoot, 'c2-numeric');
      createSyntheticRepo(numRepo, { 'src/num.ts': numSource });
      const numHits = scanDaemonPortSource(numSource);
      strictEqual(numHits.length, 1);
      const numErrors: string[] = [];
      const numExit = runDaemonPortGate({
        args: [],
        cwd: numRepo,
        log: () => {},
        error: msg => numErrors.push(msg),
      });
      strictEqual(numExit, 1);
      if (!numErrors.some(line => line.includes('+1 daemon port line(s)'))) {
        return simWorldFailure(`C2b: expected +1 daemon port line(s), got: ${numErrors.join(' | ')}`, 'C2b missing violation');
      }
      ctx.recorder.event('port_gate.c2_numeric', { hits: numHits.length, exitCode: numExit });

      // E1: a single line containing both a name with the digits and a real literal port is counted once.
      const mixedSource = `import { s } from './promise-kept-nexus-port-${p}-probe-rest-c2.js'; export const port = ${p}; // ${p}\n`;
      const mixedRepo = join(ctx.universeRoot, 'e1-mixed');
      createSyntheticRepo(mixedRepo, { 'src/mixed.ts': mixedSource });
      const mixedMap = scanDaemonPorts(mixedRepo);
      const mixedHits = mixedMap.get('src/mixed.ts') ?? [];
      strictEqual(mixedHits.length, 1);
      strictEqual(mixedHits[0]?.lineNumber, 1);
      const mixedExit = runDaemonPortGate({
        args: [],
        cwd: mixedRepo,
        log: () => {},
        error: () => {},
      });
      strictEqual(mixedExit, 1);
      ctx.recorder.event('port_gate.e1_mixed_line', { hits: mixedHits.length, exitCode: mixedExit });

      return { ok: true };
    },
  },
];
