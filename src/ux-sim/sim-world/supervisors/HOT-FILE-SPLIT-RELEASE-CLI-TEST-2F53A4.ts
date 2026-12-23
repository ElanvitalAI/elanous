import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { yankRelease } from '../../../cli/release-cli.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-RELEASE-CLI-TEST-2F53A4';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Independent release CLI suites and last stable release protection',
  async run({ recorder }) {
    const pack = join(import.meta.dir, '../../worlds/packs/supervisors', `${id}.yaml`);
    const { suites, cliDir, version } = parse(readFileSync(pack, 'utf8')) as {
      suites: Record<string, string>;
      cliDir: string;
      version: string;
    };
    const dir = join(import.meta.dir, cliDir);
    const scan = new Bun.Transpiler({ loader: 'ts' });
    for (const [file, suite] of Object.entries(suites)) {
      const module = Bun.file(join(dir, file));
      const source = await module.exists() ? await module.text() : '';
      const imports = scan.scanImports(source).map(entry => entry.path);
      recorder.event('release.suite', { file, lines: source.split('\n').length - 1, imports });
      if (!source.includes(`describe('${suite}`) || !imports.includes('bun:test') ||
          imports.some(path => path.endsWith('.test.js') || path.endsWith('.test.ts'))) {
        return { ok: false, diff: `Missing or coupled suite: ${file}` };
      }
    }

    const stable = { tagName: `v${version}`, isPrerelease: false, isDraft: false, isLatest: true };
    const calls: string[] = [];
    try {
      await yankRelease({ version, yes: true }, (command, args) => {
        calls.push([command, ...args.slice(0, 2)].join(' '));
        if (calls.join() !== 'gh release list') throw new Error('Unexpected release command');
        return { status: 0, stdout: JSON.stringify([stable]), stderr: '' };
      });
    } catch (error) {
      recorder.event('release.yank', { calls, error: String(error) });
      if (String(error).includes('정식 판이 없다') && calls.join() === 'gh release list') return { ok: true };
    }
    return { ok: false, diff: 'Expected refusal before any release edit' };
  },
}];
