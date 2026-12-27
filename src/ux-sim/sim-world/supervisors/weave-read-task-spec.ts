// WEAVE-READ-TASK-SPEC — proves bun test src/loop-agent/v5/task-spec.test.ts passes when its target graph files are in old form and when they are in Weave form.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const isGraphFile = (text: string): boolean => /^(?:graph_id|apiVersion):/mu.test(text);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-READ-TASK-SPEC',
    title: 'task-spec test passes for both old and Weave graph files',
    async run(ctx) {
      const repoRoot = join(ctx.universeRoot, 'repo');
      mkdirSync(repoRoot, { recursive: true });
      cpSync(join(REPO, 'src'), join(repoRoot, 'src'), {
        recursive: true,
        filter: f => f.endsWith('task-spec.test.ts') || !/\.test\.tsx?$|\/ux-sim\/worlds(\/|$)/u.test(f),
      });
      cpSync(join(REPO, 'graphs'), join(repoRoot, 'graphs'), { recursive: true });
      for (const f of ['package.json', 'tsconfig.json']) cpSync(join(REPO, f), join(repoRoot, f));
      for (const part of ['node_modules', 'apps', 'bin', 'scripts', 'plugins']) symlinkSync(join(REPO, part), join(repoRoot, part), 'dir');

      const wfRel = join('graphs', 'loop-agents', '_templates', 'land-repair-task', 'workflow.yaml');
      const wf = join(repoRoot, wfRel);
      const triggersRel = readdirSync(join(REPO, 'graphs', 'triggers'))
        .filter(f => f.endsWith('.yaml') && f !== 'recipes.yaml' && isGraphFile(readFileSync(join(REPO, 'graphs', 'triggers', f), 'utf8')))
        .map(f => join('graphs', 'triggers', f));
      const targets = [wfRel, ...triggersRel];

      const runTaskSpec = (): { status: number | null; output: string } => {
        const res = spawnSync(process.execPath, ['test', 'src/loop-agent/v5/task-spec.test.ts'], {
          cwd: repoRoot,
          encoding: 'utf8',
          timeout: 60_000,
          maxBuffer: 8 * 1024 * 1024,
        });
        return { status: res.status, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}` };
      };

      try {
        // 1. Old form: ensure target graph files are in old form
        for (const rel of targets) {
          const srcFile = join(REPO, rel);
          writeFileSync(join(repoRoot, rel), oldFormText(readFileSync(srcFile, 'utf8'), srcFile));
        }
        const oldRun = runTaskSpec();
        ctx.recorder.event('task-spec.old', { status: oldRun.status });
        if (oldRun.status !== 0 || !oldRun.output.includes('6 pass') || !oldRun.output.includes('0 fail')) {
          return { ok: false, diff: `old form failed (${oldRun.status}): ${oldRun.output.slice(0, 600)}` };
        }

        // 2. Weave form: convert target graph files to Weave
        for (const rel of targets) {
          const dstFile = join(repoRoot, rel);
          writeFileSync(dstFile, weaveFromOldForm(readFileSync(dstFile, 'utf8')).text);
        }
        if (!readFileSync(wf, 'utf8').includes('apiVersion: elanous.dev/graph/v2')) {
          return { ok: false, diff: 'workflow.yaml was not converted to Weave form' };
        }
        const weaveRun = runTaskSpec();
        ctx.recorder.event('task-spec.weave', { status: weaveRun.status });
        if (weaveRun.status !== 0 || !weaveRun.output.includes('6 pass') || !weaveRun.output.includes('0 fail')) {
          return { ok: false, diff: `weave form failed (${weaveRun.status}): ${weaveRun.output.slice(0, 600)}` };
        }

        return { ok: true };
      } finally {
        rmSync(repoRoot, { recursive: true, force: true });
      }
    },
  },
];
