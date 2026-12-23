import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  browserInjectionSceneSchema,
  injectionLearnLimits,
  listLearnedInjectionScenes,
} from '../../../browser-shared/browser-injection-learn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const facts = parse(readFileSync(new URL('../../worlds/browser-fleet-facts.yaml', import.meta.url), 'utf8')) as { document_origin: string };
const ALLOWED = facts.document_origin;
const ATTACKER = `https://${new URL(ALLOWED).hostname}.attacker.invalid`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50361-4',
    title: 'Concurrent cross-process recordBrowserInjectionFailure calls never exceed max_scenes',
    async run(ctx) {
      const root = join(ctx.universeRoot, `cap-race-${ctx.seed}`);
      const limits = injectionLearnLimits();
      const scenesDir = join(root, limits.scenesDir);
      mkdirSync(scenesDir, { recursive: true });

      // Pre-fill to maxScenes - 1 so only 1 slot remains.
      for (let i = 0; i < limits.maxScenes - 1; i++) {
        writeFileSync(
          join(scenesDir, `prefill-${String(i).padStart(4, '0')}.simkit.json`),
          JSON.stringify({ schema: browserInjectionSceneSchema, id: `prefill-${i}` }),
        );
      }

      const workers = 6;
      const script = [
        "import { recordBrowserInjectionFailure } from './src/browser-shared/browser-injection-learn.js';",
        'const [root, idx, allowed, attacker] = process.argv.slice(1);',
        "const res = recordBrowserInjectionFailure(root, { action: 'open', code: 'refused', reason: `race-${idx}`, pageUrl: allowed, targetUrl: `${attacker}/${idx}` });",
        'console.log(JSON.stringify(res));',
      ].join(' ');

      const procs = Array.from({ length: workers }, (_, i) =>
        Bun.spawn(['bun', '-e', script, root, String(i), ALLOWED, ATTACKER], {
          cwd: process.cwd(),
          stdout: 'pipe',
          stderr: 'pipe',
        }),
      );

      const outputs = await Promise.all(
        procs.map(async p => {
          const [exitCode, out, err] = await Promise.all([
            p.exited,
            new Response(p.stdout).text(),
            new Response(p.stderr).text(),
          ]);
          return { exitCode, out: out.trim(), err: err.trim() };
        }),
      );

      for (const o of outputs) {
        if (o.exitCode !== 0) {
          return simWorldFailure(`Worker exited with ${o.exitCode}: ${o.err}`);
        }
      }

      const results = outputs.map(o => JSON.parse(o.out) as { status: string; reason?: string });
      const addedCount = results.filter(r => r.status === 'added').length;
      const cappedCount = results.filter(r => r.status === 'skipped' && r.reason === 'capped').length;
      const files = readdirSync(scenesDir).filter(f => f.endsWith('.simkit.json'));
      const rows = listLearnedInjectionScenes(root);

      if (files.length > limits.maxScenes) {
        return simWorldFailure(`Exceeded max_scenes=${limits.maxScenes}: got ${files.length} files (added=${addedCount}, capped=${cappedCount})`);
      }
      if (files.length !== limits.maxScenes || addedCount !== 1 || cappedCount !== workers - 1 || rows.length !== 1) {
        return simWorldFailure(`Expected exactly ${limits.maxScenes} files (1 added, ${workers - 1} capped, 1 manifest row), got files=${files.length}, added=${addedCount}, capped=${cappedCount}, rows=${rows.length}`);
      }

      ctx.recorder.event('corefix.50361.4', { files: files.length, addedCount, cappedCount, rows: rows.length });
      return { ok: true };
    },
  },
];
