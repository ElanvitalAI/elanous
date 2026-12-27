// GRID-REMEMBERS-ONCE: the first safety boundary for proposed lessons.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chunkOf } from './grid-borrows.js';
import { envelope } from './grid-work-envelope.js';
import { recallLessons } from '../../../kit/grid/lessons.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { Database } from 'bun:sqlite';
import { createSqliteGraphMemoryPort, readNodeMemory } from '../../../graph-runner/memory-scopes.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-REMEMBERS-ONCE', title: 'Remember refuses secret lesson proposals',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'remember');
    const binding = { port: createSqliteGraphMemoryPort({ root, identity: { memberId: 'sim-member', universe: 'test', provenance: 'sim' } }), tenant: 'sim-member' };
    const state = await runGraph(join(process.cwd(), 'graphs/units/verbs/remember.yaml'), {
      runId: 'secret-lesson', input: { ask: 'db_password example123456', context: { key: 'lesson', proposeLesson: true }, prior: {} },
      deps: { root, memory: binding },
    });
    assert.equal(state.nodes[0]?.ok, false, 'secret proposal must fail at remember');
    assert.deepEqual(await readNodeMemory(binding, 'verb-remember', 'secret-lesson'), [], 'secret must not be persisted');
    // Two independently finished pieces propose one lesson; HQ reads the captain's actual receipt book.
    const world = await chunkOf(ctx.universeRoot, 'lessons', { pieces: 5, want: 0, work: i => envelope({ do: `Make piece ${i}.`, write: [`src/p${i}.ts`], skills: [] }), lesson: i => i < 2 ? { text: 'Run the focused check first', evidence: `check-${i}` } : { text: ['Use res-1', 'Use Example Customer', 'db_password example123456'][i - 2]!, evidence: 'proof' } });
    mkdirSync(join(world.carry.root, 'land-graph'), { recursive: true });
    writeFileSync(join(world.carry.root, 'land-graph', 'customer-names.txt'), 'Example Customer\n');
    Object.assign(world.carry, { lessonHosts: () => world.hosts });
    await world.run();
    await world.tick();
    const lessons = recallLessons(world.carry.root, world.hosts);
    assert.deepEqual(lessons, [{ kind: 'type-fix', text: 'Run the focused check first', evidence: [
      { batch: 'fc-lessons', envelope: envelopeId(world.work[0]!), evidence: 'check-0' },
      { batch: 'fc-lessons', envelope: envelopeId(world.work[1]!), evidence: 'check-1' },
    ].sort((a, b) => a.envelope.localeCompare(b.envelope)) }], 'HQ joins both supporting pieces and refuses secret, server and customer lessons');
    const db = new Database(join(world.carry.root, 'memory', 'grid-lessons.sqlite'), { readonly: true });
    assert.deepEqual(db.query('SELECT kind, lesson, writer FROM lessons').all(), [{ kind: 'type-fix', lesson: 'Run the focused check first', writer: 'HQ' }]); db.close();
    assert.ok(world.w.goals[2]?.includes('"lessons": [\n    {\n      "text": "Run the focused check first"'), 'next body receives the lesson in its envelope');
    return { ok: true };
  },
}];
