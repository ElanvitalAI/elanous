// GOAL-MAIN-TYPES-E463103715E6-PROOF — MyAppChatCard typechecks with ShownInstantAiUsage union without weaker types or compiler changes
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILE = 'apps/pwa/src/components/chat/blocks/MyAppChatCard.tsx';
const TYPE_FILE = 'src/instant-apps/ai-usage.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-E463103715E6-PROOF',
    title: 'MyAppChatCard typechecks with ShownInstantAiUsage union without weaker types or compiler changes',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dirname, '../../../..');

      // 1. Compiler settings in apps/pwa/tsconfig.json and root tsconfig.json remain strict and unchanged.
      const pwaTsconfig = JSON.parse(readFileSync(join(repoRoot, 'apps/pwa/tsconfig.json'), 'utf8')) as {
        compilerOptions?: { strict?: boolean; noEmit?: boolean };
      };
      if (pwaTsconfig.compilerOptions?.strict !== true || pwaTsconfig.compilerOptions?.noEmit !== true) {
        return simWorldFailure(
          'compiler settings changed',
          `expected apps/pwa/tsconfig.json strict=true and noEmit=true, observed ${JSON.stringify(pwaTsconfig.compilerOptions)}`,
        );
      }

      // 2. No escape hatches (`any`, `as unknown as`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`) in target or type file.
      for (const rel of [TARGET_FILE, TYPE_FILE]) {
        const text = readFileSync(join(repoRoot, rel), 'utf8');
        for (const forbidden of ['@ts-ignore', '@ts-expect-error', '@ts-nocheck', 'as unknown as']) {
          if (text.includes(forbidden)) {
            return simWorldFailure('forbidden type escape hatch', `${rel} contains ${forbidden}`);
          }
        }
        if (/:\s*any\b|\bas\s+any\b|<any>/.test(text)) {
          return simWorldFailure('forbidden any type', `${rel} contains explicit any`);
        }
      }

      // 3. ShownInstantAiUsage unreadable variant is not weakened to carry an optional calls field.
      const usageSource = readFileSync(join(repoRoot, TYPE_FILE), 'utf8');
      if (!usageSource.includes('readonly unreadable: true;') || !usageSource.includes('readonly line: typeof USAGE_LEDGER_UNREADABLE_LINE;')) {
        return simWorldFailure('product type weakened', `${TYPE_FILE} lost strict unreadable variant fields`);
      }

      // 4. Typecheck apps/pwa/tsconfig.json (including MyAppChatCard.tsx) without modifying compiler settings.
      const tsgoBin = join(repoRoot, 'node_modules/.bin/tsgo');
      const res = spawnSync(tsgoBin, ['--noEmit', '--incremental', 'false', '-p', join(repoRoot, 'apps/pwa/tsconfig.json')], {
        cwd: join(repoRoot, 'apps/pwa'),
        encoding: 'utf8',
      });
      const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
      const targetErrors = output
        .split('\n')
        .filter((line) => line.includes('MyAppChatCard.tsx') && line.includes('error TS'));

      ctx.recorder.event('main-types.e463103715e6.check', {
        exitCode: res.status,
        errorCount: targetErrors.length,
        target: TARGET_FILE,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: res.status === 0 && targetErrors.length === 0 ? 1 : 0,
        hints: 0,
        calls: 1,
      });

      if (res.status !== 0 || targetErrors.length > 0) {
        return simWorldFailure(
          `type errors in ${TARGET_FILE} (${targetErrors.length})`,
          targetErrors.join('\n') || output.slice(0, 1000),
        );
      }

      return { ok: true };
    },
  },
];
