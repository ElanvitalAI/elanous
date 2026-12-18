import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('ELAN simulator responsibilities have independent test modules', () => {
  const dir = resolve(import.meta.dir, '../ux-sim/elan-sim');
  const files = ['elan-sim.sim.test.ts', 'elan-sim.negative.test.ts', 'elan-sim.detectors.test.ts', 'elan-sim.cli.test.ts'];
  const markers = ['registered scenes', 'negative and honest cases', 'federation detectors', 'CLI `eln sim elan`'];
  for (let i = 0; i < files.length; i++) {
    const source = readFileSync(resolve(dir, files[i]!), 'utf8');
    expect(source).toContain(markers[i]!);
    for (let j = 0; j < files.length; j++) {
      if (i !== j) {
        expect(source).not.toContain(markers[j]!);
        expect(source).not.toContain(files[j]!.replace('.ts', ''));
      }
    }
  }
});
