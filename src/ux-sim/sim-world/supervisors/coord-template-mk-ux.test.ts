import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentTriggerLoop } from '../../../loop-agent/v3/agent-trigger.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/coord-template-mk-ux.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/coord-template-mk-ux.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('COORD-TEMPLATE-MK-UX sim-world conformance', () => {
  test('registered coordinators share the organ body after the TC board prelude and observe their own organ live (No shadow mode)', () => {
    const load = (seat: string) => lintAgentDir(join(REPO, 'graphs/loop-agents', `${seat.toLowerCase()}-super-agent`), {
      triggersDir: join(REPO, 'graphs/triggers'),
    }).compiled;
    const tc = load('TC');
    expect(tc).toBeDefined();
    expect(tc!.body.entry).toBe('board');
    expect(tc!.body.nodes.find(n => n.node_id === 'board')).toMatchObject({ kind: 'board.read' });
    expect(tc!.body.edges.find(e => e.from === 'board')).toMatchObject({ map: { ok: 'organ', error: 'organ', fail: 'organ' } });
    const commonBody = { ...tc!.body, entry: 'organ',
      nodes: tc!.body.nodes.filter(n => n.node_id !== 'board'),
      edges: tc!.body.edges.filter(e => e.from !== 'board') };
    for (const seat of ['MK', 'UX']) {
      const id = `${seat.toLowerCase()}-super-agent`;
      const trigger = join(REPO, 'graphs/triggers', `${id}.yaml`);
      expect(readFileSync(trigger, 'utf8')).toContain(`from_agent: ${id}`);
      expect(agentTriggerLoop(trigger, id)).toMatchObject({ owner: seat });
      expect(load(seat)).toMatchObject({
        body: commonBody,
        space: seat,
        levels: { start: 'live' },
        wake: { registeredAs: id },
        address: seat,
      });
    }
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: COORD-TEMPLATE-MK-UX 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-coord-mk-ux-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'COORD-TEMPLATE-MK-UX',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));

      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('COORD-TEMPLATE-MK-UX is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('COORD-TEMPLATE-MK-UX');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/COORD-TEMPLATE-MK-UX']?.expect).toBe('green');
  });
});
