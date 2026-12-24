import assert from 'node:assert/strict';
import { envelopeId, parseEnvelope, readReceipt, toBody, GRID_BODIES, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';

/** Made-up work: one file with two type errors. */
export const envelope = (over: Partial<WorkEnvelope> = {}): WorkEnvelope => ({
  schema: 'grid-envelope@1', kind: 'type-fix', do: 'Repair the type errors of src/list.ts. What the code does stays as it is.',
  done: [{ id: 'D1', text: 'src/list.ts has no type error' }, { id: 'D2', text: 'No other file has a type error it did not have before' }, { id: 'D3', text: 'The list still says «no rows» when it is empty', scene: 'fleet/LIST-EMPTY' }],
  inputs: [{ at: 'src/list.ts', sha256: 'a'.repeat(64) }], write: ['src/list.ts'], skills: [{ name: 'type-fix', version: '1.2.0', sha256: 'b'.repeat(64) }],
  brain: 'standard', limits: { minutes: 30, gb: 2, tries: 2 }, result: 'commit', never: ['Do not use «as any».'], ask: 'run-doctor', ...over,
});
/** The same for a scene that places a body: its made-up repository has no skills, and a body is not started without the skill it was promised. */
export const plainWork = (over: Partial<WorkEnvelope> = {}): WorkEnvelope => envelope({ skills: [], ...over });
const scene = (id: string, title: string, body: () => unknown): SimWorldScenario => ({ id, title, async run({ recorder }) {
  try { recorder.event('grid', { seen: body() ?? null }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the envelope is not kept', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('GRID-ENVELOPE-KEEPS-EVERY-LINE', 'Whichever body gets the envelope reads every condition, limit, input, skill and ban of it, and answers per condition', () => {
    const e = envelope(), id = envelopeId(e);
    assert.match(id, /^[0-9a-f]{64}$/u);
    // The name is the content: the order of the keys does not count, one letter does.
    assert.equal(envelopeId(JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(e).reverse()))) as WorkEnvelope), id);
    assert.notEqual(envelopeId({ ...e, done: e.done.slice(0, 2) }), id);
    assert.deepEqual([...GRID_BODIES].sort(), ['child-harness', 'hand-tab', 'mission', 'subagent']);
    for (const body of GRID_BODIES) {
      const { text } = toBody(e, body);
      assert.match(text, /^Do not loosen a number, a share or a limit in a test or a scene\./u, `${body} reads first what it may not do`);
      for (const part of [id, e.do, ...e.done.flatMap(d => [`${d.id}: ${d.text}`, d.scene ?? '']), 'src/list.ts', 'type-fix@1.2.0', '30', ...e.never, 'run-doctor']) assert.ok(text.includes(part), `${body} does not read «${part}»`);
      // The body is told how to answer, and the answer is read back line by line.
      const said = `I did it.\nGRID_RECEIPT ${id}\nD1 proven tsc on src/list.ts\nD2 not-measured no room for a full check\nGRID_END`;
      const r = readReceipt(e, said);
      assert.deepEqual([r.envelope, r.lines.map(l => `${l.id} ${l.state}`), r.complete], [id, ['D1 proven', 'D2 not-measured', 'D3 not-done'], false], body);
      assert.ok(readReceipt(e, text).lines.every(l => l.state !== 'proven'), `${body}: the envelope quoted back is no proof`);
      assert.ok(text.includes(`GRID_RECEIPT ${id}`) && text.includes('GRID_END'));
    }
    // «proven» without what proves it is not proven, and an answer to another envelope is none.
    assert.equal(readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven\nGRID_END`).lines[0]!.state, 'not-measured');
    assert.deepEqual(readReceipt(e, `GRID_RECEIPT ${'c'.repeat(64)}\nD1 proven x\nD2 proven x\nD3 proven x\nGRID_END`).lines.map(l => l.state), ['not-done', 'not-done', 'not-done']);
    assert.equal(readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven x\nD2 proven y\nD3 proven z\nGRID_END`).complete, true);
    return { id };
  }),
  scene('GRID-ENVELOPE-REFUSES-SECRETS', 'An envelope with a secret, a server, an unknown field or a path outside the repository is refused by name', () => {
    assert.equal(parseEnvelope(envelope()).ok, true);
    // A long path is no secret (the first real chunk was refused for one).
    assert.deepEqual(parseEnvelope(envelope({ write: ['src/ux-sim/sim-world/fleet/fleet-round-survives.sim.test.ts'] })).ok, true);
    const no = (over: Record<string, unknown>, word: RegExp) => {
      const r = parseEnvelope({ ...envelope(), ...over });
      assert.ok(!r.ok && r.errors.some(x => word.test(x)), JSON.stringify([over, r]));
    };
    no({ do: 'Use ghp_0123456789abcdefghijklmnopqrstuvwxyzAB to push.' }, /secret/iu);
    no({ host: 'worker-1' }, /host/u);
    no({ do: 'Log in with ssh ubuntu@10.1.2.3 and look.' }, /server|address/iu);
    no({ write: ['../outside.ts'] }, /write/u);
    no({ write: ['/etc/hosts'] }, /write/u);
    no({ done: [] }, /done/u);
    no({ done: [{ id: 'D1', text: 'a' }, { id: 'D1', text: 'b' }] }, /D1/u);
    no({ inputs: [{ at: 'src/list.ts', sha256: 'short' }] }, /sha256/u);
    no({ limits: { minutes: 0, gb: 2, tries: 2 } }, /minutes/u);
  }),
];
