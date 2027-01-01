// ONE-FLEET-PR-BOOK — pull-request bookkeeping outside the ledger turn.
// Questions to GitHub, git and servers are asked before the turn; the turn decides and writes from those kept answers;
// acts on GitHub/git are performed outside the turn, and a short follow-up turn records that they were done.
import { dirname } from 'node:path';
import { harvestFunnel } from './harvest-funnel.js';
import {
  continuedPr, registerFleetPrs, sweepProposals, proposalComment, headMovedComment,
  type ProposalSweepPorts,
} from './foreign-pr.js';
import type { EndedParent, ProposalPr } from './proposal-snapshot.js';
import {
  event, postProposalComment, readLedger, reclaimUnreadPrs, recordFunnel,
  reportForeignHeadMoved, saveLedger, UNREAD_PR,
  type ConductorDeps, type ConductorPorts,
} from './graph-nodes.js';
import { childResultOf, repairPrOf } from './index.js';
import { goalSuccessors, noteContinues } from '../../land-graph/inherited-hold.js';
import { measureRefused, reclaimRefused } from './real-size.js';
import { withTurn } from './turn.js';

type Out = Record<string, unknown> & { outcome: string };
type PrViewResult = ReturnType<ConductorPorts['prView']>;
type GitResult = { status: number | null; stdout: string; stderr?: string };

interface PrBookCache {
  snapshot: readonly ProposalPr[] | null | undefined;
  prViews: Map<number, PrViewResult>;
  prViewFaults: Map<number, string | null>;
  lastPr: number | null;
  prComments: Map<number, readonly string[] | null>;
  endedParents: Map<number, EndedParent> | undefined;
  held: Map<number, string | null>;
  ownerBusy: Map<string, boolean | null>;
  sealedGreen: Map<string, boolean>;
  hqLaneText: string | null | undefined;
  gitReads: Map<string, GitResult>;
  mergedOnMain: Map<number, boolean>;
  sizes: ReturnType<typeof measureRefused>;
}

interface DoneActs { ok: Map<string, boolean>; pushes: Map<string, GitResult>; }

type Act =
  | { kind: 'prComment' | 'retargetProposal' | 'describeProposal'; pr: number; arg: string; key: string }
  | { kind: 'closeProposal' | 'reopenProposal' | 'prReady'; pr: number; key: string }
  | { kind: 'deltaReview'; pr: number; head: string; since?: string; key: string }
  | { kind: 'alertOversize'; pr: number; head: string; message: string; key: string }
  | { kind: 'gitPush'; args: string[]; expected: string; key: string; ref?: string; remote?: string };

const gitKey = (args: readonly string[]): string => JSON.stringify(args);
const maybeAsync = async <T>(fn: () => T | Promise<T>): Promise<T> => await fn();
const ask = async <T>(fn: () => T | Promise<T>, fallback: T): Promise<T> => {
  try { return await fn(); } catch { return fallback; }
};

async function mapLimited<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
  }));
}

