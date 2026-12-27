// GOAL-MAIN-TYPES-F7880B0B288C-PROOF — Verify app-build-plugin.test.ts has zero TS2322 errors and preserves local-build behavior
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { runAppBuild } from '../../../agent/app-build-plugin.js';
import { runLocalAppBuild } from '../../../graph-runner/app-build/local-build.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-F7880B0B288C-PROOF',
    title: 'Verify app-build-plugin.test.ts has zero TS2322 errors and preserves local-build behavior',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const testFile = resolve(repoRoot, 'src/agent/app-build-plugin.test.ts');
      const configPath = resolve(repoRoot, 'tsconfig.json');

      const config = ts.readConfigFile(configPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure('cannot read tsconfig.json', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repoRoot);
      if (parsed.errors.length) {
        return simWorldFailure('invalid tsconfig.json', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
      }

      const program = ts.createProgram([testFile], { ...parsed.options, noEmit: true });
      const sourceFile = program.getSourceFile(testFile);
      if (!sourceFile) {
        return simWorldFailure('app-build-plugin.test.ts missing from program', testFile);
      }

      const diagnostics = [
        ...program.getSyntacticDiagnostics(sourceFile),
        ...program.getSemanticDiagnostics(sourceFile),
      ];
      if (diagnostics.length > 0) {
        return simWorldFailure(
          'app-build-plugin.test.ts has type errors',
          diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'),
        );
      }

      const testText = readFileSync(testFile, 'utf8');
      if (/@ts-ignore|@ts-expect-error|as unknown as/.test(testText.split('localOutput')[1] ?? '')) {
        return simWorldFailure('forbidden type suppression in localOutput section', 'found suppression');
      }

      const localBuildDeps = {
        addressDoor: async () => 'open' as const,
        probe: async () => ({ llmSecrets: [], secretNames: [], local: { tools: [] } }),
        start: async () => ({ started: true, port: 31500, localUrl: 'http://127.0.0.1:31500/' }),
        open: async () => '<html><body><h1>Local Translator Service</h1><p>Translate Korean, English, and Japanese text directly on your machine without publishing.</p><ul><li>Fast local workspace execution</li><li>Private environment key handling</li></ul></body></html>',
      };

      const direct = await runLocalAppBuild({ ask: '번역 서비스 만들어줘', cwd: ctx.universeRoot }, localBuildDeps);
      if (direct.status !== 'local-build' || direct.buildComplete !== true || direct.page.state !== 'filled') {
        return simWorldFailure('runLocalAppBuild did not produce filled local-build output', JSON.stringify(direct));
      }

      const viaPlugin = await runAppBuild(
        'app_build',
        { ask: '번역 서비스 만들어줘' },
        { surface: 'tui', cliToolCwd: ctx.universeRoot },
        { localRun: input => runLocalAppBuild(input, localBuildDeps) },
      );
      if (
        viaPlugin.status !== 'local-build'
        || viaPlugin.buildComplete !== true
        || viaPlugin.local?.page.state !== 'filled'
        || viaPlugin.publish?.code !== 'VERIFIED_OWNER_REQUIRED'
      ) {
        return simWorldFailure('runAppBuild local path did not preserve page and publish gate', JSON.stringify(viaPlugin));
      }

      const external = await runAppBuild(
        'app_build',
        { ask: '번역 서비스 만들어줘' },
        { surface: 'tui', cliToolCwd: ctx.universeRoot, requestOrigin: 'external-agent' },
        { localRun: async () => { throw new Error('must not run for external-agent'); } },
      );
      if (external.status !== 'rejected') {
        return simWorldFailure('external-agent was not rejected', JSON.stringify(external));
      }

      ctx.recorder.event('main-types-f7880b0b288c-proof', {
        diagnostics: diagnostics.length,
        pageState: viaPlugin.local.page.state,
        publishCode: viaPlugin.publish.code,
      });
      return { ok: true };
    },
  },
];
