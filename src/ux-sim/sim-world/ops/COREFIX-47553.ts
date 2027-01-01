import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { readMissingOrgans } from '../../../kit/elan-resident/contract.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, liveRightsTurnDeps, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as board from '../../../release-loop/feature-store.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47553', title: 'BRD sustained supply breach cadence and outcomes',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const card = loadCard('brd');
    function world(name: string, responses: readonly (readonly object[])[]) {
      const root = join(ctx.universeRoot, name), dir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const argv: string[][] = [], mail: string[] = [], grades: string[] = [];
      let calls = 0;
      const deps: RightsTurnDeps = {
        spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref),
        measure: key => key === 'readyCells' ? 1 : 60, tabLive: () => false,
        boards: () => ({ current: '0.4.18', next: '0.4.19', later: ['0.4.20'] }),
        readyOn: version => [{ id: version === '0.4.18' ? 'HERE' : 'FAR', priority: 'P0' }],
        situation: () => '', context: () => null,
        llm: grade => { grades.push(grade ?? ''); return { async complete() { const commands = responses[Math.min(calls++, responses.length - 1)]!; return { text: JSON.stringify({ commands }), model: 'scene' }; } }; },
        ports: { eln(args) { argv.push([...args]); return { ok: true, out: '' }; }, record: () => 'case:1', receipt: () => true, mail(to) { mail.push(to); return 1; } },
        post: () => 1,
      };
      async function tick(min: number) {
        const now = new Date(Date.UTC(2026, 11, 17, 1, min));
        mkdirSync(join(root, 'idle-hands'), { recursive: true });
        writeFileSync(join(root, 'idle-hands/last.json'), JSON.stringify({ at: now.toISOString(), measures: { idleHands: 5 } }));
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), eligible: { '0.4.18': 1 }, capacity: { freeHosts: 5, room: 5 }, 'needs-contract': ['COUNT-A@0.4.18','COUNT-B@0.4.18','COUNT-C@0.4.18'] }));
        const result = await tickAgent(card, createRightsTurnBody({ stateRoot: root, card }, deps), { memory: fileAgentMemory(root, 'brd', 'OP'), post: () => 1, beat() {}, llm: null }, now);
        if (result.failed.length) errors.push(`${name}: expected no tick failures, observed ${JSON.stringify(result.failed)}`);
      }
      return { tick, argv, mail, grades, missing: () => readMissingOrgans(root), effect: () => JSON.parse(readFileSync(join(root, 'loop-agents/brd/rights-turn.json'), 'utf8')).effect };
    }
    const part = async (name: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { errors.push(`${name}: expected completed scenario, observed ${String(e)}`); } };
    await part('cadence', async () => {
      const w = world('cadence', [[{cmd:'ask-dsp',cell:'HERE',why:'refill'}]]);
      for (const min of [0,0,5,10,15,20,25]) await w.tick(min);
      check('cadence brain-high before 30 minutes', ['brain-high'], w.grades);
      check('cadence actions before 30 minutes', 1, w.mail.length);
      await w.tick(30);
      check('cadence brain-high at 30 minutes', 2, w.grades.length);
      check('cadence actions at 30 minutes', 2, w.mail.length);
    });
    for (const [name, response] of [['empty', []], ['invalid', [{cmd:'contract-intake',cell:'INVENTED',version:'0.4.18',security4:'none'}]]] as const) {
      await part(name, async () => {
        const w = world(name, [response]);
        await w.tick(0); await w.tick(5);
        check(`${name} first fallback judged`, 1, w.effect()?.misses);
        await w.tick(30); await w.tick(35);
        check(`${name} second fallback judged`, 2, w.effect()?.misses);
        check(`${name} missing organ`, 1, w.missing().length);
      });
    }
    for (const field of ['body','done'] as const) {
      await part(field, async () => {
        const command = (value: string) => ({cmd:`cell-${field}`,cell:'HERE',version:'0.4.18',[field]:value});
        const w = world(field, [[command('first')],[command('second')],[command('second')]]);
        await w.tick(0); await w.tick(5); await w.tick(30); await w.tick(35);
        check(`${field} distinct repairs no missing organ`, 0, w.missing().length);
        check(`${field} distinct repair first miss`, 1, w.effect()?.misses);
        await w.tick(60); await w.tick(65);
        check(`${field} identical repair second miss`, 2, w.effect()?.misses);
        check(`${field} identical repair one missing organ`, 1, w.missing().length);
      });
    }
    await part('real-board', async () => {
      const root = join(ctx.universeRoot, 'real-board');
      const prevDir = process.env.ELANOUS_STATE_DIR, prevSource = process.env.ELANOUS_STATE_DIR_SOURCE, prevHome = process.env.HOME, prevConfigEnv = process.env.ELANOUS_CONFIG_DIR;
      const prevConfig = getElanousConfigDirOverride(), prevConfigSource = getElanousConfigDirOverrideSource();
      process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.HOME = join(root, 'home'); process.env.ELANOUS_CONFIG_DIR = root;
      setElanousConfigDir(root);
      try {
        mkdirSync(join(process.env.HOME, '.elanous-hq'), { recursive: true });
        const seconds = Math.floor(Date.now() / 1000);
        writeFileSync(join(process.env.HOME, '.elanous-hq/lease.json'), JSON.stringify({ holder: 'sim-brd', generation: 1, acquiredAt: seconds, renewedAt: seconds, ttlSeconds: 600 }));
        writeFileSync(join(root, 'config.json'), JSON.stringify({ hq: { hostName: 'sim-brd', arbiter: 'local', standby: 'sim-standby' } }));
        const current = '9.8.1', next = '9.8.2';
        const now = new Date(Date.UTC(2026, 11, 17, 1));
        board.writeSchedule(current, { cutAt: new Date(Date.now() + 86400_000).toISOString() }, 'sim');
        board.writeSchedule(next, { cutAt: new Date(Date.now() + 2 * 86400_000).toISOString() }, 'sim');
        for (const id of ['COUNT-A', 'COUNT-B', 'COUNT-C']) board.add(current, { id, title: `${id} — 대상 경로: src/kit/y/index.ts`, status: 'yellow', priority: 'P0', doneCriterion: '완료', updatedAt: now.toISOString(), updatedBy: 'sim' });
        board.add(next, { id: 'FAR', title: 'FAR — 대상 경로: src/kit/y/index.ts', status: 'yellow', priority: 'P0', doneCriterion: '완료', updatedAt: now.toISOString(), updatedBy: 'sim' });
        mkdirSync(join(root, 'idle-hands'), { recursive: true });
        mkdirSync(join(root, 'loop-agents/fleet-conductor'), { recursive: true });
        const snapshot = (at: Date) => {
          writeFileSync(join(root, 'idle-hands/last.json'), JSON.stringify({ at: at.toISOString(), measures: { idleHands: 5 } }));
          writeFileSync(join(root, 'loop-agents/fleet-conductor/candidates.json'), JSON.stringify({ at: at.toISOString(), eligible: { [current]: 1 }, capacity: { freeHosts: 5, room: 5 }, 'needs-contract': ['COUNT-A','COUNT-B','COUNT-C'].map(id => `${id}@${current}`) }));
        };
        const choices = [
          {cmd:'contract-intake',cell:'COUNT-A',version:current,security4:'none'},
          {cmd:'contract-intake',cell:'COUNT-B',version:current,security4:'none'},
          {cmd:'cell-move',cell:'FAR',from:next,to:current,reason:'unblock supply'},
        ];
        let calls = 0; const grades: string[] = [], cards: string[] = [];
        const env = { stateRoot: root, card };
        const live = liveRightsTurnDeps(env);
        const deps: RightsTurnDeps = {
          ...live, ports: { ...live.ports, eln(argv) {
            const r = spawnElanousSync(['--config-dir', root, ...argv], { stateDir: root, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, ELANOUS_TRACK: card.address } });
            const out = `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`;
            if (r.status !== 0) errors.push(`real CLI ${argv.join(' ')} failed (${r.status}): ${out.replace(/\s+/g, ' ').slice(-1000)}`);
            if (argv[2] === 'contract-intake' && r.status === 0 && !JSON.parse(String(r.stdout)).applied?.includes(argv[argv.indexOf('--cell') + 1])) return { ok: false, out: 'Contract was not applied' };
            return { ok: r.status === 0, out };
          } }, spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref),
          measure: key => key === 'readyCells' ? 1 : 60, tabLive: () => false,
          boards: () => ({ current, next }), readyOn: v => v === next ? [{ id:'FAR',priority:'P0' }] : [],
          situation: () => '', context: () => null,
          llm: grade => { grades.push(grade ?? ''); return { async complete() { calls++; return {text: JSON.stringify({commands:choices}),model:'scene'}; } }; },
          post: (_key,to) => { cards.push(to); return 1; },
        };
        const tick = async (at: Date) => { snapshot(at); return tickAgent(card, createRightsTurnBody(env, deps), { memory:fileAgentMemory(root,'brd','OP'), post:()=>1, beat(){}, llm:null }, at); };
        const first = await tick(now);
        check('C1 real tick KPI', [0.2, false], [first.kpi, first.kpiOk]);
        check('C1 real tick brain grade', ['brain-high'], grades);
        check('U1 real tick action', ['rights-turn:supply:breach'], first.acted);
        check('U1 real tick failures', [], first.failed);
        const items = board.list(current).items;
        check('U1 COUNT-A contract security4', 'none', items.find(x => x.id === 'COUNT-A')?.contract?.core[0]?.security4);
        check('U1 COUNT-B contract security4', 'none', items.find(x => x.id === 'COUNT-B')?.contract?.core[0]?.security4);
        check('U1 COUNT-C remains uncontracted', false, !!items.find(x => x.id === 'COUNT-C')?.contract);
        check('U1 FAR moved to current board', true, items.some(x => x.id === 'FAR'));
        check('U1 FAR removed from next board', false, board.list(next).items.some(x => x.id === 'FAR'));
        await tick(new Date(now.getTime() + 5 * 60_000));
        const state = JSON.parse(readFileSync(join(root, 'loop-agents/brd/rights-turn.json'), 'utf8'));
        check('U1 next tick judged supply', 0.2, state.effect?.after);
        check('U1 next tick no extra brain', 1, calls);
      } finally {
        if (prevDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevDir;
        if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
        if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        if (prevConfigEnv === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = prevConfigEnv;
        if (prevConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(prevConfig, prevConfigSource);
      }
    });
    return errors.length ? simWorldFailure(errors.join('\u2028'), 'BRD supply repair') : { ok: true };
  },
}];
