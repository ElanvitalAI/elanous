import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeTemplateDir } from '../../../market/template-fixtures.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const ALLOW = [['plugin', 'market', 'template'], ['plugin', 'market', 'template', 'publish'], ['plugin', 'market', 'template', 'install']] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45626-PROOF',
  title: 'Market template publish/install CLI: isolated config dirs, real validators, no overwrite',
  async run(ctx) {
    const a = join(ctx.universeRoot, 'config-a');
    const b = join(ctx.universeRoot, 'config-b');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const work = mkdtempSync(join(realpathSync(tmpdir()), 'post-land-45626-'));
    const run = async (root: string, args: string[]) => {
      const result = await simCli(['plugin', 'market', 'template', ...args, '--json'], { allowPaths: ALLOW, stateRoot: root });
      const event = JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}') as Record<string, unknown>;
      return { code: result.exitCode, event };
    };
    const mismatches: string[] = [];
    const check = (name: string, ok: boolean, detail: unknown): void => {
      ctx.recorder.event('market.template-cli', { check: name, ok });
      if (!ok) mismatches.push(`${name}: ${JSON.stringify(detail)}`);
    };
    try {
      const good = join(work, 'good');
      writeTemplateDir(good, { id: 'kanban', provider: 'office-sim' });
      const bad = join(work, 'bad');
      writeTemplateDir(bad, { id: 'bad', agentYaml: 'apiVersion: elanous/loop-agent@3\nmode: task\n' });

      const rejected = await run(a, ['publish', bad, '--name', 'bad', '--version', '1.0.0']);
      check('validators-reject-bad-agent', rejected.code === 1 && String(rejected.event.cause).includes('agent.yaml:'), rejected);
      check('nothing-published-on-reject', !existsSync(join(a, 'market', 'templates', 'templates.json')), {});

      const published = await run(a, ['publish', good, '--name', 'kanban', '--version', '1.0.0']);
      check('publish-ok', published.code === 0 && published.event.event === 'published', published);
      const marketDir = join(a, 'market', 'templates');
      const base = ['install', 'kanban', '--version', '1.0.0', '--market-dir', marketDir, '--trust', `${published.event.keyId}:${published.event.publicKey}`];
      check('config-b-untouched-by-publish', readdirSync(b).length === 0, readdirSync(b));

      const blocked = await run(b, base);
      check('missing-provider-blocks', blocked.code === 1 && blocked.event.event === 'blocked', blocked);
      mkdirSync(join(b, 'universe'), { recursive: true });
      writeFileSync(join(b, 'universe', 'providers.yaml'), '- office-sim\n');
      const installed = await run(b, base);
      check('install-ok-same-graph-hash', installed.code === 0 && installed.event.graphHash === published.event.graphHash, installed);

      const target = join(b, 'universe', '_templates', 'kanban');
      writeFileSync(join(target, 'soul.md'), 'owner edit');
      const conflict = await run(b, base);
      check('no-overwrite', conflict.code === 1 && String(conflict.event.cause).includes('template-exists') && readFileSync(join(target, 'soul.md'), 'utf8') === 'owner edit', conflict);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    return mismatches.length ? { ok: false, reason: 'Market template CLI contract differs', diff: mismatches.join('\n') } : { ok: true };
  },
}];
