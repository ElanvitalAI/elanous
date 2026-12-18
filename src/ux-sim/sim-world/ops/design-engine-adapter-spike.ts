import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const plugin = resolve(import.meta.dir, '../../../../plugins/elanous-design');
// Recorded first-page export from @open-pencil/cli 0.18.0, 32 × 16 red rectangle.
const sample = '{"version":"2.7","children":[{"type":"rectangle","id":"tile","name":"Tile","x":0,"y":0,"width":32,"height":16,"fill":"#ff0000"}]}';
const recorded = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAYAAAB3AH1ZAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAAmSURBVEiJ7c5BAQAADIJAtv6dNYYfKMBdIAz75VyAAAECBAgQAFCU5QIez3V9EAAAAABJRU5ErkJggg==';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ENGINE-ADAPTER-SPIKE',
  title: 'Design plugin exports one PNG from a sample canvas',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, '.elanous/design');
    const bin = join(root, 'canvas-bin');
    mkdirSync(dir, { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(dir, 'tile.pen'), sample);
    const run = () => Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../../../../apps/desktop/src/design/export-png.ts'), 'tile.pen'], {
      cwd: root, env: { PATH: bin },
    });
    const missing = run();
    if (missing.exitCode !== 0 || missing.stdout.toString() !== 'OpenPencil is unavailable.\n' ||
        missing.stderr.length || readdirSync(dir).join() !== 'tile.pen') {
      return { ok: false, diff: 'Expected one unavailable message, exit 0 and no output file' };
    }

    // Replay only the engine boundary. Require the actual input file and CLI argument order.
    writeFileSync(join(bin, 'openpencil'), `#!/bin/sh
[ "$#" = 4 ] && [ "$1" = export ] && [ "$3" = -o ] || exit 2
[ "$(/bin/cat "$2")" = '${sample}' ] || exit 3
/bin/cat .elanous/design/recording > "$4"
`, { mode: 0o755 });
    writeFileSync(join(dir, 'recording'), Buffer.from(recorded, 'base64'));
    const result = run();
    const files = readdirSync(dir).filter(file => file.endsWith('.png'));
    ctx.recorder.event('design.export', { status: result.exitCode, files });
    if (result.exitCode !== 0 || files.join() !== 'tile.png' ||
        readFileSync(join(dir, 'tile.png')).toString('base64') !== recorded) {
      return { ok: false, diff: 'Expected one intact tile.png. ' + result.stderr.toString() };
    }
    const notices = readFileSync(join(plugin, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const license = readFileSync(join(plugin, 'notices/openpencil.txt'));
    if (!notices.includes('[MIT](notices/openpencil.txt)') ||
        createHash('sha256').update(license).digest('hex') !== '38ac54d3b48ccb6b3c0044b37bec1d75c21c3dc38b34a5a8c52a3cea34ba514b') {
      return { ok: false, diff: 'Expected the linked, complete OpenPencil 0.18.0 MIT notice' };
    }
    return { ok: true };
  },
}];
