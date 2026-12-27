import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('an unknown assignment scene is not reported as a successful empty run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-pr-assign-unknown-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'CELL-PR-LINK-AT-ASSIGN-NOT-REGISTERED', expectBaseFile: null, stateRoot: root, configDir: join(root, 'caller-config'), runId: 'assignment-unknown', isolate: 'inline' });
    expect(summary.scenarios).toHaveLength(0);
    expect(summary.ok).toBe(false);
    expect(summary.events.some(event => event.kind === 'only-matched-nothing')).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

// `both` means both engines for the exact `only` scenario, not both scenarios in the module.
test('registered assignment scene walks each PR outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-pr-assign-scene-'));
  try {
    const configDir = join(root, 'caller-config');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'CELL-PR-LINK-READ-BY-ASSIGN', expectBaseFile: null, stateRoot: root, configDir, runId: 'assignment', isolate: 'inline' });
    expect(summary.scenarios).toHaveLength(2);
    expect(summary.scenarios.map(row => [row.scenario, row.engine]).sort()).toEqual([
      ['CELL-PR-LINK-READ-BY-ASSIGN', 'graph'],
      ['CELL-PR-LINK-READ-BY-ASSIGN', 'legacy'],
    ]);
    for (const scenario of summary.scenarios) {
      expect(scenario.verdict).toBe('pass');
      const events = readFileSync(join(scenario.dir, 'events.jsonl'), 'utf8');
      for (const event of ['unreadable-pr-list', 'assignment-open-pr', 'assignment-landed-pr', 'assignment-unreadable-prs', 'assignment-no-pr']) expect(events).toContain(event);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('the other registered assignment scene records its own event for both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-pr-assign-other-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'CELL-PR-LINK-AT-ASSIGN', expectBaseFile: null, stateRoot: root, configDir: join(root, 'caller-config'), runId: 'assignment-other', isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.scenario, row.engine]).sort()).toEqual([
      ['CELL-PR-LINK-AT-ASSIGN', 'graph'],
      ['CELL-PR-LINK-AT-ASSIGN', 'legacy'],
    ]);
    for (const scenario of summary.scenarios) {
      expect(scenario.verdict).toBe('pass');
      const events = readFileSync(join(scenario.dir, 'events.jsonl'), 'utf8');
      expect(events).toContain('assign-pr-link');
      expect(events).not.toContain('assignment-open-pr');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
