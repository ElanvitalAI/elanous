import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { oldFormText } from '../src/graph-v2/graph-document.js';
import { weaveFromOldForm } from '../src/graph-v2/from-old-form.js';

// Run the unchanged whole suite against each representation without writing to the checkout.
test('the complete video-pipeline suite passes with old-form and Weave graphs', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const scratch = mkdtempSync(join(tmpdir(), 'video-pipeline-form-proof-'));
  const graph = 'graphs/video/video-production-pipeline.declaration.yaml';
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const source = join(root, entry.name);
      const destination = join(scratch, entry.name);
      if (['scripts', 'graphs', 'src'].includes(entry.name)) cpSync(source, destination, { recursive: true });
      else symlinkSync(source, destination, entry.isDirectory() ? 'dir' : 'file');
    }
    const init = spawnSync('git', ['init', '-q', scratch], { encoding: 'utf8', timeout: 30_000 }); // 출처: .rules/30-harness/testing-gates.md R-TST36; video-pipeline.test.ts treeFingerprint local git timeout
    expect(init.status, init.stderr).toBe(0);
    const originalPath = join(root, graph);
    const original = readFileSync(originalPath, 'utf8');
    const forms = [
      ['old', oldFormText(original, originalPath)],
      ['weave', weaveFromOldForm(original, { trusted: true }).text],
    ] as const;
    const counts: number[] = [];
    for (const [name, source] of forms) {
      expect(source.includes('apiVersion: elanous.dev/graph/v2')).toBe(name === 'weave');
      writeFileSync(join(scratch, graph), source);
      const result = spawnSync('bun', ['test', 'scripts/video-pipeline.test.ts'], {
        cwd: scratch, encoding: 'utf8', timeout: 180_000, // 출처: #37153 live gate bound; video-pipeline.test.ts complete recipe probes
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      console.log(`${name} form suite:\n${output}`);
      expect(result.status, output).toBe(0);
      expect(output).toMatch(/\b0 fail\b/);
      const match = output.match(/\b(\d+) pass\b/);
      expect(match, output).not.toBeNull();
      const count = Number(match![1]);
      expect(count).toBeGreaterThanOrEqual(146);
      counts.push(count);
    }
    expect(counts[0]).toBe(counts[1]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 420_000);
