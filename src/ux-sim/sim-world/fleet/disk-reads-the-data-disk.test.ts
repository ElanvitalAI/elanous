import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parsePlaybook } from '../../../kit/homeostasis/playbook.js';
import { simWorldScenarios } from './disk-reads-the-data-disk.js';
import type { SimWorldScenarioContext } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

test('guardian disk-pressure playbook defines only the scoped --worktrees relief door', () => {
  const raw = readFileSync(join(REPO, 'graphs', 'loop-agents', 'guardian', 'homeostasis', 'disk-pressure.yaml'), 'utf8');
  const parsed = parsePlaybook(raw);
  expect(parsed.errors).toEqual([]);
  const doors = parsed.pb!.nodes.filter(n => n.op === 'doors.run').flatMap(n => n.doors);
  expect(doors).toEqual([['hand', 'workspace', 'gc', '--worktrees']]);
});

test('DISK-READS-THE-DATA-DISK sim-world scenario passes against the live disk-pressure playbook', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-disk-reads-'));
  const events: Array<{ kind: string; value: unknown }> = [];
  try {
    const ctx = {
      universeRoot: root,
      recorder: {
        step() {},
        event(kind: string, value: unknown) { events.push({ kind, value }); },
      },
    } as unknown as SimWorldScenarioContext;
    const scenario = simWorldScenarios.find(s => s.id === 'DISK-READS-THE-DATA-DISK');
    expect(scenario).toBeDefined();
    expect(await scenario!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { kind: 'disk-home-policy', value: { result: 'act, server ok, unknown held, old hold released, HQ shadow' } },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
