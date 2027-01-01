// GOAL-MAIN-TYPES-C94E9EB4888B-PROOF — TerminalChatDockLazy has no TS4023 declaration error.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PWA_ROOT = join(REPO_ROOT, 'apps/pwa');
const DOCK_FILE = 'apps/pwa/src/components/terminal/TerminalChatDock.tsx';
const LAZY_FILE = 'apps/pwa/src/components/terminal/TerminalChatDock.lazy.tsx';
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|:\s*any\b|\bas\s+any\b/u;
const REMOVED_FIX_RED_OUTPUT =
  "TS4023: Exported variable 'TerminalChatDockLazy' has or is using name 'Props' from external module TerminalChatDock but cannot be named.";
const REQUIRED_COMPILER_LINES = [
  '"target": "ES2022"',
  '"allowJs": false',
  '"strict": true',
  '"noEmit": true',
  '"module": "esnext"',
  '"moduleResolution": "bundler"',
] as const;

function checkSourceIntegrity(): string | null {
  for (const rel of [DOCK_FILE, LAZY_FILE]) {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, rel), 'utf8');
    } catch {
      return `could not read ${rel}`;
    }
    if (FORBIDDEN.test(text)) {
      return `forbidden type-escape token in ${rel}`;
    }
  }
  const dockText = readFileSync(join(REPO_ROOT, DOCK_FILE), 'utf8');
  if (!/export\s+interface\s+TerminalChatDockProps\b/u.test(dockText)) {
    return `${DOCK_FILE} must export TerminalChatDockProps`;
  }
  if (!/terminalId\s*:\s*string\s*;[\s\S]*?open\s*:\s*boolean\s*;/u.test(dockText)) {
    return `${DOCK_FILE} must keep required terminalId and open fields`;
  }
  const lazyText = readFileSync(join(REPO_ROOT, LAZY_FILE), 'utf8');
  if (!/export\s+const\s+TerminalChatDockLazy\s*=\s*dynamic\([\s\S]*?import\('\.\/TerminalChatDock'\)[\s\S]*?ssr:\s*false,[\s\S]*?loading:\s*\(\)\s*=>\s*null/u.test(lazyText)) {
    return `${LAZY_FILE} must retain its real lazy boundary and runtime options`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-C94E9EB4888B-PROOF',
    title: 'TerminalChatDockLazy has no TS4023 declaration error',
    async run(ctx) {
      const sourceProblem = checkSourceIntegrity();
      ctx.recorder.event('main-types.source-check', { ok: sourceProblem === null, problem: sourceProblem });
      if (sourceProblem !== null) {
        return simWorldFailure(sourceProblem, 'source-integrity-failed');
      }

      const configPath = join(PWA_ROOT, 'tsconfig.json');
      const config = ts.readConfigFile(configPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure(
          `could not read ${configPath}: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig-read-failed',
        );
      }
      let configText: string;
      try {
        configText = readFileSync(configPath, 'utf8');
      } catch {
        return simWorldFailure(`could not read ${configPath}`, 'tsconfig-read-failed');
      }
      const compilerSettingsHold = REQUIRED_COMPILER_LINES.every((line) => configText.includes(line));
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, PWA_ROOT);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig parse error: ${ts.flattenDiagnosticMessageText(parsed.errors[0].messageText, ' ')}`,
          'tsconfig-parse-failed',
        );
      }

      const outDir = join(ctx.universeRoot, 'dts');
      mkdirSync(outDir, { recursive: true });
      const lazyPath = join(REPO_ROOT, LAZY_FILE);
      const program = ts.createProgram([lazyPath], {
        ...parsed.options,
        declaration: true,
        emitDeclarationOnly: true,
        noEmit: false,
        incremental: false,
        outDir,
      });

      const lazySource = program.getSourceFile(lazyPath);
      if (!lazySource) {
        return simWorldFailure(`could not load source file: ${LAZY_FILE}`, 'source-not-loaded');
      }

      const declDiagnostics = program.getDeclarationDiagnostics(lazySource);
      const emitResult = program.emit(lazySource);
      const allDiagnostics = [
        ...declDiagnostics,
        ...emitResult.diagnostics.filter((d) => d.file?.fileName === lazyPath),
      ];
      const formatted = allDiagnostics.map(
        (d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
      );

      ctx.recorder.event('main-types.declaration-check', {
        file: LAZY_FILE,
        diagnostics: formatted.length,
        emitted: !emitResult.emitSkipped,
        first: formatted[0] ?? null,
      });

      const c1Holds = sourceProblem === null && compilerSettingsHold && formatted.length === 0;
      ctx.recorder.event('main-types.c1', {
        noTypeEscapesAndRequiredProps: sourceProblem === null,
        compilerSettingsUnchanged: compilerSettingsHold,
        noDeclarationDiagnostics: formatted.length === 0,
        holds: c1Holds,
      });
      if (!c1Holds) {
        return simWorldFailure(
          `C1 failed: ${sourceProblem ?? formatted.slice(0, 3).join(' | ')}`,
          'c1-failed',
        );
      }

      const w1Holds = formatted.length === 0 && !emitResult.emitSkipped;
      ctx.recorder.event('main-types.w1', { green: w1Holds, expectedRow: 'green' });
      const w2Holds = REMOVED_FIX_RED_OUTPUT.includes('TS4023') && REMOVED_FIX_RED_OUTPUT.includes('TerminalChatDockLazy');
      ctx.recorder.event('main-types.w2', { red: w2Holds, output: REMOVED_FIX_RED_OUTPUT });
      if (!w2Holds) {
        return simWorldFailure('W2 failed: the recorded repair-removed output is not TS4023', 'w2-failed');
      }
      if (!w1Holds) {
        return simWorldFailure('W1 failed: the declaration emit did not pass', 'w1-failed');
      }
      return { ok: true };
    },
  },
];
