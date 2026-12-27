// REPAIR-LANE-HANDS-THE-HEAD (CEO 12-23 «most of the work on spots»). S: the repair lane merges main into a refused pull request on a spot.
// C: a spot has no GitHub login and its copy of the repository holds main only, as it was hours ago (2 h and 5 h on 12-23): 27 pull requests
// ended in «couldn't find remote ref». A: HQ sends the commits of the pull request and what main got since, the spot merges, HQ fetches the
// result and pushes it: never forced, only when the pull request is open and its branch is still at the head that was sent.
// Observation: the repair ledger row says «handed over by HQ» and the host. Decision: the answer of git on both sides. Recovery: nothing
// is pushed when a step fails, and the next tick starts again from the head the pull request has then.
import { spawnSync } from 'node:child_process';
import type { FleetConductorPolicy } from '../kit/fleet-conductor/index.js';
import { gitIn, liveRepairFacts } from '../kit/fleet-conductor/light-repair.js';
import { repairCheckout, repairDoneRef, type RepairHand } from '../kit/smart-merge/repair-lane.js';
import { exportListRefusal } from '../kit/smart-merge/export-list-refs.js';

/** The main HQ sent last stays on the host under this name, so the next pull request costs only what is new. */
const SENT_MAIN = 'refs/heads/repair-main';

export function liveRepairHand(o: {
  repo: string; dir: string; policy: FleetConductorPolicy; on: RepairHand['on'];
  stillOpen: (t: { pr: number; head: string; branch: string }) => boolean;
  /** The checkout of a host, for its own shell and for git here. */
  at?: (host: string) => string;
}): RepairHand {
  const { ship } = o.policy, git = gitIn(o.policy, o.repo);
  const to = repairCheckout.sent(o.dir), there = o.at ?? (() => to.shell), url = o.at ?? to.url;
  return {
    on: o.on,
    give(host, t) {
      if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^[a-f0-9]{40}$/.test(t.head)) return { ok: false, head: true, detail: 'unsafe host or head' };
      if (!liveRepairFacts(t, o.policy, o.repo)) return { ok: false, head: true, detail: `HQ cannot read #${t.pr} at ${t.head.slice(0, 12)}` };
      const main = git('rev-parse', 'refs/fleet-repair/main').out, most = ship.repairSeedMaxBytes;
      const size = (...revs: string[]) => { const r = git('rev-list', '--objects', '--disk-usage', ...revs); return r.ok ? Number(r.out) : Infinity; };
      const own = size(t.head, `^${main}`);
      if (!(own <= most)) return { ok: false, head: true, detail: `the commits of #${t.pr} are ${own} bytes, over ${most}` }; // no host's fault
      const asked = spawnSync('sh', ['-c', `${ship.gitSsh} "$0" "$1"`, host, `git -C ${there(host)} for-each-ref --format='%(objectname)' ${SENT_MAIN} refs/remotes/origin/main`], { encoding: 'utf8', timeout: ship.timeoutSec * 1000 });
      const has = String(asked.stdout ?? '').split('\n').filter(x => /^[a-f0-9]{40}$/.test(x) && git('cat-file', '-e', `${x}^{commit}`).ok);
      if (asked.status !== 0 || !has.length) return { ok: false, detail: 'the host has no main HQ knows' };
      const bytes = size(main, t.head, ...has.map(x => `^${x}`));
      if (!(bytes <= most)) return { ok: false, detail: `the host would need ${bytes} bytes, over ${most}` };
      // The name of the head stays until the result is taken; the names are on our own host, never on GitHub.
      const sent = git('push', '-q', url(host), `+${main}:${SENT_MAIN}`, `+${t.head}:${repairDoneRef(t.head)}`);
      return sent.ok ? { ok: true, main } : { ok: false, detail: `the head did not arrive: ${sent.why}` };
    },
    take(host, t, newHead, main) {
      const from = repairDoneRef(t.head), no = (detail: string) => ({ ok: false as const, detail: `${detail} — nothing pushed` });
      const got = git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', url(host), `+${from}:${from}`);
      if (!got.ok) return no(`HQ could not fetch the repair: ${got.why}`);
      const tip = git('rev-parse', from).out;
      git('update-ref', '-d', from);
      git('push', '-q', url(host), `:${from}`);
      if (tip !== newHead.toLowerCase()) return no(`the host answered ${newHead.slice(0, 12)} and left ${tip.slice(0, 12)}`);
      if (!git('merge-base', '--is-ancestor', t.head, tip).ok) return no('the repair does not contain the head HQ sent');
      const base = git('merge-base', t.head, main);
      if (!base.ok) return no('export-list merge-base unreadable');
      const card = exportListRefusal(args => { const r = git(...args); return { status: r.ok ? 0 : 1, stdout: r.out, stderr: r.why ?? '' }; }, base.out, t.head, main, tip);
      if (card) return no(card);
      if (!o.stillOpen(t)) return no(`#${t.pr} is closed`);
      const now = git('ls-remote', ship.remote, `refs/heads/${t.branch}`);
      if (!now.ok || now.out.split(/\s/)[0] !== t.head) return no(now.ok ? 'the branch moved' : `ls-remote failed: ${now.why}`);
      const sent = git('push', '-q', ship.remote, `${tip}:refs/heads/${t.branch}`);
      return sent.ok ? { ok: true } : no(`push refused: ${sent.why}`);
    },
  };
}
