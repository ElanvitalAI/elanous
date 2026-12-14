import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { installSimulationBundle, judgeInstalledSimulationBundle } from '../../../definitions/bundle-simulation.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const shard = new URL('../../worlds/packs/supervisors/BUNDLE-SIM-TS4058-EXPORT.yaml', import.meta.url);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'BUNDLE-SIM-TS4058-EXPORT',
  title: 'Emit bundle judge declarations and exercise the installed judge',
  async run(ctx) {
    const { fixture } = parse(readFileSync(shard, 'utf8')) as {
      fixture: { declarationTest: string; manifest: string; policy: string };
    };
    const compiler = Bun.spawn([process.execPath, 'test', fixture.declarationTest], {
      cwd: repo,
      stdout: 'inherit',
      stderr: 'pipe',
    });
    const [code, diagnostics] = await Promise.all([compiler.exited, new Response(compiler.stderr).text()]);
    if (code !== 0) return { ok: false, reason: 'declaration-emit-failed', diff: diagnostics };

    const manifest = parse(fixture.manifest) as { provides: { policies: [string] } };
    const policy = parse(fixture.policy) as { roles: { classify: { provider: string; model: string } } };
    writeFileSync(join(ctx.universeRoot, 'elanous.package.yaml'), fixture.manifest);
    writeFileSync(join(ctx.universeRoot, manifest.provides.policies[0]), fixture.policy);
    const { root } = installSimulationBundle(ctx.universeRoot);
    try {
      const classify = policy.roles.classify;
      const prompt = `classify scene seed ${ctx.seed}`;
      const schema = (value: unknown) => typeof value === 'number' ? value : null;
      const reply = { text: JSON.stringify(ctx.seed) };
      const accepted = await judgeInstalledSimulationBundle(root, async (request) => {
        if (request.model !== classify.model || request.provider !== classify.provider || request.prompt !== prompt) {
          throw new Error(`unexpected judge request: ${JSON.stringify(request)}`);
        }
        return reply;
      }, { prompt, schema });
      if (accepted.root !== root || !accepted.result.ok || accepted.result.value !== ctx.seed || accepted.result.reply !== reply) {
        return { ok: false, reason: 'judge-success-changed', diff: JSON.stringify(accepted) };
      }

      const rejected = await judgeInstalledSimulationBundle(root, async () => ({ text: prompt }), { schema });
      if (rejected.result.ok || rejected.result.reason !== 'schema' || rejected.result.rawText !== prompt) {
        return { ok: false, reason: 'schema-rejection-changed', diff: JSON.stringify(rejected) };
      }

      ctx.recorder.event('bundle-judge-verified', { declarations: 'emitted', seed: ctx.seed, rejection: rejected.result.reason });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
