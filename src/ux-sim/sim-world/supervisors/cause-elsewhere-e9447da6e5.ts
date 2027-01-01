import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-E9447DA6E5',
  title: 'Saved ticketing design includes its cloud exit summary',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const sampleDir = join(repo, 'docs/samples/architecture-deliverables/sysarch-pro-ticketing');
    const sampleHtml = readFileSync(join(sampleDir, 'architecture.html'), 'utf8');
    const receipt = JSON.parse(readFileSync(join(sampleDir, 'verification.json'), 'utf8')) as {
      status: string;
      sha256: Record<string, string>;
    };
    assert.ok(sampleHtml.includes('Cloud exit summary (How to come back)'), 'saved sample HTML lacks cloud exit summary');
    assert.ok(sampleHtml.includes('pg_dump'), 'saved sample HTML lacks database export instructions');
    assert.ok(sampleHtml.includes('Concert ticketing on Google Cloud'), 'saved sample HTML lost its title');
    assert.ok(sampleHtml.includes('결정 기록'), 'saved sample HTML lost its decisions');
    assert.equal(receipt.status, 'verified', 'sample verification receipt is not verified');
    for (const file of ['architecture.html', 'architecture.excalidraw', 'architecture.drawio', 'architecture.svg', 'architecture.png', 'architecture.pdf']) {
      assert.equal(createHash('sha256').update(readFileSync(join(sampleDir, file))).digest('hex'), receipt.sha256[file], `sample verification receipt sha256 mismatch for ${file}`);
    }

    const context = join(ctx.universeRoot, 'context.json');
    writeFileSync(context, JSON.stringify({ input: {
      structuredDesignPath: join(repo, 'plugins/architecture-deliverables/examples/structured-ticketing-pro.json'),
      outDir: join(ctx.universeRoot, 'output'), resourceRoot: repo,
    } }));
    const result = spawnSync(process.execPath, [join(repo, 'src/graph-runner/architecture-output/run-step.ts'), 'design'], {
      encoding: 'utf8', env: { ...process.env, ELANOUS_GRAPH_CONTEXT: context },
    });
    assert.equal(result.status, 0, result.stderr);
    const stage = JSON.parse(result.stdout);
    assert.equal(stage.outcome, 'ok', JSON.stringify(stage));
    const html = readFileSync(stage.htmlPath, 'utf8');
    assert.ok(html.includes('Cloud exit summary (How to come back)'), 'staged HTML lacks cloud exit summary');
    assert.equal(html, sampleHtml, 'staged HTML differs from saved sample HTML');
    ctx.recorder.event('saved-ticketing-design', { htmlPath: stage.htmlPath });
    return { ok: true };
  },
}];