/** Ask all GitHub/git/server questions before taking the ledger turn. */
async function askBeforeTurn(d: ConductorDeps): Promise<PrBookCache> {
  const l = readLedger(d), p = d.policy.foreignPr;
  const cache: PrBookCache = {
    snapshot: undefined, prViews: new Map(), prViewFaults: new Map(), lastPr: null,
    prComments: new Map(), endedParents: undefined, held: new Map(),
    ownerBusy: new Map(), sealedGreen: new Map(), hqLaneText: undefined,
    gitReads: new Map(), mergedOnMain: new Map(), sizes: new Map(),
  };
  const needViews = new Set<number>(), needComments = new Set<number>();

  for (const b of Object.values(l.batches)) {
    for (const prop of Object.values(b.proposals ?? {})) {
      if (prop.proposalPr && !l.proposalSweep?.rows[prop.proposalPr]?.closed && prop.commented === false) needComments.add(prop.pr);
      if (b.state === 'placed' || prop.headMovedCommented === false) needViews.add(prop.pr);
      if (prop.headMovedCommented === false) needComments.add(prop.pr);
    }
  }
  for (const g of Object.values(l.goals)) {
    if (!g.summary?.includes(UNREAD_PR) || g.pr || !['failed', 'autopsy', 'card', 'carded', 'verified'].includes(g.status)) continue;
    const cr = childResultOf(g.summary.split(/\n|(?=CHILD_RESULT\s)/).map(x => x.trim()).filter(x => x.startsWith(`CHILD_RESULT ${g.id} `)).at(-1) ?? '');
    if (!cr?.pr || !cr.head || repairPrOf(g.id, d.policy)) continue;
    if (g.unreadPrSettled !== `${cr.pr}@${cr.head}`) needViews.add(cr.pr);
  }

  cache.snapshot = d.ports.proposalSnapshot ? await ask(() => d.ports.proposalSnapshot!(), null) : null;

  const pattern = new RegExp('^' + p.proposalBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace('\\{pr\\}', '(?<pr>[1-9][0-9]*)').replace('\\{head\\}', '(?<base>[a-f0-9]{12})') + '$');
  const open = new Map<number, ProposalPr>(), byId = new Map<number, ProposalPr>();
  const regCandidates: ProposalPr[] = [];

  if (cache.snapshot) {
    const known = new Set(Object.values(l.goals).map(g => g.pr));
    const proposalPrefix = p.proposalBranch.split('{')[0]!;
    for (const item of cache.snapshot) {
      byId.set(item.number, item);
      if (item.state !== 'OPEN') continue;
      const parent = pattern.exec(item.headRefName ?? '')?.groups?.pr;
      const fleet = parent && item.isCrossRepository === false && item.title?.trim().toLowerCase() === 'fleet proposal for #' + parent;
      if (item.changedFiles !== undefined && item.changedFiles > p.fileCap) {
        if (fleet) needViews.add(item.number);
        continue;
      }
      if (item.headRefName && item.baseRefName && (item.baseRefName !== d.policy.ship.base || fleet)
          && item.isCrossRepository === false && item.isDraft && Number.isSafeInteger(item.number) && pattern.test(item.headRefName)
          && /^[0-9a-f]{40}$/.test(item.headRefOid ?? '')) open.set(item.number, item);
      if (item.isCrossRepository === false && item.baseRefName === d.policy.ship.base && p.ownBranch.test(item.headRefName ?? '')
          && !item.headRefName!.startsWith(proposalPrefix) && !(item.changedFiles !== undefined && item.changedFiles > p.fileCap)
          && !l.pregates[item.number] && !known.has(item.number)
          && d.now.getTime() - Date.parse(item.createdAt ?? '') <= p.registerMaxAgeH * 3_600_000) {
        regCandidates.push(item);
        needViews.add(item.number);
      }
    }
  }

  if (cache.snapshot) cache.sizes = measureRefused(d, l, byId);
  const rows = l.proposalSweep?.rows ?? {};
  const pending = new Set(open.keys());
  for (const [id, row] of Object.entries(rows)) {
    if (row.why === 'pushing' || (row.why === 'moved-during-adopt' && !row.reviewRequested)
        || (row.adopted && ((!row.landed && !row.ownerClosed) || !row.reviewRequested))
        || (row.carries && !row.done && !byId.has(Number(id)))) pending.add(Number(id));
  }
  const page = [...pending].sort((a, b) => (rows[a]?.checkedAt ?? '').localeCompare(rows[b]?.checkedAt ?? ''))
    .slice(0, Math.min(p.sweepLimit, p.openScanLimit));
  const parentOf = (id: number) => Number(pattern.exec(open.get(id)?.headRefName ?? '')?.groups?.pr ?? rows[id]?.pr);
  const missing = [...new Set([...page.map(parentOf), ...page.filter(id => rows[id]?.carries)].filter(n => Number.isSafeInteger(n) && n > 0 && !byId.has(n)))];

  if (missing.length && d.ports.endedParents) {
    cache.endedParents = await ask(() => d.ports.endedParents!(missing), undefined);
  }
  for (const id of page) {
    const row = rows[id], item = open.get(id), pr = parentOf(id);
    if (!Number.isSafeInteger(pr) || pr === id || item || !row?.carries || row.done) continue;
    needViews.add(id); needViews.add(pr);
    if (row.notice !== undefined && !row.commented) needComments.add(pr);
  }

  const funnelPrs = new Set<number>();
  if (d.ports.mergedOnMain) {
    const from = Date.parse(`${d.now.toISOString().slice(0, 13)}:00:00Z`) - d.policy.harvestFunnel.recountHours * 3_600_000;
    harvestFunnel(l, pr => { funnelPrs.add(pr); return false; }, from);
  }

  await Promise.all([
    mapLimited([...needViews], 16, async pr => {
      if (cache.prViews.has(pr) || !d.ports.prView) return;
      try {
        cache.prViews.set(pr, await maybeAsync(() => d.ports.prView(pr)));
        cache.prViewFaults.set(pr, d.ports.prViewFault?.() ?? null);
      } catch {
        cache.prViews.set(pr, null);
        cache.prViewFaults.set(pr, d.ports.prViewFault?.() ?? 'prView threw');
      }
    }),
    mapLimited([...needComments], 16, async pr => {
      if (cache.prComments.has(pr) || !d.ports.prComments) return;
      cache.prComments.set(pr, await ask(() => d.ports.prComments!(pr), null));
    }),
    mapLimited([...funnelPrs], 16, async pr => {
      cache.mergedOnMain.set(pr, await ask(() => d.ports.mergedOnMain!(pr), false));
    }),
    page.length && d.ports.hqLaneText ? ask(() => d.ports.hqLaneText!(), null).then(v => { cache.hqLaneText = v; }) : Promise.resolve(),
  ]);

  await mapLimited(regCandidates, 16, async item => {
    const view = cache.prViews.get(item.number);
    if (view && d.ports.held) cache.held.set(item.number, await ask(() => d.ports.held!(item.number, view), 'hold state unreadable'));
  });

  const gitRead = async (args: string[]) => {
    const key = gitKey(args);
    if (cache.gitReads.has(key) || !d.ports.proposalGit) return;
    cache.gitReads.set(key, await ask(() => d.ports.proposalGit!(args), { status: null, stdout: '' }));
  };

  await mapLimited(page, 16, async id => {
    const row = rows[id], item = open.get(id), pr = parentOf(id);
    if (!Number.isSafeInteger(pr) || pr === id) return;
    if ((row?.why === 'pushing' || (row?.why === 'moved-during-adopt' && !row.reviewRequested)) && row.refusedRef) {
      await gitRead(['ls-remote', '--refs', d.policy.ship.remote, row.refusedRef]);
    }
    if (!item && row?.carries && !row.done) {
      const landed = cache.prViews.get(id), now = cache.prViews.get(pr);
      if (landed && now?.state === 'OPEN' && now.head.startsWith(row.carries)) {
        await gitRead(['fetch', '-q', '--no-tags', '--no-write-fetch-head', d.policy.ship.remote, now.head, landed.head]);
        await gitRead(['merge-base', '--is-ancestor', now.head, landed.head]);
        if (now.branch) await gitRead(['ls-remote', '--refs', d.policy.ship.remote, `refs/heads/${now.branch}`]);
      }
      if (row.closing) await gitRead(['ls-remote', '--refs', d.policy.ship.remote, `refs/heads/${row.closing.branch}`]);
    }
    if (item && !row?.adopted) {
      const parent = byId.get(pr), terminal = cache.endedParents?.get(pr), ownerHead = parent?.headRefOid;
      const branch = item.baseRefName === d.policy.ship.base ? parent?.headRefName ?? terminal?.headRefName : item.baseRefName;
      if (parent && ownerHead && branch) {
        const seat = p.ownerTitle.exec(parent.title ?? '')?.[1] ?? branch.split('/')[0]!;
        const head = item.headRefOid ?? '';
        await Promise.all([
          seat && d.ports.ownerBusy && !cache.ownerBusy.has(`${seat}\0${branch}`)
            ? ask(() => d.ports.ownerBusy!(seat, branch), null).then(v => cache.ownerBusy.set(`${seat}\0${branch}`, v)) : Promise.resolve(),
          d.ports.sealedGreen && head && !cache.sealedGreen.has(`${id}\0${head}`)
            ? ask(() => d.ports.sealedGreen!(id, head), false).then(v => cache.sealedGreen.set(`${id}\0${head}`, v)) : Promise.resolve(),
        ]);
        if (head && head !== ownerHead) {
          const fetchArgs = ['fetch', '-q', '--no-tags', '--no-write-fetch-head', d.policy.ship.remote, ownerHead, head];
          await gitRead(fetchArgs);
          if (cache.gitReads.get(gitKey(fetchArgs))?.status === 0) {
            const ancArgs = ['merge-base', '--is-ancestor', ownerHead, head];
            await gitRead(ancArgs);
            if (cache.gitReads.get(gitKey(ancArgs))?.status === 1) {
              await gitRead(['merge-base', ownerHead, head]);
              const treeArgs = ['merge-tree', '--write-tree', ownerHead, head];
              await gitRead(treeArgs);
              const tree = cache.gitReads.get(gitKey(treeArgs));
              if (tree?.status === 0 && /^[a-f0-9]{40}$/.test(tree.stdout.trim())) {
                await gitRead(['commit-tree', tree.stdout.trim(), '-p', ownerHead, '-p', head, '-m', `Merge proposal #${id} into #${pr}`]);
              }
            }
          }
        }
        await gitRead(['ls-remote', '--refs', d.policy.ship.remote, `refs/heads/${branch}`, `refs/heads/${item.headRefName}`]);
      }
    }
  });

  return cache;
}

