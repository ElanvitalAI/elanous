// 12-22: twelve old rail failures muted every new fault of the same detector for days. A detector over its limit still opens a kind of
// fault it does not hold; more of a kind it holds is folded, counted per kind, with the newest key on the row.
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-FLOOD-NEVER-MUTES-NEW-KIND',
  title: 'Twelve old faults of one kind do not mute a new kind from the same detector',
  async run({ universeRoot }) {
    const { policy } = loadIncidentPolicy();
    const io: IncidentIo = { stateRoot: universeRoot, policy: policy! };
    const by = 'graph:rail'; const t0 = Date.parse('2026-12-22T00:00:00.000Z');
    const see = (key: string, min: number, from = by) => raise(io, { key, owner: 'RELEASE-ROCKET', detail: `saw ${key}`, by: from }, new Date(t0 + min * 60_000)).outcome;
    const open = () => readIncidents(io).filter(i => i.state !== 'resolved');
    for (let i = 0; i < 12; i++) {
      const key = `rail-failed:2026-12-${10 + i}`;
      see(key, i);
      see(key, i + 0.1);
    }
    const again = Array.from({ length: 100 }, (_, i) => see(`rail-failed:run-${i}`, 20 + i / 10));
    if (again.some(o => o !== 'flooded')) return simWorldFailure(`more of a kind already held must fold: ${again.join(',')}`);
    if (see('disk-full:mshq', 40) !== 'opened') return simWorldFailure('a new kind of fault was folded away');
    const fresh = open().find(i => i.key === 'disk-full:mshq');
    if (fresh?.owner !== 'RELEASE-ROCKET') return simWorldFailure(`the new kind must reach its own owner: ${fresh?.owner}`);
    if (see('disk-full:msb1', 41) !== 'flooded') return simWorldFailure('the second of the new kind folds');
    const roll = open().find(i => i.key === `flood:${by}`)!;
    if (JSON.stringify(roll.meta.folded?.kinds) !== '{"rail-failed":100,"disk-full":1}' || roll.meta.folded?.newest !== 'disk-full:msb1'
      || !roll.meta.detail.includes('rail-failed 100') || !roll.meta.detail.includes('disk-full:msb1') || roll.meta.count !== 101)
      return simWorldFailure(`the roll-up must show the folded count per kind and the newest: ${JSON.stringify(roll.meta)}`);
    // a detector that invents a new kind every time is still bounded once its recent reobservations cross the flood threshold
    for (let i = 0; i < 12; i++) {
      const key = `wild-baseline-${'abcdefghijkl'[i]}`;
      see(key, 45, 'WILD');
      see(key, 45.1, 'WILD');
    }
    const word = (i: number) => `k${'abcdefghij'[Math.floor(i / 100)]}${'abcdefghij'[Math.floor(i / 10) % 10]}${'abcdefghij'[i % 10]}`;
    const emptyWild = Array.from({ length: 300 }, (_, i) => see(`empty${word(i)}`, 50, 'WILD-EMPTY'));
    if (emptyWild.filter(o => o === 'opened').length !== 24) return simWorldFailure(`an initially empty inventing detector opened ${emptyWild.filter(o => o === 'opened').length}, limit 24`);
    const wild = Array.from({ length: 300 }, (_, i) => see(word(i), 50, 'WILD'));
    if (wild.filter(o => o === 'opened').length !== 12) return simWorldFailure(`an inventing detector opened ${wild.filter(o => o === 'opened').length}, 24 total kinds including 12 baseline kinds`);
    // closing the roll-up starts its count again
    resolve(io, `flood:${by}`, { by: 'OP', why: 'test' }, new Date(t0 + 60 * 60_000));
    see('rail-failed:later', 61);
    const next = open().find(i => i.key === `flood:${by}`)!.meta.folded;
    return JSON.stringify(next?.kinds) === '{"rail-failed":1}' ? { ok: true } : simWorldFailure(`a new roll-up starts from one: ${JSON.stringify(next)}`);
  },
}];
