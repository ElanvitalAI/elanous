import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickProductStoryboards } from '../../../loops/scheduled-product-storyboard.js';
import { scheduledProductLimit } from '../../../loops/scheduled-product-limit.js';
import { knownPackIds } from '../../../plugins/core/known-packs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Only request diagnostics for the four affected files, not a whole-project type check.
// Resolve imports with the repository's actual options and declarations.
const typeCheck = `
import ts from 'typescript';
const read = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (read.error) throw Error(ts.flattenDiagnosticMessageText(read.error.messageText, ' '));
const config = ts.parseJsonConfigFileContent(read.config, ts.sys, '.');
if (config.errors.length || !config.options.strict) throw Error('Invalid or non-strict project config');
const files = ['src/loops/scheduled-product-limit.ts', 'src/loops/scheduled-product-storyboard.test.ts', 'src/loops/scheduled-product-storyboard.ts', 'src/plugins/core/known-packs.ts'];
const program = ts.createProgram([...files, ...config.fileNames.filter(f => f.endsWith('.d.ts'))], {...config.options, noEmit: true, incremental: false});
for (const name of files) {
  const file = program.getSourceFile(name);
  if (!file) throw Error('Missing target: ' + name);
  const errors = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].filter(d => d.code === 7006 || d.code === 2339);
  for (const d of errors) console.error(name + ': TS' + d.code + ': ' + ts.flattenDiagnosticMessageText(d.messageText, ' '));
  if (errors.length) process.exitCode = 1;
}
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-8E786E62F794-PROOF',
  title: 'Scheduled product type recovery and offline paths',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const check = Bun.spawn([process.execPath, '-e', typeCheck], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(check.stdout).text(), new Response(check.stderr).text(), check.exited]);
    if (code !== 0) return simWorldFailure('Targeted TypeScript diagnostics failed', `${out}${err}`);
    ctx.recorder.event('types.checked', { files: 4, errors: 0 });

    const root = ctx.universeRoot;
    const packs = join(root, 'packs');
    mkdirSync(join(packs, 'fixture-pack'), { recursive: true });
    mkdirSync(join(packs, 'not-a-pack'), { recursive: true });
    writeFileSync(join(packs, 'fixture-pack', 'plugin.json'), '{}');
    const ids = knownPackIds(packs);
    if (!ids.includes('fixture-pack') || ids.includes('not-a-pack')) return simWorldFailure('Installed pack detection failed');
    if (scheduledProductLimit(join(root, 'missing-state'), 2, '111') !== undefined) return simWorldFailure('Missing approval enabled spending');

    const folder = join(root, 'photos');
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/atelier-storyboard'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/atelier-storyboard.yaml'), `product_photo_folder: ${folder}\nscheduled_budget_usd: 2\nscheduled_daily_budget_usd: 2\n`);
    cpSync(join(repo, 'graphs/atelier-storyboard/scheduled-photo.yaml'), join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml'));
    writeFileSync(join(root, 'graphs/atelier-storyboard/recipes.yaml'), '{}\n');
    writeFileSync(join(folder, 'photo.png'), 'synthetic photo');
    let calls = 0;
    let drafts = 0;
    const messages: string[] = [];
    const devices = {
      ownerId: '111',
      runner: async () => { calls++; return { reason: 'failed' }; },
      render: async () => ({ outcome: 'ok' as const, master: 'fake.mp4', subtitles: 'fake.srt' }),
      message: async (text: string) => { messages.push(text); },
      draft: async () => { drafts++; },
    };
    await tickProductStoryboards(root, join(root, 'state'), devices);
    await tickProductStoryboards(root, join(root, 'state'), devices);
    if (drafts !== 1 || calls !== 0 || messages.length !== 2 || !messages[0]?.includes('No paid shots')) {
      return simWorldFailure('Unapproved storyboard path failed', JSON.stringify({ drafts, calls, messages }));
    }
    ctx.recorder.event('offline.paths', { drafts, calls, messages: messages.length });
    return { ok: true };
  },
}];
