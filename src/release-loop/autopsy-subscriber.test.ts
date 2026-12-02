import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGraphEventBus } from '../graph-runner/graph-events.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  AUTOPSY_SUPERVISOR_GRAPH_PATH,
  handleAutopsyReleaseEvent,
  loadAutopsySubscriberPolicy,
  parseAutopsySubscriberPolicy,
  readAutopsyLedger,
  subscribeAutopsyToGraphBus,
} from './release-failure-attribution.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeStubGit(): (repo: string, args: readonly string[]) => string {
  const filesByCommit: Record<string, Record<string, string>> = {
    cutsha: {
      'src/app/feature.test.ts': "import { calc } from './feature.js';\nexport const t = calc;\n",
      'src/app/feature.ts': 'export const calc = () => 1;\n',
    },
  };
  return (_repo, args) => {
    const cmd = args.join(' ');
    if (cmd === 'rev-parse --verify v0.4.1^{commit}') return 'prevsha';
    if (cmd === 'rev-list --first-parent cutsha') return 'cutsha\nprevsha';
    if (cmd === 'rev-list --first-parent --reverse prevsha..cutsha') return 'cutsha';
    if (cmd === 'show -s --format=%s cutsha') return 'fix(app): tweak feature (#41900)';
    if (cmd === 'rev-parse cutsha^') return 'prevsha';
    if (cmd === 'diff --name-only prevsha cutsha') return 'src/app/feature.ts';
    if (cmd === 'ls-tree -r --name-only cutsha') return Object.keys(filesByCommit.cutsha!).join('\n');
    if (args[0] === 'show' && args[1]?.startsWith('cutsha:')) {
      const rel = args[1].slice('cutsha:'.length);
      const hit = filesByCommit.cutsha![rel];
      if (hit !== undefined) return hit;
      throw new Error(`missing ${rel}`);
    }
    throw new Error(`unexpected git args: ${cmd}`);
  };
}

describe('AUTOPSY-SUBSCRIBER (0.4.12 P0)', () => {
  test('graphs/supervisors/autopsy.yaml parses cleanly and declares release.failed + release.expired triggers', () => {
    const raw = readFileSync(AUTOPSY_SUPERVISOR_GRAPH_PATH, 'utf8');
    const parsed = parseGraphTemplateYaml(raw, AUTOPSY_SUPERVISOR_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('autopsy-subscriber');
    expect(parsed.template?.loop?.trigger?.events).toEqual(['release.failed', 'release.expired']);

    const policy = loadAutopsySubscriberPolicy();
    expect(policy.recordOnly).toBe(true);
    expect(policy.subscribedEvents).toEqual(['release.failed', 'release.expired']);
    expect(() => parseAutopsySubscriberPolicy({ version: 1, record_only: false })).toThrow();
  });

  test('attributes release.expired failures and records idempotently in record-only ledger', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'autopsy-sub-unit-'));
    temps.push(stateRoot);
    const runGit = makeStubGit();

    const ignored = handleAutopsyReleaseEvent(
      {
        eventId: 'ev-other',
        eventType: 'unrelated.event',
        repo: stateRoot,
        previousTag: 'v0.4.1',
        cutCommit: 'cutsha',
        failureIds: ['src/app/feature.test.ts > fails'],
      },
      { stateRoot, runGit },
    );
    expect(ignored.handled).toBe(false);

    const first = handleAutopsyReleaseEvent(
      {
        eventId: 'ev-exp-1',
        eventType: 'release.expired',
        repo: stateRoot,
        previousTag: 'v0.4.1',
        cutCommit: 'cutsha',
        failureIds: ['src/app/feature.test.ts > fails'],
      },
      { stateRoot, runGit },
    );
    expect(first.handled).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(first.recordOnly).toBe(true);
    expect(first.record?.attributions[0]?.causePrs).toEqual([41900]);
    expect(first.record?.attributions[0]?.confidence).toBe('high');

    // Duplicate eventId is folded cleanly (0 duplicate rows)
    const dup = handleAutopsyReleaseEvent(
      {
        eventId: 'ev-exp-1',
        eventType: 'release.expired',
        repo: stateRoot,
        previousTag: 'v0.4.1',
        cutCommit: 'cutsha',
        failureIds: ['src/app/feature.test.ts > fails'],
      },
      { stateRoot, runGit },
    );
    expect(dup.duplicate).toBe(true);
    expect(readAutopsyLedger(stateRoot)).toHaveLength(1);
  });

  test('subscribeAutopsyToGraphBus receives live release.failed events and records attribution', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'autopsy-sub-bus-'));
    temps.push(stateRoot);
    const bus = createGraphEventBus();
    bus.registerType('release.failed');
    const off = subscribeAutopsyToGraphBus(bus, { stateRoot, runGit: makeStubGit() });

    try {
      await bus.publish({
        eventId: 'ev-bus-1',
        graphId: 'release-loop',
        runId: 'rel-1',
        sequence: 1,
        type: 'release.failed',
        emittedAt: new Date().toISOString(),
        source: { kind: 'runner' },
        data: {
          repo: stateRoot,
          previousTag: 'v0.4.1',
          cutCommit: 'cutsha',
          failureIds: ['src/app/feature.test.ts > breaks'],
        },
      });
      const rows = readAutopsyLedger(stateRoot);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.eventType).toBe('release.failed');
      expect(rows[0]!.recordOnly).toBe(true);
      expect(rows[0]!.attributions[0]?.causePrs).toEqual([41900]);
    } finally {
      off();
    }
  });
});
