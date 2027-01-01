// GOAL-MAIN-TYPES-F5BC32A613B0-PROOF — Guardian maintenance test row keeps ActorLike meta for health check
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { maintStateEvent } from '../../../guardian-agent/maintenance.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-F5BC32A613B0-PROOF',
    title: 'Guardian maintenance test row keeps ActorLike meta for health check',
    async run(ctx) {
      const testFile = resolve(import.meta.dir, '../../../guardian-agent/maintenance.test.ts');
      const maintFile = resolve(import.meta.dir, '../../../guardian-agent/maintenance.ts');
      const eventsFile = resolve(import.meta.dir, '../../../resource-ledger/world-ledger-events.ts');
      const factsFile = resolve(import.meta.dir, '../../../kit/resource-facts/facts.ts');
      const routeFile = resolve(import.meta.dir, '../../../kit/resource-facts/route.ts');

      const opts: ts.CompilerOptions = {
        noEmit: true,
        strict: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        skipLibCheck: true,
        types: [],
      };
      const host = ts.createCompilerHost(opts);
      host.resolveModuleNames = (names) =>
        names.map((n) => {
          if (n.endsWith('/maintenance.js')) return { resolvedFileName: maintFile, extension: ts.Extension.Ts, isExternalLibraryImport: false };
          if (n.endsWith('/world-ledger-events.js')) return { resolvedFileName: eventsFile, extension: ts.Extension.Ts, isExternalLibraryImport: false };
          if (n.endsWith('/facts.js')) return { resolvedFileName: factsFile, extension: ts.Extension.Ts, isExternalLibraryImport: false };
          if (n.endsWith('/route.js')) return { resolvedFileName: routeFile, extension: ts.Extension.Ts, isExternalLibraryImport: false };
          return undefined;
        });

      const prog = ts.createProgram([testFile, maintFile, eventsFile, factsFile, routeFile], opts, host);
      const sf = prog.getSourceFile(testFile);
      if (!sf) return simWorldFailure('Could not read maintenance.test.ts', testFile);

      const diags = ts
        .getPreEmitDiagnostics(prog, sf)
        .filter((d) => d.code !== 2307 && d.code !== 2792)
        .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);

      ctx.recorder.event('maintenance-test-typecheck', { errorCount: diags.length, diags });
      if (diags.length > 0) {
        return simWorldFailure('maintenance.test.ts has type errors', diags.join('\n'));
      }

      const srcText = readFileSync(testFile, 'utf8');
      const forbidden = [
        { name: 'any', re: /\b:\s*any\b|\bas\s+any\b/u },
        { name: 'as unknown as', re: /\bas\s+unknown\s+as\b/u },
        { name: '@ts-ignore', re: /@ts-ignore/u },
      ];
      for (const f of forbidden) {
        if (f.re.test(srcText)) {
          return simWorldFailure(`Forbidden suppression ${f.name} found in maintenance.test.ts`, f.name);
        }
      }

      const at = '2026-11-27T04:00:00.000Z';
      const poolEv = maintStateEvent('host-b', { phase: 'pool', defers: 0 }, at);
      const drainEv = maintStateEvent('host-a', { phase: 'draining', defers: 0 }, at);
      if (poolEv.actor.meta?.health !== undefined) {
        return simWorldFailure('pool phase should not set meta.health', String(poolEv.actor.meta?.health));
      }
      if (drainEv.actor.meta?.health !== 'reserved') {
        return simWorldFailure('draining phase should set meta.health to reserved', String(drainEv.actor.meta?.health));
      }
      const facts = resolveFacts({
        ledger: null,
        actors: [
          {
            id: poolEv.actor.id,
            kind: 'host',
            host: 'host-b',
            declaredState: 'live',
            state: 'live',
            reason: null,
            meta: { roles: ['gate'], registryHealth: 'ready', ...poolEv.actor.meta },
          },
        ],
        policy: null,
      });
      const hostB = facts.hosts.find((h) => h.host === 'host-b');
      if (!hostB || hostB.health !== 'healthy') {
        return simWorldFailure('host-b in pool should resolve to healthy', String(hostB?.health));
      }

      ctx.recorder.event('runtime-check', { poolHealth: poolEv.actor.meta?.health ?? null, drainHealth: drainEv.actor.meta?.health, resolvedHealth: hostB.health });
      {
    const root = resolve(import.meta.dir, '../../../..');
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read TypeScript config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, ' '));
    const file = resolve(root, 'src/guardian-agent/maintenance.test.ts');
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure('Maintenance test not found', file);
    const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    if (errors.length) return simWorldFailure('Maintenance test has TypeScript diagnostics', errors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
    const row = (host: string, phase: 'pool' | 'draining' | 'maintenance'): ActorLike => {
      const event = maintStateEvent(host, { phase, defers: 0 }, '2026-11-27T04:00:00.000Z');
      return { id: event.actor.id, kind: 'host', host, declaredState: 'live', state: 'live', reason: null, meta: { roles: ['gate'], registryHealth: 'ready', ...event.actor.meta } };
    };
    const pool = row('host-b', 'pool');
    const facts = resolveFacts({ ledger: null, actors: [row('host-a', 'draining'), pool, row('host-c', 'maintenance')], policy: null });
    const hosts = hostsFor('pregate', { facts, capacity: null, probe: host => ({ host, reachable: true, load1: 0, ncpu: 1, diskFreeMb: Number.MAX_SAFE_INTEGER }) });
    if (pool.meta.health !== undefined || JSON.stringify(hosts) !== '["host-b"]') return simWorldFailure('Maintenance routing or pool health is wrong', JSON.stringify({ health: pool.meta.health, hosts }));
    ctx.recorder.event('maintenance-proof', { diagnostics: errors.length, hosts, poolHealthAbsent: pool.meta.health === undefined });
      }
      return { ok: true };
    },
  },
];
