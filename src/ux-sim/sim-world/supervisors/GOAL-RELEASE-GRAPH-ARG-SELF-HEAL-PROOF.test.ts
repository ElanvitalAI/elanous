import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultStart, type StepDef } from '../../../release-loop/release-graph-exec.js';
import { liveGhGovernorPolicy, laneOf } from '../../../kit/gh-governor/index.js';
import { releaseChildActor } from '../../../release-loop/release-graph-budget-heal.js';
import { simWorldScenarios } from './GOAL-RELEASE-GRAPH-ARG-SELF-HEAL-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('budget hard-stop heals through real tick; unknown/security and exhausted attempts remain stopped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-heal-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('node stdout/stderr and shell parse failures survive; children use the reserved lane', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-log-'));
  try {
    expect(laneOf(liveGhGovernorPolicy()!, releaseChildActor())?.name).toBe('release-graph');
    for (const [id, cmd, expected] of [
      ['output', 'echo output; echo budget-error >&2; echo "$ELANOUS_ACTOR"; exit 1', 'budget-error'],
      ['parse', 'if then', 'Syntax error'],
    ]) {
      const log = join(root, `${id}.log`), rc = join(root, `${id}.rc`);
      defaultStart(root, '/bin/sh')({ id } as StepDef, cmd!, log, rc, join(root, 'security'));
      for (let n = 0; n < 100 && !readFileSync(log, 'utf8').includes(expected!); n++) await Bun.sleep(10);
      const text = readFileSync(log, 'utf8');
      expect(text).toContain(expected!);
      if (id === 'output') {
        for (let n = 0; n < 100 && !existsSync(rc); n++) await Bun.sleep(10);
        expect(readFileSync(rc, 'utf8').trim()).toBe('1');
        expect(text).toContain('output'); expect(text).toContain('graph:release-rocket');
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
