// Inspect the actual pack list, without running pack lifecycle hooks or writing an archive.
import { spawnSync } from 'node:child_process';

const packed = spawnSync('bun', ['pm', 'pack', '--dry-run', '--ignore-scripts'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
if (packed.error || packed.status !== 0) throw new Error(`Cannot inspect package before publishing: ${packed.error?.message ?? packed.stderr}`);
const output = packed.stdout + '\n' + packed.stderr;
if (!/^Total files: \d+\s*$/m.test(output)) throw new Error('Cannot inspect package before publishing: unrecognized pack output');
const paid = output.match(/^packed\s+\S+\s+(proprietary\/[^\r\n]+)$/m);
if (paid) throw new Error(`Cannot publish paid code: ${paid[1]}`);
