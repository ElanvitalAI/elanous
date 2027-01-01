// Exercise the shipped command on an invented project, not a pack helper.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import JSZip from 'jszip';
import { checkManifest } from '../../../design/docs/pack/pack-format.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PACK-WRITE', title: 'A project can be exported to a single file',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.pack-write', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = join(ctx.universeRoot, 'invented');
    for (const dir of ['docs', 'docs/assets', 'node_modules', '.git']) mkdirSync(join(root, dir), { recursive: true });
    for (const [path, text] of Object.entries({ 'docs/one.md': 'Hello world\n![picture](assets/one.png)\n', 'docs/architecture.canvas': '{"nodes":[],"edges":[]}', 'docs/architecture.json': '{"nodes":[],"edges":[]}', 'docs/demo.board.excalidraw': '{"elements":[]}', 'docs/two.mmd': 'graph TD\n', 'docs/api-key.md': 'secret', '.env': 'secret', 'node_modules/hidden.md': 'secret', '.git/hidden.md': 'secret', 'docs/other.txt': 'unsupported' })) writeFileSync(join(root, path), text);
    writeFileSync(join(root, 'docs/assets/one.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    const output = join(ctx.universeRoot, 'one.elanous'), output2 = join(ctx.universeRoot, 'two.elanous');
    const run = (out: string) => simCli(['design', 'docs', 'pack', '--project', root, '--out', out], { mode: 'spawn', stateRoot: join(ctx.universeRoot, 'state'), allowPaths: [['design', 'docs', 'pack']] });
    const first = await run(output);
    check('export command exits successfully', first.exitCode, 0);
    if (first.exitCode !== 0) return simWorldFailure(`export command: expected exit 0, got ${first.exitCode}: ${first.stderr}`, 'export command failed');
    const raw = readFileSync(output), zip = await JSZip.loadAsync(raw);
    check('first zip entry is mimetype', Object.keys(zip.files)[0], 'mimetype');
    check('mimetype content', await zip.file('mimetype')?.async('string'), 'application/vnd.elanous.project+zip');
    const manifest = JSON.parse(await zip.file('elanous-project.json')!.async('string'));
    check('manifest passes checker', checkManifest(manifest).ok, true);
    check('only supported documents are listed', manifest.files.map((f: { path: string }) => f.path), ['docs/architecture.canvas', 'docs/demo.board.excalidraw', 'docs/one.md', 'docs/two.mmd', 'docs/assets/one.png', 'docs/architecture.json']);
    check('only permitted entries exist', Object.keys(zip.files).sort(), ['docs/architecture.canvas', 'docs/architecture.json', 'docs/assets/one.png', 'docs/demo.board.excalidraw', 'docs/one.md', 'docs/two.mmd', 'elanous-project.json', 'mimetype']);
    check('map path is identified', manifest.map, 'docs/architecture.canvas');
    check('board path is identified', manifest.boards, ['docs/demo.board.excalidraw']);
    check('structure path is identified', manifest.structure, 'docs/architecture.json');
    check('picture bytes are carried', (await zip.file('docs/assets/one.png')?.async('nodebuffer'))?.toString('hex'), '89504e470d0a1a0a');
    check('architecture bytes are carried', await zip.file('docs/architecture.json')?.async('string'), '{"nodes":[],"edges":[]}');
    for (const file of manifest.files) {
      const data = await zip.file(file.path)!.async('nodebuffer');
      check(`hash matches ${file.path}`, createHash('sha256').update(data).digest('hex'), file.sha256);
    }
    const second = await run(output2);
    check('second export succeeds', second.exitCode, 0);
    if (second.exitCode === 0) check('unchanged project yields identical bytes', raw.equals(readFileSync(output2)), true);
    const repeat = await run(output);
    check('existing output is refused', repeat.exitCode === 0, false);
    check('existing output is untouched', raw.equals(readFileSync(output)), true);
    check('source remains unchanged', readFileSync(join(root, 'docs/one.md'), 'utf8'), 'Hello world\n![picture](assets/one.png)\n');
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
