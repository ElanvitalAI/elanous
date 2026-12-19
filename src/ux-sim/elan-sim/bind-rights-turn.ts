import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { AgentCard } from '../../loop-agent/card.js';
import type { VoiceLlm } from '../../loop-agent/runtime.js';
import { createRightsTurnBody, parseRightsTurnSpec, type RightsTurnDeps, type RightsTurnSpec } from '../../loop-agent/v3/rights-turn-kind.js';
import { loadRights, type RightsPorts } from '../../kit/agent-rights/index.js';
import { UnsupportedError, type Binder, type ElanSimEvent, type Recorder, type World } from './binder.js';

export function bindRightsTurn(card: AgentCard, address: string, stateRoot: string, cardsRoot: string, repoRoot: string, world: World, rec: Recorder, warn: (w: string) => void): Binder {
  const doc = parseYaml(readFileSync(join(cardsRoot, card.id, 'agent.yaml'), 'utf8')) as { rights_turn?: unknown } | null;
  const parsed = parseRightsTurnSpec(doc?.rights_turn);
  if (!parsed.spec) throw new UnsupportedError(`rights_turn refused: ${parsed.errors.join(' · ')}`);
  const spec: RightsTurnSpec = parsed.spec;
  let mailId = 0;
  const ev = (e: Omit<ElanSimEvent, 'tick'>) => rec.events.push({ tick: rec.tick, ...e });
  const ports: RightsPorts = {
    record: (kind, subject, why) => {
      if (kind === 'rights' && subject.startsWith('no-action-refused ')) ev({ kind: 'no-action-refused', detail: `${subject} — ${why}`.slice(0, 300) });
      return 'case:rights:sim';
    },
    receipt: () => true,
    mail: (to, body) => {
      mailId += 1;
      ev({ kind: 'mail', to, detail: body.slice(0, 300) });
      rec.trace.push({ t: rec.tick, from: address, to, verb: 'mail', subject: body.slice(0, 80) });
      return mailId;
    },
    eln: argv => {
      // the board of the world: a move takes the cell off the source board and onto the target board
      if (argv[0] === 'release' && argv[2] === 'move' && world.boards) {
        const id = argv[3] ?? ''; const from = argv[argv.indexOf('--from') + 1] ?? ''; const to = argv[argv.indexOf('--to') + 1] ?? '';
        const c = (world.boards.ready[from] ?? []).find(x => x.id === id);
        if (!c) return { ok: false, out: `${id} not on ${from}` };
        world.boards.ready[from] = world.boards.ready[from]!.filter(x => x.id !== id);
        (world.boards.ready[to] ??= []).push(c);
        rec.trace.push({ t: rec.tick, from: address, to: address, verb: 'move', subject: id });
      }
      return { ok: true, out: '' };
    },
  };
  const stub: VoiceLlm = {
    async complete() {
      world.brainCalls += 1;
      const a = world.brain?.shift();
      if (a === undefined) { warn(`tick ${rec.tick}: 스텁 두뇌 답이 모자라다(호출 ${world.brainCalls}) — 빈 답`); return { text: '{"summary":"","commands":[]}', model: 'stub' }; }
      return { text: a, model: 'stub' };
    },
  };
  const deps: RightsTurnDeps = {
    spec: () => spec,
    table: ref => loadRights(ref, repoRoot),
    measure: key => (Object.hasOwn(world.measures, key) ? world.measures[key]! : null),
    boards: () => (world.boards ? { current: world.boards.current, next: world.boards.next } : null),
    readyOn: v => [...(world.boards?.ready[v] ?? [])],
    situation: () => world.situation,
    tabLive: seat => world.tabs[seat] === true,
    context: argv => (Object.hasOwn(world.context, argv.join(' ')) ? world.context[argv.join(' ')]! : null),
    llm: () => (world.brain === null ? null : stub),
    ports,
    post: (_key, to, body) => { ev({ kind: 'card', to, detail: body.slice(0, 300) }); rec.trace.push({ t: rec.tick, from: address, to, verb: 'card', subject: body.slice(0, 80) }); mailId += 1; return mailId; },
  };
  return {
    body: createRightsTurnBody({ stateRoot, card }, deps),
    worldKpi: () => deps.measure(spec.measure),
  };
}