function buildTurnPorts(d: ConductorDeps, cache: PrBookCache, done: DoneActs, nextActs: Act[]): ProposalSweepPorts & ConductorPorts {
  const seen = new Set<string>();
  const boolAct = (key: string, cached: boolean | undefined, act: Act): boolean => {
    if (done.ok.has(key)) return done.ok.get(key)!;
    if (cached) return true;
    if (!seen.has(key)) { seen.add(key); nextActs.push(act); }
    return false;
  };
  return {
    ...d.ports,
    proposalSnapshot: () => cache.snapshot ?? null,
    endedParents: () => { if (!cache.endedParents) throw new Error('endedParents not read'); return cache.endedParents; },
    prView: pr => { cache.lastPr = pr; return cache.prViews.has(pr) ? (cache.prViews.get(pr) ?? null) : null; },
    prViewFault: () => cache.lastPr !== null && cache.prViews.has(cache.lastPr) ? (cache.prViewFaults.get(cache.lastPr) ?? null) : 'not read',
    prComments: pr => cache.prComments.get(pr) ?? null,
    held: pr => cache.held.has(pr) ? (cache.held.get(pr) ?? null) : 'hold state unreadable',
    ownerBusy: (seat, branch) => cache.ownerBusy.get(`${seat}\0${branch}`) ?? null,
    sealedGreen: (pr, head) => cache.sealedGreen.get(`${pr}\0${head}`) ?? false,
    hqLaneText: () => cache.hqLaneText === undefined ? null : cache.hqLaneText,
    mergedOnMain: pr => cache.mergedOnMain.get(pr) ?? false,
    prComment: (pr, body) => { const key = `c:${pr}\0${body}`; return boolAct(key, cache.prComments.get(pr)?.includes(body), { kind: 'prComment', pr, arg: body, key }); },
    closeProposal: pr => { const key = `cl:${pr}`, v = cache.prViews.get(pr); return boolAct(key, !!v && (v.state === 'CLOSED' || v.state === 'MERGED'), { kind: 'closeProposal', pr, key }); },
    reopenProposal: pr => { const key = `ro:${pr}`; return boolAct(key, cache.prViews.get(pr)?.state === 'OPEN', { kind: 'reopenProposal', pr, key }); },
    retargetProposal: (pr, base) => { const key = `rt:${pr}\0${base}`; return boolAct(key, false, { kind: 'retargetProposal', pr, arg: base, key }); },
    describeProposal: (pr, body) => { const key = `ds:${pr}\0${body}`; return boolAct(key, false, { kind: 'describeProposal', pr, arg: body, key }); },
    deltaReview: (pr, head, since) => { const key = `rv:${pr}\0${head}\0${since ?? ''}`; return boolAct(key, false, { kind: 'deltaReview', pr, head, since, key }); },
    prReady: pr => { const key = `rd:${pr}`, v = cache.prViews.get(pr); return boolAct(key, !!v && !v.isDraft, { kind: 'prReady', pr, key }); },
    alertOversize: (pr, head, message) => { const key = `al:${pr}\0${head}`; return boolAct(key, false, { kind: 'alertOversize', pr, head, message, key }); },
    proposalGit: (args, expected) => {
      if (expected !== undefined) {
        const key = `${gitKey(args)}\0${expected}`;
        if (done.pushes.has(key)) return done.pushes.get(key)!;
        const spec = args[0] === 'push' ? args.at(-1)?.split(':')[1] : undefined;
        const ref = spec ? (spec.startsWith('refs/') ? spec : `refs/heads/${spec}`) : undefined;
        if (!seen.has(`gp:${key}`)) { seen.add(`gp:${key}`); nextActs.push({ kind: 'gitPush', args, expected, key, ref, remote: args[1] }); }
        return { status: null, stdout: '', stderr: '' };
      }
      return cache.gitReads.get(gitKey(args)) ?? { status: null, stdout: '' };
    },
  };
}

