import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runCoordinatorTickCli } from '../../../loop-agent/tick-cli.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { contractIntakeResult } from '../../../loop-agent/v3/contract-intake-result.js';
import { refusalEvidence } from '../../../loop-agent/v3/rights-turn-refusal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-REFUSED-TWICE-MAKES-THE-SCENE', title: 'Refused contracts reach the scene maker once',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, label: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    const reason = 'principles-lint core-edge-proof @cell-door · No sim scene imports src/target.ts';
    function world(name: string) {
      const root = join(ctx.universeRoot, name), repo = join(root, 'repo'), dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(join(root, 'idle-hands'), { recursive: true });
      writeFileSync(join(repo, 'src/target.ts'), 'export const value = 1;');
      const card = loadCard('brd'), prompts: string[] = [], calls: string[] = [], commands: string[][] = [], mail: { to: string; body: string }[] = [], records: string[] = [];
      let currentReason = reason; let open = new Set(['A@0.4.18', 'B@0.4.18']); let reads = 0; let parses = 0;
      const deps: RightsTurnDeps = {
        sourceRoot: repo, rosterRoot: root, openCells: () => open, spec: () => rightsTurnSpecOf('brd'), table: loadRights,
        sceneScan: { read(path) { reads++; return readFileSync(path, 'utf8'); }, imports(text) { parses++; return new Bun.Transpiler({ loader: 'tsx' }).scanImports(text); } },
        measure: key => key === 'readyCells' ? 1 : 60, tabLive: () => false,
        boards: () => ({ current: '0.4.18', next: '0.4.19' }), readyOn: version => name === 'current-board-work' && version === '0.4.18' ? [{ id: 'B', priority: 'P0' }] : [], situation: () => '', context: () => null,
        llm: () => ({ async complete(system, user) {
          check('U1', `${name} brain runs under actual tick lock`, true, !!readHeldTick(join(root, 'loop-agents/brd'), Date.now()));
          prompts.push(system + user);
          const raw = /"needs-contract":(\[[^\]]*\])/u.exec(user)?.[1] ?? '[]';
          const offered = JSON.parse(raw) as string[];
          return { text: JSON.stringify({ commands: name === 'current-board-work' && offered.length === 0 ? [{ cmd: 'cell-body', cell: 'B', version: '0.4.18', body: 'Work on B' }] : offered.map(x => ({ cmd: 'contract-intake', cell: x.split('@')[0], version: '0.4.18', security4: 'none' })) }), model: 'own-fake-brain' };
        } }),
        ports: { eln(argv) { commands.push([...argv]); const cell = argv[argv.indexOf('--cell') + 1]!; calls.push(cell); return cell === 'A' ? (currentReason.startsWith('{') ? contractIntakeResult(argv, 0, currentReason, '') : { ok: false, out: currentReason }) : { ok: true, out: '' }; }, record(_kind, title) { records.push(title); return 'case:1'; }, receipt: () => true, mail(to, body) { mail.push({ to, body }); return mail.length; } }, post: () => 1,
      };
      // One round = one turn pace of the shipped card: the runtime asks the brain at most once in `turn_every_min`.
      const roundMin = card.policies?.turn_every_min ?? 0; if (!roundMin) throw Error('brd card has no turn_every_min');
      async function tick(round: number, queue = ['A@0.4.18', 'B@0.4.18']) {
        const now = new Date(Date.UTC(2026, 11, 17, 1, round * roundMin));
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), eligible: { '0.4.18': 1 }, capacity: { freeHosts: 5, room: 0 }, 'needs-contract': queue }));
        writeFileSync(join(root, 'idle-hands/last.json'), JSON.stringify({ at: now.toISOString(), measures: { idleHands: 5 } }));
        await runCoordinatorTickCli({ id: 'brd' }, {
          stateRoot: root, now, loadCard: () => card,
          loadBody: async (_id, env) => createRightsTurnBody(env, deps),
          agentPorts: async () => ({ memory: fileAgentMemory(root, 'brd', 'OP'), post: () => 1, beat() {}, llm: null, close() {} }) as never,
          nodeRunners: () => ({}), replacedTab: () => 'OP', talkStore: () => null,
          inboxPass: async () => null, flushSpeakers: async () => {}, staleSec: () => undefined,
          mail: () => {}, print: () => {}, setExitCode: () => {},
        });
      }
      return { root, repo, records, calls, commands, mail, prompts, tick, state: () => JSON.parse(readFileSync(join(root, 'loop-agents/brd/rights-turn.json'), 'utf8')), setReason: (s: string) => { currentReason = s; }, setOpen: (s: string[]) => { open = new Set(s); }, counts: () => ({ reads, parses }), reset: () => { reads = 0; parses = 0; } };
    }
    async function four(name: string) {
      const w = world(name); await w.tick(0);
      const rec = w.state().refusals[0];
      check('C1', `${name} first cell`, 'A', rec?.cell); check('C1', `${name} first version`, '0.4.18', rec?.version);
      check('C1', `${name} first door`, 'eln', rec?.door); check('C1', `${name} first reason`, true, rec?.reason?.includes(reason));
      await w.tick(1); check('C1', `${name} next question`, true, w.prompts[1]?.includes(reason)); check('C1', `${name} next question names the door`, true, w.prompts[1]?.includes('"door":"eln"')); check('C1', `${name} next count`, true, w.prompts[1]?.includes('"count":1'));
      await w.tick(2); check('U1', `${name} refused cell calls after third tick`, 2, w.calls.filter(x => x === 'A').length); check('U1', `${name} accepted cell calls after third tick`, 3, w.calls.filter(x => x === 'B').length); check('C1', `${name} one handover after third tick`, 1, w.mail.filter(m => m.to === 'TC' && m.body.includes('src/target.ts') && m.body.includes('A@0.4.18')).length);
      await w.tick(3); check('U1', `${name} refused cell calls in four ticks`, 2, w.calls.filter(x => x === 'A').length); check('U1', `${name} accepted cell calls in four ticks`, 4, w.calls.filter(x => x === 'B').length); check('C1', `${name} exactly one scene handover`, 1, w.mail.filter(m => m.to === 'TC' && m.body.includes('src/target.ts') && m.body.includes('A@0.4.18')).length); return w;
    }
    for (const part of ['scene', 'file', 'different']) {
      try {
        if (part === 'scene') {
          const w = await four(part); const scene = join(w.repo, 'src/ux-sim/sim-world/ops/new-scene.ts'); mkdirSync(join(w.repo, 'src/ux-sim/sim-world/ops'), { recursive: true }); writeFileSync(scene, "import '../../../target.js';\n"); await w.tick(4);
          check('E1', 'new importing scene reoffers A', 3, w.calls.filter(x => x === 'A').length); check('E1', 'new scene does not hold B', 5, w.calls.filter(x => x === 'B').length);
        } else if (part === 'file') {
          const w = await four(part); writeFileSync(join(w.repo, 'src/target.ts'), 'export const value = 2;'); await w.tick(4); check('E1', 'changed source reoffers A', 3, w.calls.filter(x => x === 'A').length); check('E1', 'changed source does not hold B', 5, w.calls.filter(x => x === 'B').length);
        } else {
          const w = world(part); await w.tick(0); w.setReason('another door refusal'); await w.tick(1); await w.tick(2); check('E1', 'different reasons do not add together', 3, w.calls.filter(x => x === 'A').length); check('E1', 'different reason does not hold B', 3, w.calls.filter(x => x === 'B').length);
        }
      } catch (e) { failures.push(`${part}: expected the shipped tick to finish, observed ${String(e)}`); }
    }
    try {
      const w = world('current-board-work');
      await w.tick(0, ['A@0.4.18']); await w.tick(1, ['A@0.4.18']); await w.tick(2, ['A@0.4.18']);
      check('C1', 'brain runs with actionable current board cell', 3, w.prompts.length);
      check('C1', 'refused A not retried', 2, w.calls.filter(x => x === 'A').length);
      check('C1', 'B body action executed', true, w.commands.some(argv => argv.join(' ') === 'release checklist set B --version 0.4.18 --body Work on B'));
      check('C1', 'A handed over once', 1, w.mail.filter(m => m.to === 'TC').length);
    } catch (e) { failures.push(`C1: expected current-board work to finish, observed ${String(e)}`); }
    try {
      // Every offered cell refused twice and nothing else on the table: supply must still be asked for, turn after turn.
      const w = world('all-handed');
      const pulls = () => w.records.filter(x => x.startsWith('supply-pull 0')).length, asks = () => w.mail.filter(m => m.to === 'DSP').length;
      for (let i = 0; i < 4; i++) {
        const before = asks(); await w.tick(i, ['A@0.4.18']);
        check('C2', `turn ${i + 1} pulls supply`, i + 1, pulls()); check('C2', `turn ${i + 1} asks DSP`, true, asks() > before);
      }
      check('C1', 'all handed cells send one request', 1, w.mail.filter(m => m.to === 'TC').length);
      check('C2', 'refused A is not offered again', [2, false], [w.calls.filter(x => x === 'A').length, w.prompts.slice(2).some(p => p.includes('A@0.4.18'))]);
    } catch (e) { failures.push(`C1: expected all-handed tick to finish, observed ${String(e)}`); }
    try {
      const w = world('one-walk');
      const dir = join(w.repo, 'src/ux-sim/sim-world/ops'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'a.ts'), 'export const unrelated = 1;');
      writeFileSync(join(dir, 'b.ts'), 'export const targetMention = 1;');
      const fingerprint = refusalEvidence(w.repo, w.root, 'A', '0.4.18', reason).fingerprint;
      const queue = Array.from({ length: 20 }, (_, i) => `${i === 0 ? 'A' : `C${i}`}@0.4.18`);
      w.setOpen(queue);
      const home = join(w.root, 'loop-agents/brd'); mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'rights-turn.json'), JSON.stringify({ lastTurnAt: null, turns: [], refusals: queue.map(x => ({ cell: x.split('@')[0], version: '0.4.18', command: { cmd: 'contract-intake' }, door: 'eln', reason, fingerprint })) }));
      await w.tick(0, queue);
      check('C1', 'twenty cells read scenes once', 2, w.counts().reads);
      check('C1', 'only matching scene text is parsed', 1, w.counts().parses);
    } catch (e) { failures.push(`C1: expected twenty-cell scan to finish, observed ${String(e)}`); }
    try {
      const w = world('bounded');
      for (let i = 0; i < 30; i++) { w.setReason(`${reason} variation ${i}`); await w.tick(i); }
      const before = w.state();
      check('C1', 'thirty turns keep five refusal rows', 5, before.refusals.filter((r: { cell: string }) => r.cell === 'A').length);
      check('C1', 'thirty turns preserve numeric refusal count', 30, before.refusals.at(-1)?.count);
      check('C1', 'thirty turns keep twenty turn rows', 20, before.turns.length);
      await w.tick(30, ['B@0.4.18']);
      check('C1', 'unoffered open cell absent from question', false, w.prompts.at(-1)?.includes('variation 29'));
      w.setOpen(['B@0.4.18']); await w.tick(31, ['B@0.4.18']);
      check('C1', 'departed cell absent from question', false, w.prompts.at(-1)?.includes('variation 29'));
      check('C1', 'departed cell absent from file', 0, w.state().refusals.filter((r: { cell: string }) => r.cell === 'A').length);
    } catch (e) { failures.push(`C1: expected bounded history to finish, observed ${String(e)}`); }
    for (const [name, output, expected] of [
      ['done-when', { applied: [], failed: {}, needsContract: [{ id: 'A', reason: 'no done-when — the core claim is not written' }] }, 'no done-when — the core claim is not written'],
      ['target', { applied: [], failed: {}, needsContract: [{ id: 'A', reason: 'no target path' }] }, 'no target path'],
      ['already', { applied: [], failed: {}, needsContract: [] }, 'not waiting for a contract any more'],
    ] as const) {
      try { const w = world(`intake-${name}`); w.setReason(JSON.stringify(output)); await w.tick(0); const said: string[] = w.state().turns[0].lines; check('C1', `${name} intake tick has cell and reason`, true, said.some(line => line.includes('A@0.4.18') && line.includes(expected))); } catch (e) { failures.push(`C1: expected ${name} intake tick to finish, observed ${String(e)}`); }
    }
    const argv = ['release', 'checklist', 'contract-intake', '--version', '0.4.18', '--cell', 'A'];
    for (const why of ['no done-when — the core claim is not written', 'no target path (src/ · graphs/)']) check('C1', `intake ${why}`, `A@0.4.18: contract-intake: ${why}`, contractIntakeResult(argv, 0, JSON.stringify({ applied: [], failed: {}, needsContract: [{ id: 'A', reason: why }] }), '').out);
    check('C1', 'intake already contracted', 'A@0.4.18: contract-intake: not waiting for a contract any more', contractIntakeResult(argv, 0, '{"applied":[],"failed":{},"needsContract":[]}', '').out);
    return failures.length ? simWorldFailure(failures.join('\u2028'), 'BRD refusal') : { ok: true };
  },
}];
