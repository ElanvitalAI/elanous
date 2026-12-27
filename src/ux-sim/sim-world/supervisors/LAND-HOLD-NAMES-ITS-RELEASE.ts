import { writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { landReadDeps, registerLandCommands } from '../../../cli/land-graph-cli.js';
import {
  appendLedger, holdsPath, readHolds, setHold, tickLand,
  type LandDeps, type PrInfo, type TickResult,
} from '../../../land-graph/land-graph.js';
import type { ReviewAdmission } from '../../../land-graph/review-hold.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-HOLD-NAMES-ITS-RELEASE',
  title: 'A land hold names its release conditions; the land tick ends it only when all are met and keeps unreadable or unconditional holds',
  async run(ctx) {
    const w = new LandWorld(ctx.seed);
    try {
      const T0 = Date.parse('2026-12-23T06:50:00Z');
      w.clock = T0;
      const untilIso = new Date(T0 + 10 * 60_000).toISOString(); // 07:00Z

      // Wire reviewHold on top of LandWorld deps (simulating real review admission per PR@head)
      const reviewState = new Map<number, (pr: PrInfo) => ReviewAdmission>();
      let reviewThrows = false;
      // The live readers of a PR that is neither open nor on main: only the GitHub answer is replaced
      const asked: string[] = [];
      const live = landReadDeps({ root: null, slug: 'sim/land' }, w.stateRoot, w.stateRoot, {}, ((args: string[]) => ({ number: Number(args[2]), state: (asked.push(args[2]!), args[2] === '112') ? 'CLOSED' : 'OPEN' })) as never);
      let breakLanded = false; let during: (() => void) | null = null;
      const makeDeps = (): LandDeps => ({
        ...w.deps(),
        prNow: async n => n === 112 ? null : w.deps().prNow(n),
        closedPr: live.closedPr,
        landedOnMain: n => { if (breakLanded && n === 999) throw new Error('main index broken'); if (n === 998) { during?.(); during = null; } return n === 998; },
        landedPr: async (n) => {
          const p = w.prs.get(n);
          return p?.state === 'MERGED' ? { ...p, state: p.state, files: [...p.files] } as PrInfo : null;
        },
        reviewHold: (pr) => {
          if (reviewThrows && pr.number === 108) throw new Error('review ledger corrupt');
          const fn = reviewState.get(pr.number);
          return fn ? fn(pr) : { admit: true, via: 'not-required', why: 'review not required' };
        },
      });
      const tick = async (): Promise<TickResult> => {
        const res = await tickLand(makeDeps());
        w.clock += 2 * 60_000;
        return res;
      };

      // Real CLI entrance: `eln land hold` with typed condition options
      const cli = new Command();
      cli.exitOverride();
      registerLandCommands(cli, makeDeps);
      const runCli = async (verb: 'hold' | 'unhold', args: string[], seat = 'OP'): Promise<string> => {
        const out: string[] = []; const { log, error } = console; const track = process.env.ELANOUS_TRACK; const code = process.exitCode;
        console.log = console.error = (...a: unknown[]) => { out.push(a.join(' ')); };
        process.env.ELANOUS_TRACK = seat;
        try { await cli.parseAsync(['node', 'eln', 'land', verb, ...args]); } catch (e) { out.push(String(e)); } finally {
          console.log = log; console.error = error; process.exitCode = code ?? 0;
          if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
        }
        return out.join('\n');
      };
      const runHoldCli = (args: string[]) => runCli('hold', args);

      for (const number of [101, 102]) w.add({ number });
      const pr103 = w.add({ number: 103 });
      const old104 = '00000104' + 'a'.repeat(32);
      const pr104 = w.add({ number: 104, head: old104, receiptHead: old104 });
      for (const number of [105, 106, 107, 108, 111]) w.add({ number });
      w.add({ number: 112, state: 'CLOSED' });
      w.add({ number: 109 }); // old record without conditions
      for (const number of [114, 115]) w.add({ number });
      await runHoldCli(['114', '--reason', 'security review pending', '--by', 'OP', '--until', untilIso]);
      await runHoldCli(['115', '--reason', 'money approval pending', '--by', 'OP', '--until', untilIso]);

      // 1. #102 held after #101 via CLI
      await runHoldCli(['102', '--reason', 'after #101 lands', '--by', 'OP', '--after', '101']);
      // 2. #103 held with TWO conditions: review AND time >= 07:00Z
      await runHoldCli(['103', '--reason', 'review and 07:00Z', '--by', 'OP', '--until-review', '--until', untilIso]);
      // 3. #104 held until new head
      await runHoldCli(['104', '--reason', 'wait for new head', '--by', 'OP', '--until-new-head', old104.slice(0, 12)]);
      // a value that is not a commit id is refused, so it can never read as «the head moved»
      await runHoldCli(['101', '--reason', 'typo', '--by', 'OP', '--until-new-head', 'not-a-sha']);
      if (readHolds(w.stateRoot)['101']) return fail('a hold with a wrong commit id was written', JSON.stringify(readHolds(w.stateRoot)['101']));
      // 4. An unconditional DIRECTOR hold remains until DIRECTOR manually clears it.
      await runHoldCli(['105', '--reason', 'director freeze', '--by', 'DIRECTOR']);
      // 5. #106 held with NO conditions
      await runHoldCli(['106', '--reason', 'manual pause', '--by', 'OP']);
      // 6. #107 held after #999 (unreadable PR)
      await runHoldCli(['107', '--reason', 'after #999', '--by', 'OP', '--after', '999']);
      // #111 held after #112, which was closed without landing
      await runHoldCli(['111', '--reason', 'after #112', '--by', 'OP', '--after', '112']);
      // 7. #108 held until review (review gate will throw -> unreadable)
      await runHoldCli(['108', '--reason', 'wait review', '--by', 'OP', '--until-review']);
      // 8. #109 legacy hold record without `conditions` property
      const rawHolds = readHolds(w.stateRoot);
      rawHolds['109'] = { reason: 'legacy hold', by: 'OP', at: new Date(T0).toISOString() };
      writeFileSync(holdsPath(w.stateRoot), JSON.stringify(rawHolds, null, 2));

      // #103 has an older-head review or review-fail initially -> must NOT satisfy --until-review
      reviewState.set(103, () => ({ admit: false, cls: 'review-fail', why: '1 core finding on current head' }));
      reviewThrows = true;

      // Tick 1 (T0): #101 lands; #102..#109 stay held
      const t1 = await tick();
      if (!w.merges.has(101)) return fail('#101 did not land in tick 1', JSON.stringify(t1.decisions));
      for (const n of [102, 103, 104, 105, 106, 107, 108, 109]) {
        if (w.merges.has(n)) return fail(`#${n} landed while held in tick 1`, JSON.stringify(t1.decisions));
      }
      // E1: unreadable #107 and #108 kept hold and showed why
      const d107 = t1.decisions.find(d => d.pr === 107);
      const d108 = t1.decisions.find(d => d.pr === 108);
      const d111 = t1.decisions.find(d => d.pr === 111);
      if (w.merges.has(111) || !d111?.why.includes('closed without landing')) return fail('#111 did not say that its hold cannot end by itself', JSON.stringify(d111));
      if (!d107?.why.includes('unreadable') || !d108?.why.includes('unreadable')) {
        return fail('unreadable hold did not show why', JSON.stringify({ d107, d108, checks: t1.holdChecks }));
      }

      // Tick 2 (T0 + 2m): #102 auto-released (after #101) and lands without command!
      // Also #103 review clears on current head, BUT time is T0+2m < 07:00Z -> #103 MUST STAY HELD!
      reviewState.set(103, (p) => p.head === pr103.head
        ? { admit: true, via: 'clear', why: 'review PASS by JUD on this head' }
        : { admit: false, cls: 'review-required', why: 'older head' });
      const t2 = await tick();
      if (!w.merges.has(102)) return fail('#102 did not land after #101 landed', JSON.stringify({ checks: t2.holdChecks, d: t2.decisions.find(x => x.pr === 102) }));
      const rel102 = w.ledger().filter(r => r.pr === 102 && r.event === 'hold.released');
      if (rel102.length !== 1 || !rel102[0]!.why?.includes('after #101 lands')) {
        return fail('#102 missing single hold.released ledger event with reason', JSON.stringify(rel102));
      }
      if (w.merges.has(103) || !readHolds(w.stateRoot)['103']) {
        return fail('#103 released early when only review (not time) was met', JSON.stringify({ merges: [...w.merges.keys()], hold103: readHolds(w.stateRoot)['103'] }));
      }

      // Move #104 to a new head
      const new104 = '00000104' + 'b'.repeat(32);
      pr104.head = new104;
      pr104.receiptHead = new104;

      // Advance clock to 07:00Z -> now #103 (review + time) AND #104 (new-head) are both met!
      w.clock = T0 + 10 * 60_000;
      const t3 = await tick();
      if (!w.merges.has(103) || !w.merges.has(104)) return fail('#103 or #104 did not land when all conditions became met', JSON.stringify({ merges: [...w.merges.keys()], checks: t3.holdChecks }));
      if (!readHolds(w.stateRoot)['114'] || !readHolds(w.stateRoot)['115']) return fail('security or money hold released by time alone', JSON.stringify(t3.holdChecks));

      // DIRECTOR hold (#105), unconditional hold (#106), unreadable holds (#107, #108), and legacy hold (#109) MUST still be held!
      for (const n of [105, 106, 107, 108, 109]) {
        if (w.merges.has(n) || !readHolds(w.stateRoot)[String(n)]) {
          return fail(`#${n} should still be held`, JSON.stringify(readHolds(w.stateRoot)));
        }
      }

      // A plan, shadow or synthetic tick changes neither the holds nor the ledger, although #113's condition is met
      w.add({ number: 113 });
      await runHoldCli(['113', '--reason', 'after #998', '--by', 'OP', '--after', '998']);
      for (const over of [{ mode: 'shadow' as const }, { synthetic: true }, { dry: true }]) {
        const t = await tickLand({ ...makeDeps(), ...over });
        if (!readHolds(w.stateRoot)['113'] || w.ledger().some(r => r.pr === 113 && r.event.startsWith('hold.'))) return fail('a tick that is not live ended a hold', JSON.stringify({ over, checks: t.holdChecks }));
      }
      // Another seat sets a new hold while the conditions of the old one are read: the new hold stays and nothing is called released
      during = () => { setHold(w.stateRoot, 113, 'stop, new finding', 'JUD', new Date(w.clock)); };
      breakLanded = true; // one unreadable main index stops neither the tick nor the other holds
      const t113 = await tick();
      breakLanded = false;
      if (w.merges.has(113) || readHolds(w.stateRoot)['113']?.by !== 'JUD' || w.ledger().some(r => r.pr === 113 && r.event === 'hold.released')
        || !t113.decisions.find(x => x.pr === 113)?.why.includes('stop, new finding')
        || !t113.holdChecks?.some(c => c.pr === 113 && c.status === 'replaced')) return fail('a replaced hold was lost or called released', JSON.stringify([t113.holdChecks, t113.decisions.find(x => x.pr === 113)]));
      if (!t113.holdChecks?.some(c => c.pr === 107 && c.status === 'unreadable' && c.why.includes('main index broken'))) return fail('an exception did not become an unreadable hold', JSON.stringify(t113.holdChecks));
      await tick();
      if (w.merges.has(113)) return fail('#113 landed over the new hold', JSON.stringify(readHolds(w.stateRoot)['113']));

      // Self-check 1: crash recovery — simulate crash after `hold.release-intent` before `clearHold`
      const pr110 = w.add({ number: 110 });
      const at110 = new Date(T0).toISOString();
      setHold(w.stateRoot, 110, 'after #101 crash test', 'OP', new Date(T0), [{ kind: 'after', pr: 101 }]);
      appendLedger(w.stateRoot, { at: at110, pr: 110, head: pr110.head, mode: 'live', event: 'hold.release-intent', why: 'after #101 crash test', holdAt: at110 });
      await tick();
      await tick();
      const rel110 = w.ledger().filter(r => r.pr === 110 && r.event === 'hold.released');
      if (rel110.length !== 1 || !w.merges.has(110)) {
        return fail('crash recovery either lost or duplicated hold.released', JSON.stringify({ rel110, merged: w.merges.has(110) }));
      }

      // Another seat neither ends nor replaces the DIRECTOR hold; DIRECTOR does, and a plain hold ends as before
      const refused = [await runCli('unhold', ['105']), await runCli('hold', ['105', '--reason', 'mine', '--by', 'OP', '--after', '101'])];
      if (readHolds(w.stateRoot)['105']?.by !== 'DIRECTOR' || !refused.every(r => r.includes('DIRECTOR'))) return fail('another seat touched the DIRECTOR hold', JSON.stringify(refused));
      await runCli('unhold', ['105'], 'DIRECTOR');
      await runCli('unhold', ['106']);
      if (readHolds(w.stateRoot)['105'] || readHolds(w.stateRoot)['106']) {
        return fail('unhold did not clear DIRECTOR/unconditional hold', JSON.stringify(readHolds(w.stateRoot)));
      }

      if (asked.filter(n => n === '112').length !== 1) return fail('the closed PR was asked again on every tick', JSON.stringify(asked));

      ctx.recorder.event('land-hold-names-its-release', { merged: [...w.merges.keys()], remainingHolds: Object.keys(readHolds(w.stateRoot)), rel102: rel102[0]!.why });
      return { ok: true };
    } finally {
      w.dispose();
    }
  },
}];
