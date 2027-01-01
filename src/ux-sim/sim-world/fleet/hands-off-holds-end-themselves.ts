import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld, ORG_SPLIT } from '../../land-graph-world.js';
import { appendLedger, readHolds, setHold, tickLand } from '../../../land-graph/land-graph.js';
import { createHash } from 'node:crypto';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-HOLDS-END-THEMSELVES',
  title: 'PR holds end on their conditions and ask their owner when missing',
  async run(ctx) {
    const w = new LandWorld(ctx.seed);
    const originalRoot = w.stateRoot;
    w.stateRoot = join(ctx.universeRoot, 'land');
    mkdirSync(w.stateRoot, { recursive: true });
    w.orgPath = join(w.stateRoot, 'federation.yaml');
    w.setOrg(ORG_SPLIT);
    const store = new MsgStore(join(ctx.universeRoot, 'mail.sqlite'));
    try {
      const at = new Date('2026-12-23T06:50:00.000Z');
      w.clock = at.getTime();
      for (const number of [201, 202, 203, 204, 205, 206, 208, 209]) w.add({ number });
      setHold(w.stateRoot, 202, 'wait for predecessor', 'OP', at, [{ kind: 'after', pr: 201 }]);
      setHold(w.stateRoot, 206, 'director waits for predecessor', 'DIRECTOR', at, [{ kind: 'after', pr: 201 }]);
      setHold(w.stateRoot, 203, 'needs a condition', 'OP', at);
      setHold(w.stateRoot, 204, 'security finding', 'OP', at, [{ kind: 'until', at: '2026-12-23T07:00:00.000Z' }]);
      setHold(w.stateRoot, 205, 'money approval', 'OP', at, [{ kind: 'until', at: '2026-12-23T07:00:00.000Z' }]);
      setHold(w.stateRoot, 208, 'temporary maintenance', 'JUD', at, [{ kind: 'until', at: '2026-12-23T07:00:00.000Z' }]);
      setHold(w.stateRoot, 209, 'scheduled maintenance', 'JUD', at, [{ kind: 'until', at: '2026-12-23T07:00:00.000Z' }]);
      const deps = () => ({ ...w.deps(), postOnce: (to: string, body: string, key: string) => {
        store.appendWithProvenance({ from: 'land-graph', to, kind: 'request', intent: 'request', needsAck: true, body }, key);
      } });
      const first = await tickLand(deps());
      if (!readHolds(w.stateRoot)['209'] || w.merges.has(209) || !first.holdChecks?.some(c => c.pr === 209 && c.status === 'kept'))
        return { ok: false, diff: `ordinary timed hold not kept on first tick: ${JSON.stringify(first.holdChecks)}` };
      const second = await tickLand(deps());
      if (!readHolds(w.stateRoot)['209'] || w.merges.has(209) || !second.holdChecks?.some(c => c.pr === 209 && c.status === 'kept'))
        return { ok: false, diff: `ordinary timed hold not kept on second tick: ${JSON.stringify(second.holdChecks)}` };
      store.flushOpDigestIfDue({ force: true });
      const messages = store.list('OP').filter(m => m.body.includes('PR #203 is held'));
      if (messages.length !== 1 || !first.holdChecks?.some(c => c.pr === 203 && c.why.includes('release condition missing')) || !second.holdChecks?.some(c => c.pr === 203 && c.why.includes('release condition missing')) || !readHolds(w.stateRoot)['203'])
        return { ok: false, diff: `missing-condition request/list: ${messages.length} ${JSON.stringify(second.holdChecks)}` };
      // A new owner with a replacement hold at the same timestamp still needs their own request.
      setHold(w.stateRoot, 203, 'replacement needs a condition', 'JUD', at);
      await tickLand(deps());
      await tickLand(deps());
      const replacementRequests = store.list('JUD').filter(m => m.body.includes('PR #203 is held'));
      if (replacementRequests.length !== 1 || readHolds(w.stateRoot)['203']?.by !== 'JUD')
        return { ok: false, diff: `replacement owner request: ${replacementRequests.length}` };
      if (!w.merges.has(201) || !w.merges.has(202) || readHolds(w.stateRoot)['202'])
        return { ok: false, diff: `conditional release failed: ${JSON.stringify(second.holdChecks)}` };
      if (readHolds(w.stateRoot)['206'] || !second.holdChecks?.some(c => c.pr === 206 && c.status === 'released'))
        return { ok: false, diff: `DIRECTOR condition did not release: ${JSON.stringify(second.holdChecks)}` };
      // A release intent written before a crash must not clear a different hold with the same timestamp.
      w.add({ number: 207 }); // still open: the hold of a pull request that landed ends by itself
      setHold(w.stateRoot, 207, 'old condition', 'OP', at, [{ kind: 'after', pr: 201 }]);
      const oldHold = readHolds(w.stateRoot)['207']!;
      const holdFingerprint = createHash('sha256').update(JSON.stringify(oldHold)).digest('hex');
      appendLedger(w.stateRoot, { at: at.toISOString(), pr: 207, head: w.prs.get(207)!.head, mode: 'live', event: 'hold.release-intent', why: oldHold.reason, holdAt: oldHold.at, holdFingerprint });
      setHold(w.stateRoot, 207, 'replacement not yet satisfied', 'OP', at, [{ kind: 'after', pr: 999 }]);
      const recovered = await tickLand(deps());
      if (readHolds(w.stateRoot)['207']?.reason !== 'replacement not yet satisfied' || !recovered.holdChecks?.some(c => c.pr === 207 && c.status === 'replaced'))
        return { ok: false, diff: `recovery cleared replacement: ${JSON.stringify(recovered.holdChecks)}` };
      // The prior closed intent shares a timestamp, but cannot close a different intent after a later crash.
      const replacement = readHolds(w.stateRoot)['207']!;
      const replacementFingerprint = createHash('sha256').update(JSON.stringify(replacement)).digest('hex');
      appendLedger(w.stateRoot, { at: at.toISOString(), pr: 207, head: w.prs.get(207)!.head, mode: 'live', event: 'hold.release-intent', why: replacement.reason, holdAt: replacement.at, holdFingerprint: replacementFingerprint });
      const recoveredAgain = await tickLand(deps());
      if (readHolds(w.stateRoot)['207'] || !recoveredAgain.holdChecks?.some(c => c.pr === 207 && c.status === 'released'))
        return { ok: false, diff: `second intent not recovered: ${JSON.stringify(recoveredAgain.holdChecks)}` };
      if (!readHolds(w.stateRoot)['209'] || w.merges.has(209))
        return { ok: false, diff: 'ordinary timed hold released before its end' };
      w.clock = Date.parse('2026-12-23T07:00:00.000Z');
      const expired = await tickLand(deps());
      if (!readHolds(w.stateRoot)['204'] || !readHolds(w.stateRoot)['205'] || w.merges.has(204) || w.merges.has(205))
        return { ok: false, diff: 'security or money hold released solely by time' };
      if (readHolds(w.stateRoot)['208'] || !expired.holdChecks?.some(c => c.pr === 208 && c.status === 'released') || !w.merges.has(208))
        return { ok: false, diff: `expired maintenance did not release and progress: ${JSON.stringify(expired.holdChecks)}` };
      if (readHolds(w.stateRoot)['209'] || !expired.holdChecks?.some(c => c.pr === 209 && c.status === 'released') || !w.merges.has(209))
        return { ok: false, diff: `expired ordinary timed hold did not release and progress: ${JSON.stringify(expired.holdChecks)}` };
      await tickLand(deps());
      if (store.list('JUD').some(m => m.body.includes('PR #208 is held')))
        return { ok: false, diff: 'maintenance incorrectly requested another condition' };
      setHold(w.stateRoot, 203, 'condition supplied', 'OP', new Date(w.clock), [{ kind: 'after', pr: 201 }]);
      const last = await tickLand(deps());
      if (readHolds(w.stateRoot)['203'] || !last.holdChecks?.some(c => c.pr === 203 && c.status === 'released') || store.list('OP').filter(m => m.body.includes('PR #203 is held')).length !== 1)
        return { ok: false, diff: `supplied condition did not release: ${JSON.stringify(last.holdChecks)}` };
      // An ordinary timed hold needs no maintenance label; a money-path hold still cannot expire by time.
      w.add({ number: 210 });
      w.add({ number: 211, files: ['src/billing/price.ts'] });
      const read = { 212: '0.4.29; DIRECTOR reads it; real picture first', 213: '가입 화면 · DIRECTOR 가 읽은 뒤 풉니다' };
      for (const number of Object.keys(read).map(Number)) w.add({ number });
      const deadline = '2026-12-23T08:00:00.000Z';
      setHold(w.stateRoot, 210, 'waiting for launch window', 'JUD', new Date(w.clock), [{ kind: 'until', at: deadline }]);
      setHold(w.stateRoot, 211, 'scheduled maintenance', 'JUD', new Date(w.clock), [{ kind: 'until', at: deadline }]);
      for (const [number, reason] of Object.entries(read)) setHold(w.stateRoot, Number(number), reason, 'JUD', new Date(w.clock), [{ kind: 'until', at: deadline }]);
      await tickLand(deps());
      if (!readHolds(w.stateRoot)['210'] || w.merges.has(210))
        return { ok: false, diff: 'expected ordinary timed hold retained before deadline; observed release' };
      w.clock = Date.parse(deadline);
      const timed = await tickLand(deps());
      if (readHolds(w.stateRoot)['210'] || !timed.holdChecks?.some(c => c.pr === 210 && c.status === 'released'))
        return { ok: false, diff: `expected ordinary timed hold released at deadline; observed hold=${JSON.stringify(readHolds(w.stateRoot)['210'])}, checks=${JSON.stringify(timed.holdChecks)}` };
      if (!readHolds(w.stateRoot)['211'] || w.merges.has(211))
        return { ok: false, diff: 'expected money-path hold retained at deadline; observed release or merge' };
      for (const number of Object.keys(read)) if (!readHolds(w.stateRoot)[number] || w.merges.has(Number(number)) || store.list('JUD').filter(m => m.body.includes(`PR #${number} is held`)).length !== 1)
        return { ok: false, diff: `expected the hold that waits for a reader (#${number}) to stay past its time with one question to its owner; observed ${JSON.stringify(timed.holdChecks)}` };
      if (store.list('JUD').some(m => m.body.includes('PR #210 is held')))
        return { ok: false, diff: 'expected no condition request for ordinary timed hold; observed request' };
      ctx.recorder.event('hold-lifecycle', { predecessor: 201, released: [202, 203], requested: messages.length, retained: [204, 205] });
      return { ok: true };
    } finally {
      store.close();
      w.dispose();
      rmSync(originalRoot, { recursive: true, force: true });
    }
  },
}];
