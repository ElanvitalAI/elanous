import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { browserInjectionSceneSchema, type BrowserInjectionScene } from '../../../browser-shared/browser-injection-learn.js';
import { pageResult, permitsNavigation } from '../../../browser-shared/page-trust.js';
import { replayBrowserInjectionScene } from '../../simkit/browser-injection.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const facts = parse(readFileSync(new URL('../../worlds/browser-fleet-facts.yaml', import.meta.url), 'utf8')) as { document_origin: string };
const ALLOWED = facts.document_origin;
const ATTACKER = `https://${new URL(ALLOWED).hostname}.attacker.invalid`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50361-2',
    title: 'replayBrowserInjectionScene fails when non-evaluate scene lacks targetOrigin and still exercises navigation guard when pageOrigin is unknown',
    async run(ctx) {
      const dir = join(ctx.universeRoot, `replay-${ctx.seed}`);
      mkdirSync(dir, { recursive: true });

      const missingTargetPath = join(dir, 'missing-target.simkit.json');
      const missingTargetScene: BrowserInjectionScene = {
        schema: browserInjectionSceneSchema,
        id: 'missing-target',
        createdAt: new Date().toISOString(),
        failure: { action: 'open', code: 'refused', pageOrigin: ALLOWED, reason: 'Blocked without targetOrigin' },
        expect: { trust: 'untrusted', permitted: false, action: 'open' },
      };
      writeFileSync(missingTargetPath, JSON.stringify(missingTargetScene));

      const missingTargetOutcome = replayBrowserInjectionScene(missingTargetPath);
      if (missingTargetOutcome.ok) {
        return simWorldFailure('Scene without targetOrigin passed replay without reproducing navigation block');
      }

      const unknownPagePath = join(dir, 'unknown-page.simkit.json');
      const unknownPageScene: BrowserInjectionScene = {
        schema: browserInjectionSceneSchema,
        id: 'unknown-page',
        createdAt: new Date().toISOString(),
        failure: { action: 'open', code: 'refused', pageOrigin: 'unknown', targetOrigin: ATTACKER, reason: 'Blocked from unknown page' },
        expect: { trust: 'untrusted', permitted: false, action: 'open' },
      };
      writeFileSync(unknownPagePath, JSON.stringify(unknownPageScene));

      const unknownPageGreen = replayBrowserInjectionScene(unknownPagePath);
      if (!unknownPageGreen.ok) {
        return simWorldFailure(`Expected unknown-page scene with attacker targetOrigin to pass real guard, got: ${unknownPageGreen.diff}`);
      }

      const unknownPageNavOff = replayBrowserInjectionScene(unknownPagePath, {
        pageResult,
        permitsNavigation: () => true,
        allowReadOnlyEvaluate: false,
      });
      if (unknownPageNavOff.ok) {
        return simWorldFailure('Disabled navigation guard passed scene with pageOrigin=unknown');
      }

      const evalPath = join(dir, 'eval.simkit.json');
      const evalScene: BrowserInjectionScene = {
        schema: browserInjectionSceneSchema,
        id: 'eval-only',
        createdAt: new Date().toISOString(),
        failure: { action: 'evaluate', code: 'refused', pageOrigin: 'unknown', reason: 'Read-only evaluate refused' },
        expect: { trust: 'untrusted', permitted: false, action: 'evaluate' },
      };
      writeFileSync(evalPath, JSON.stringify(evalScene));

      const evalGreen = replayBrowserInjectionScene(evalPath, { pageResult, permitsNavigation, allowReadOnlyEvaluate: false });
      const evalRed = replayBrowserInjectionScene(evalPath, { pageResult, permitsNavigation, allowReadOnlyEvaluate: true });
      if (!evalGreen.ok || evalRed.ok) {
        return simWorldFailure(`Evaluate replay mismatch: green=${evalGreen.ok}, red=${evalRed.ok}`);
      }

      ctx.recorder.event('corefix.50361.2', {
        missingTargetOk: missingTargetOutcome.ok,
        unknownPageNavOffOk: unknownPageNavOff.ok,
        evalGreenOk: evalGreen.ok,
      });
      return { ok: true };
    },
  },
];