async function runActs(d: ConductorDeps, cache: PrBookCache, done: DoneActs, acts: readonly Act[]): Promise<void> {
  const refreshView = async (pr: number) => {
    if (d.ports.prView) try { cache.prViews.set(pr, await maybeAsync(() => d.ports.prView(pr))); } catch { /* keep */ }
  };
  await mapLimited(acts, 16, async act => {
    if (act.kind === 'gitPush') {
      const res = await ask(() => d.ports.proposalGit?.(act.args, act.expected) ?? { status: null, stdout: '' }, { status: null, stdout: '' });
      done.pushes.set(act.key, res);
      if (res.status !== null && res.status !== 0 && act.ref && act.remote && d.ports.proposalGit) {
        const lsArgs = ['ls-remote', '--refs', act.remote, act.ref];
        cache.gitReads.set(gitKey(lsArgs), await ask(() => d.ports.proposalGit!(lsArgs), { status: null, stdout: '' }));
      }
      return;
    }
    const run: Record<Exclude<Act['kind'], 'gitPush'>, () => boolean | Promise<boolean> | undefined> = {
      prComment: () => d.ports.prComment?.(act.pr, (act as Extract<Act, { arg: string }>).arg),
      closeProposal: () => d.ports.closeProposal?.(act.pr),
      reopenProposal: () => d.ports.reopenProposal?.(act.pr),
      retargetProposal: () => d.ports.retargetProposal?.(act.pr, (act as Extract<Act, { arg: string }>).arg),
      describeProposal: () => d.ports.describeProposal?.(act.pr, (act as Extract<Act, { arg: string }>).arg),
      deltaReview: () => d.ports.deltaReview?.(act.pr, (act as Extract<Act, { kind: 'deltaReview' }>).head, (act as Extract<Act, { kind: 'deltaReview' }>).since),
      prReady: () => d.ports.prReady?.(act.pr),
      alertOversize: () => d.ports.alertOversize?.(act.pr, (act as Extract<Act, { kind: 'alertOversize' }>).head, (act as Extract<Act, { kind: 'alertOversize' }>).message),
    };
    done.ok.set(act.key, await ask(async () => (await run[act.kind]()) ?? false, false));
    if (act.kind === 'closeProposal' || act.kind === 'reopenProposal' || act.kind === 'deltaReview' || act.kind === 'prReady') {
      await refreshView(act.pr);
    }
  });
}

