import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import { driveLiveOrgan } from '../../../kit/elan-organ/live.js';
import { parseOrganSpec, taskRolesOf } from '../../../kit/elan-organ/spec.js';
import { readOrganMemory, runOrganTick } from '../../../kit/elan-organ/store.js';
import type { ElanSimTickRow } from '../run.js';
import { isObj, onlyKeys, posInt, WorldSpecError, type WorldRunner } from './index.js';

// One receipt tick per stage event. Only the assignment door, member outputs, owner and clock are synthetic.
export const runOrganWorld: WorldRunner = async (scene, ctx) => {
  if (scene.agent === 'organ:op' && scene.world && 'mail' in scene.world) {
    const parsed = parseOrganSpec(readFileSync(join(ctx.repoRoot, 'graphs/loop-agents/_organs/op/organ.yaml'), 'utf8'));
    if (!parsed.spec || parsed.spec.id !== 'op' || !parsed.spec.members.some(m => m.role === 'convener' && m.kind === 'resident' && m.agent === 'steward-mail')) {
      throw new WorldSpecError(parsed.errors.join(', ') || 'OP organ has no steward-mail convener');
    }
    return (await import('./op-mail.js')).runOpMailWorld(scene, ctx);
  }
  const id = scene.agent.slice('organ:'.length);
  const parsed = parseOrganSpec(readFileSync(join(ctx.repoRoot, 'graphs/loop-agents/_organs', id, 'organ.yaml'), 'utf8'));
  const spec = parsed.spec;
  if (!spec || spec.id !== id) throw new WorldSpecError(parsed.errors.join(', ') || 'Organ id mismatch');
  const world = scene.world!;
  onlyKeys(world, ['units', 'members', 'sign_off', 'ticks'], 'organ');
  const limit = posInt(world.ticks ?? ctx.maxTicks, 'ticks');
  if (limit > ctx.maxTicks) throw new WorldSpecError('Too many organ ticks');
  const roles = new Set(taskRolesOf(spec).map(m => m.role));
  if (!Array.isArray(world.units) || !world.units.length || !isObj(world.members)) throw new WorldSpecError('Expected units and members');
  const units = world.units.map(u => {
    if (!isObj(u) || typeof u.id !== 'string' || !u.id || typeof u.goal !== 'string' || typeof u.role !== 'string' || !roles.has(u.role))
      throw new WorldSpecError('Each unit needs an id, goal and declared task role');
    onlyKeys(u, ['id', 'role', 'goal'], 'unit');
    return { id: u.id, role: u.role, goal: u.goal };
  });
  if (new Set(units.map(u => u.id)).size !== units.length) throw new WorldSpecError('Duplicate unit id');
  const members = new Map<string, { artifact: string; facts: Record<string, string | number | boolean> }>();
  for (const [role, m] of Object.entries(world.members)) {
    if (!roles.has(role) || !isObj(m) || typeof m.artifact !== 'string' || !isObj(m.facts)
      || Object.values(m.facts).some(v => !['string', 'number', 'boolean'].includes(typeof v))) throw new WorldSpecError('Invalid member output for ' + role);
    onlyKeys(m, ['artifact', 'facts'], role);
    members.set(role, { artifact: m.artifact, facts: m.facts as Record<string, string | number | boolean> });
  }
  const choice = world.sign_off;
  if (choice !== undefined && choice !== 'approve' && choice !== 'stop') throw new WorldSpecError('Invalid sign_off');
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'organ-sim-'));
  try {
    let clock = Date.parse(scene.start);
    const result = await driveLiveOrgan({ spec, units, maxTicks: members.size ? ctx.maxTicks : 1, tickEveryMs: ctx.tickMin * 60000 }, {
      now: () => new Date(clock),
      async sleep(ms) { clock += ms; },
      tick: (facts, now, deps) => runOrganTick(spec, root, facts, now, deps),
      aggregate: input => runAggregate({ ...input, root }),
      brainOf: need => ({ declared: need.brain ?? null, grade: null, route: scene.brain, family: scene.brain, channel: 'native', model: scene.brain, skipped: [] }),
      door: {
        async open(need, _brain, start) {
          if (!members.has(need.role!)) return { refused: 'No available member', permanent: true };
          const handle = await start();
          return 'refused' in handle ? handle : { body: 'elan:' + handle.elan, handle };
        },
        release() {},
      },
      async start({ role, lease, template }) {
        const { artifact, facts } = members.get(role)!;
        return { elan: lease, done: Promise.resolve({ verdict: 'done' as const, reason: 'Artifact ready', artifacts: [{
          apiVersion: 'elanous/elan-artifact@1' as const, id: artifact, kind: 'doc' as const, title: artifact, path: join(root, 'part.md'),
          producedBy: { elan: lease, template, role }, version: 1, facts,
        }] }) };
      },
      human: {
        ask: q => ({ id: q.node, options: q.choices }),
        answer: node => node === 'sign-off' && choice ? { choice, by: 'owner' } : null,
      },
      emit() {},
    });
    const notes = readOrganMemory(root, id);
    const ticks = result.events.slice(0, limit).map((line, i): ElanSimTickRow => {
      const tick = i + 1;
      const blocked = line.type === 'human.needed' && line.node === 'world-blocked';
      const refused = blocked || (line.type === 'consistency-check' && Array.isArray(line.checks) && line.checks.some(c => !c.ok))
        || (line.type === 'memory.saved' && (notes.length !== 1 || notes[0]!.unitsDone.length !== units.length));
      const row = blocked ? 'needs-human' : line.type;
      const detail = line.say ?? line.type;
      const done = line.type === 'memory.saved' && notes.length === 1 ? notes[0]!.unitsDone.length : null;
      return { tick, at: line.at, woke: true, judgement: row, kpi: { name: 'unitsDone', value: done, ok: done === null ? null : done === units.length },
        actions: refused ? [] : [{ row, line: detail }], refused: refused ? [detail] : [],
        events: [{ tick, kind: refused ? 'refused' : 'acted', row, detail }], resources: { brainCalls: 0, costUsd: 0 } };
    });
    return { kind: 'organTick', ticks, events: ticks.flatMap(t => t.events), warnings: [] };
  } finally { rmSync(root, { recursive: true, force: true }); }
};
