// Proof scene for MAIN-BROKEN-WEB-BUILD-4C0CB79B57D5: MyAppChatCard builds on main and fails when the instantAiUsage narrowing is removed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PWA_ROOT = join(REPO_ROOT, 'apps/pwa');
const CARD_PATH = join(PWA_ROOT, 'src/components/chat/blocks/MyAppChatCard.tsx');
const TSCONFIG_PATH = join(PWA_ROOT, 'tsconfig.json');

function typecheckPwaWithOverride(overrideSource?: string): {
  diagnostics: readonly ts.Diagnostic[];
  cardIncluded: boolean;
} {
  const configFile = ts.readConfigFile(TSCONFIG_PATH, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(TSCONFIG_PATH));
  const cardIncluded = parsed.fileNames.some((file) => resolve(file) === CARD_PATH);
  const host = ts.createCompilerHost(parsed.options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  if (overrideSource !== undefined) {
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
      if (resolve(fileName) === CARD_PATH) {
        return ts.createSourceFile(fileName, overrideSource, languageVersion);
      }
      return origGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    };
  }
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const cardFile = program.getSourceFile(CARD_PATH);
  const diagnostics = cardFile ? program.getSemanticDiagnostics(cardFile) : [];
  return { diagnostics, cardIncluded };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-BROKEN-WEB-BUILD-4C0CB79B57D5-PROOF',
  title: 'MyAppChatCard compiles on main and fails typecheck if instantAiUsage narrowing is removed',
  async run(ctx) {
    assert.ok(existsSync(CARD_PATH), 'MyAppChatCard.tsx must exist');
    const currentSource = readFileSync(CARD_PATH, 'utf8');

    // C1 / U1: MyAppChatCard.tsx stays in apps/pwa/tsconfig.json and compiles cleanly on main.
    const clean = typecheckPwaWithOverride();
    assert.equal(clean.cardIncluded, true, 'MyAppChatCard.tsx must not be excluded from apps/pwa/tsconfig.json');
    assert.deepEqual(
      clean.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      [],
      'MyAppChatCard.tsx must have zero semantic diagnostics on main',
    );

    // E1: Removing the 'calls' in result.app.instantAiUsage narrowing reproduces the 4c0cb79b57d5 build failure.
    const narrowedExpr = "result.app.instantAiUsage && 'calls' in result.app.instantAiUsage && !!result.app.instantAiUsage.calls";
    assert.ok(currentSource.includes(narrowedExpr), 'MyAppChatCard.tsx must contain the instantAiUsage calls narrowing');
    const brokenSource = currentSource.replace(narrowedExpr, '!!result.app.instantAiUsage?.calls');
    const broken = typecheckPwaWithOverride(brokenSource);
    const brokenMessages = broken.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.ok(
      brokenMessages.some((msg) => msg.includes("Property 'calls' does not exist")),
      `Expected TS2339 on instantAiUsage.calls when repair is removed, got: ${JSON.stringify(brokenMessages)}`,
    );

    ctx.recorder.event('web-build-proof', {
      cardIncluded: clean.cardIncluded,
      cleanErrors: clean.diagnostics.length,
      brokenErrors: broken.diagnostics.length,
    });
    return { ok: true };
  },
}];
