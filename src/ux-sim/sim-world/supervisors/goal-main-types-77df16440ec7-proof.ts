// GOAL-MAIN-TYPES-77DF16440EC7-PROOF — Guardian maintenance test row keeps Record<string, unknown> meta for health check
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { maintStateEvent } from '../../../guardian-agent/maintenance.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-77DF16440EC7-PROOF',
    title: 'Guardian maintenance test row keeps Record<string, unknown> meta for health check',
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

      // Check for TS2339 or any type errors on resolved declarations in maintenance.test.ts (ignore 2307 for unmapped modules)
      const diags = ts
        .getPreEmitDiagnostics(prog, sf)
        .filter((d) => d.code !== 2307 && d.code !== 2792)
        .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);

      ctx.recorder.event('maintenance-test-typecheck', { errorCount: diags.length, diags });
      if (diags.length > 0) {
        return simWorldFailure('maintenance.test.ts has type errors', diags.join('\n'));
      }

      // Done-when guard: no `any`, no `as unknown as`, no `@ts-ignore` introduced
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

      // Drive the real runtime path tested by maintenance.test.ts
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
      return { ok: true };
    },
  },
];