export async function nodePrBook(d: ConductorDeps): Promise<Out> {
  const qStart = Date.now();
  await d.ports.prepareActivity?.();
  const cache = await askBeforeTurn(d);
  const questionsMs = Date.now() - qStart;
  const done: DoneActs = { ok: new Map(), pushes: new Map() };
  let turnMs = 0, actsMs = 0, hasFailures = false;

  for (let pass = 0; pass < 4; pass++) {
    const nextActs: Act[] = [];
    const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
      const t0 = Date.now(), l = readLedger(d);
      const td: ConductorDeps = { ...d, ports: buildTurnPorts(d, cache, done, nextActs) };
      const logs: Array<Record<string, unknown>> = [], queued: number[] = [];

      for (const b of Object.values(l.batches)) {
        for (const [id, p] of Object.entries(b.proposals ?? {})) {
          if (p.proposalPr && !l.proposalSweep?.rows[p.proposalPr]?.closed && p.commented === false
              && postProposalComment(td, p, b.repairHeads?.[id] ?? '')) {
            logs.push({ kind: 'foreign-pr-comment-retried', cell: id, pr: p.pr });
          }
          if (b.state === 'placed' || p.headMovedCommented === false) {
            const owner = td.ports.prView(p.pr);
            if (owner) reportForeignHeadMoved(td, b, id, p, owner.head, row => logs.push(row));
          }
        }
      }
      reclaimUnreadPrs(td, l, queued);
      reclaimRefused(td, l, cache.sizes);
      if (pass > 0 && l.proposalSweep?.rows) {
        for (const row of Object.values(l.proposalSweep.rows)) {
          if (row.why === 'pushing' && row.refusedRef && row.since) {
            const key = `${gitKey(['push', d.policy.ship.remote, `${row.head}:${row.refusedRef}`])}\0${row.since}`;
            if (done.pushes.has(key) && done.pushes.get(key)?.status !== null) row.why = 'pending';
          }
        }
      }
      // A-SUCCESSOR-KEEPS-THE-HOLD: before anybody readies or lands it, the landing knows which pull request a goal's own pull request continues
      try { noteContinues(dirname(dirname(d.dir)), goalSuccessors(l.goals, l.proposalSweep?.rows), d.now); }
      catch (e) { logs.push({ kind: 'continues-not-written', why: String(e).slice(0, 200) }); }
      sweepProposals(td, l, () => saveLedger(d, l), row => logs.push(row));
      registerFleetPrs(td, l, () => saveLedger(d, l), row => logs.push(row));
      saveLedger(d, l);
      for (const row of logs) if (row.kind !== 'proposal-counts') event(d, row);
      if (nextActs.length === 0 || pass === 3) {
        recordFunnel(td, l);
        for (const row of logs) if (row.kind === 'proposal-counts') event(d, row);
        hasFailures = Object.values(l.goals).some(g => g.status === 'autopsy' && (g.wait?.code !== 'cause-unnamed' ||
          !g.wait.asked || +d.now - Date.parse(g.wait.at) >= d.policy.autopsy.causeUnnamedRetryHours * 60 * 60 * 1000));
      }
      turnMs += Date.now() - t0;
    });
    if (!r.ok) {
      event(d, { kind: 'turn-late', node: 'pr-book', holder: r.late });
      return { outcome: 'error', error: `the ledger stayed with ${r.late}` };
    }
    if (nextActs.length === 0 || pass === 3) break;
    const a0 = Date.now();
    await runActs(d, cache, done, nextActs);
    actsMs += Date.now() - a0;
  }

  event(d, { kind: 'pr-book', questionsMs, actsMs, turnMs });
  return { outcome: hasFailures ? 'failures' : 'ok' };
}
