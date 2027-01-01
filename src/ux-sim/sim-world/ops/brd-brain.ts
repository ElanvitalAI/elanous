import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { readMissingOrgans } from '../../../kit/elan-resident/contract.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-BRAIN', title: 'BRD chooses contracts and a supply board and measures the next tick',
  async run(ctx) {
    const card = loadCard('brd');
    const contract = { cmd: 'contract-intake', cell: 'COUNT-A', version: '0.4.18', security4: 'none' };
    const move = { cmd: 'cell-move', from: '0.4.20', to: '0.4.18', cell: 'FAR', reason: 'unblock supply' };
    function world(name: string, commands: object[] | null) {
      const root = join(ctx.universeRoot, name);
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const argv: string[][] = [], mail: string[] = [], cards: string[] = [], prompts: string[] = [];
      const grades: (string | undefined)[] = [];
      const mailBodies: Array<[string, string]> = [];
      const kpis: Array<number | null> = [];
      const mailHistory: Array<Array<[string, string]>> = [];
      const deps: RightsTurnDeps = {
        spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref),
        measure: key => key === 'readyCells' ? 1 : 60, tabLive: () => false,
        boards: () => ({ current: '0.4.18', next: '0.4.19', later: ['0.4.20'] }),
        readyOn: version => [{ id: version === '0.4.18' ? 'HERE' : version === '0.4.19' ? 'NEAR' : 'FAR', priority: 'P0' }],
        situation: () => '', context: () => null,
        llm(grade) {
          grades.push(grade);
          return commands === null ? null : { async complete(system, user) {
            prompts.push(system + user);
            if (name === 'unavailable') throw Error('loop voice brd: no usable provider (sim)');
            if (name === 'offline') throw Error('No answer');
            return { text: JSON.stringify({ commands }), model: 'sim' };
          } };
        },
        ports: {
          eln(args) { argv.push([...args]); return { ok: true, out: '' }; },
          record: () => 'case:1', receipt: () => true, mail(to, body) { mail.push(to); mailBodies.push([to, body]); return 1; },
        },
        post(_key, to) { cards.push(to); return 1; },
      };
      async function tick(min: number, pickable = 1) {
        const now = new Date(Date.UTC(2026, 11, 17, 1, min));
        mkdirSync(join(root, 'idle-hands'), { recursive: true });
        writeFileSync(join(root, 'idle-hands', 'last.json'), JSON.stringify({ at: now.toISOString(), measures: { idleHands: 5 } }));
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), eligible: { '0.4.18': pickable },
          capacity: { freeHosts: 5, room: 0 }, 'needs-contract': ['COUNT-A@0.4.18', 'COUNT-B@0.4.18', 'COUNT-C@0.4.18'] }));
        const body = createRightsTurnBody({ stateRoot: root, card }, deps);
        const r = await tickAgent(card, body, { memory: fileAgentMemory(root, 'brd', 'OP'), post: () => 1, beat() {}, llm: null }, now);
        kpis.push(r.kpi);
        mailHistory.push([...mailBodies]);
        ctx.recorder.event(name, { min, kpi: r.kpi, acted: r.acted, argv: [...argv], mail: [...mail], mailBodies: [...mailBodies], cards: [...cards] });
        assert.deepEqual(r.failed, []);
        return r;
      }
      return { tick, argv, mail, mailBodies, mailHistory, kpis, cards, prompts, grades, missing: () => readMissingOrgans(root),
        effect: () => JSON.parse(readFileSync(join(root, 'loop-agents/brd/rights-turn.json'), 'utf8')).effect };
    }
    try {
      const w = world('supply', [contract, { ...contract, cell: 'COUNT-C', security4: 'authz' }, move]);
      const first = await w.tick(0);
      assert.equal(first.kpi, 0.2);
      assert.equal(first.kpiOk, false);
      assert.deepEqual(w.grades, ['brain-high']);
      assert.match(w.prompts[0]!, /"needs-contract":\["COUNT-A@0.4.18","COUNT-B@0.4.18","COUNT-C@0.4.18"\]/);
      assert.match(w.prompts[0]!, /"0.4.19":\[\{"id":"NEAR"/);
      assert.match(w.prompts[0]!, /"0.4.20":\[\{"id":"FAR"/);
      assert.deepEqual(w.argv, [
        ['release','checklist','move','NEAR','--from','0.4.19','--to','0.4.18','--reason','BRD 공급 당김 — readyCells 1 < 20 · ready_to_claim_per_hour 60'],
        ['release','checklist','move','FAR','--from','0.4.20','--to','0.4.18','--reason','BRD 공급 당김 — readyCells 1 < 20 · ready_to_claim_per_hour 60'],
        ['release','checklist','contract-intake','--version','0.4.18','--cell','COUNT-A','--security4','none','--apply','--json'],
        ['release','checklist','contract-intake','--version','0.4.18','--cell','COUNT-C','--security4','authz','--apply','--json'],
        ['release','checklist','move','FAR','--from','0.4.20','--to','0.4.18','--reason','BRD unblock supply'],
      ]);
      assert.deepEqual(w.mail, ['DSP']);
      assert.equal((await w.tick(5, 5)).kpiOk, true);
      assert.equal(w.effect().after, 1);
      assert.equal(w.effect().misses, 0);
      assert.equal(w.prompts.length, 1);
      assert.deepEqual((await w.tick(30, 5)).acted, ['rights-turn:supply:periodic']);
      assert.equal(w.prompts.length, 2);
      const stuck = world('stuck', [{ cmd: 'ask-dsp', cell: 'HERE', why: 'refill' }]);
      await stuck.tick(0); await stuck.tick(5);
      assert.deepEqual(stuck.kpis, [0.2, 0.2]);
      // The initial policy pull also mails DSP; identify the selected row by its cell and reason.
      const prescriptions = stuck.mailBodies.filter(([, body]) => body.includes('HERE') && body.includes('refill'));
      assert.equal(stuck.mailHistory[0]!.filter(([, body]) => body.includes('HERE') && body.includes('refill')).length, 1,
        'expected the first prescription execution on tick 0');
      assert.equal(prescriptions.length, 2, 'expected the prescription to execute on both ticks');
      assert.deepEqual(prescriptions[0], prescriptions[1], 'expected the same prescription on both ticks');
      assert.equal(prescriptions[0]![0], 'DSP');
      assert.equal(stuck.effect().misses, 1);
      assert.equal(stuck.missing().length, 0);
      await stuck.tick(10);
      assert.deepEqual(stuck.kpis, [0.2, 0.2, 0.2]);
      assert.equal(stuck.missing().length, 1);
      assert.match(stuck.missing()[0]!.why, /no-effect/);
      await stuck.tick(15);
      assert.deepEqual(stuck.missing().map(r => [r.agent, r.kpi, r.source]), [['brd','pickable_per_idle','outcome']]);
      assert.match(stuck.missing()[0]!.why, /no-effect/);
      const deny = world('deny', [move, { cmd: 'merge' }, { cmd: 'spend' }]);
      await deny.tick(0);
      // not-policy: the checked supply fixture begins with two mandatory moves.
      const supplyMoves = w.argv.slice(0, 2);
      const checkDeny = (argv: string[][]) => assert.deepEqual(argv, supplyMoves);
      checkDeny(deny.argv);
      assert.throws(() => checkDeny(deny.argv.map(a => a.map(arg => arg === 'move' ? 'delete' : arg))));
      assert.deepEqual([deny.mail, deny.cards], [['DSP'], ['OP']]);
      for (const name of ['empty', 'offline', 'invalid']) {
        const empty = world(name, name === 'invalid' ? [{ ...contract, cell: 'INVENTED' }, { ...move, from: '0.4.19' }] : []);
        await empty.tick(0);
        assert.deepEqual([empty.argv, empty.mail], [supplyMoves, name === 'invalid' ? ['DSP'] : ['DSP', 'DSP']]);
      }
      const unavailable = world('unavailable', []);
      await unavailable.tick(0);
      assert.deepEqual(unavailable.argv.map(a => a[3]), ['NEAR', 'FAR']);
      assert.deepEqual(unavailable.mail, ['DSP']);
      const fallback = world('fallback', null);
      await fallback.tick(0);
      assert.deepEqual(fallback.argv.map(a => a.slice(2, 6)), [['move','NEAR','--from','0.4.19'], ['move','FAR','--from','0.4.20']]);
      assert.deepEqual(fallback.mail, ['DSP']);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'BRD supply decision'); }
  },
}];
