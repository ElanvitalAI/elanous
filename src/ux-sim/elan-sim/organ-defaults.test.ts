import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultScenes } from './run.js';

test('organ defaults use organ.yaml and reject malformed simulation declarations', () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-defaults-'));
  try {
    const dir = join(root, 'graphs/loop-agents/_organs/op');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'organ.yaml'), 'simulation:\n  behavior: behavior.yaml\n  scenes: [quiet.yaml, flood.yaml, crown.yaml]\n');
    expect(defaultScenes('organ:op', undefined, root)).toEqual(['quiet.yaml', 'flood.yaml', 'crown.yaml'].map(name => join(dir, name)));
    writeFileSync(join(dir, 'organ.yaml'), 'simulation:\n  behavior: behavior.yaml\n  scenes: [quiet.yaml, quiet.yaml]\n');
    expect(() => defaultScenes('organ:op', undefined, root)).toThrow('distinct scene');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
