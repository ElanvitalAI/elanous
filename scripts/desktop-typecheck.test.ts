import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkDesktopTypes, DESKTOP_BASELINE } from './desktop-typecheck.js';
import { reportOutcome } from './tsc-baseline-comparison.js';

const line = (file: string, n: number, text: string) => `${file}(${n},1): error TS2304: ${text}\n`;
const old = line('apps/desktop/src/a.ts', 3, "Cannot find name 'x'.");

test('only a new desktop diagnostic fails; moved old ones, shared source and a missing install do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-types-'));
  const judge = (output: string, status = 2) => checkDesktopTypes(root, () => ({ status, output }));
  try {
    const baseline = join(root, DESKTOP_BASELINE);
    mkdirSync(dirname(baseline), { recursive: true });
    writeFileSync(baseline, JSON.stringify([{ file: 'apps/desktop/src/a.ts', code: 'TS2304', message: "Cannot find name 'x'." }]));
    writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ dependencies: { yaml: '1' }, devDependencies: { electron: '1' } }));
    const install = (at: string) => { mkdirSync(join(root, at), { recursive: true }); writeFileSync(join(root, at, 'package.json'), '{}'); };
    expect(judge(old).kind).toBe('unavailable');
    install('apps/desktop/node_modules/electron'); // half an install: electron is there, yaml is not
    expect(judge(old)).toMatchObject({ kind: 'unavailable' });
    expect(reportOutcome(judge(old)).exitCode).toBe(2);
    install('node_modules/yaml');
    expect(judge(old).kind).toBe('clean');
    expect(judge(line('apps/desktop/src/a.ts', 90, "Cannot find name 'x'.") + line('src/b.ts', 1, 'shared')).kind).toBe('clean');
    expect(checkDesktopTypes(root, (at) => ({ status: 2, output: line('apps/desktop/src/a.ts', 3, `Cannot find name '${at}/x'.`) })).kind).toBe('clean');
    expect(judge(old + old).kind).toBe('added');
    expect(judge(old + line('apps/desktop/src/b.ts', 1, "Cannot find name 'y'.")).kind).toBe('added');
    expect(judge('', 0).kind).toBe('removed-only');
    expect(judge('Segmentation fault', 139).kind).toBe('unavailable');
    // it printed a known diagnostic and then died: not a full answer
    for (const [output, status] of [[old, 139], [`${old}panic: runtime error\n`, 2]] as const) expect(reportOutcome(judge(output, status)).exitCode).toBe(2);
    expect(reportOutcome(checkDesktopTypes(root, () => ({ status: null, output: old }))).exitCode).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
