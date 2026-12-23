// POST-LAND-FAIL-OPENS-REPAIR (DIRECTOR 12-23): the live pass on a real repository whose lands left no ledger row — the 95 PRs of 12-23
// that were reviewed FAIL after landing and had no repair. Real: git main ⊕ refs/pull, review results through their writer, the board.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { livePostLandRepairs } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { loadPostLandRepairPolicy, postLandRepairStatus, readPostLandRepair } from '../../../land-graph/post-land-repair.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { setBoard } from '../../../release-loop/current-board.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-FAIL-OPENS-REPAIR',
  title: 'A landed PR whose review is FAIL always has its repair cell',
  async run({ universeRoot, recorder }) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(universeRoot, 'flag');
    try {
      const version = '0.4.13', repo = join(universeRoot, 'repo'), origin = join(universeRoot, 'origin.git'), results = join(universeRoot, 'review-results');
      setBoard({ to: version, by: 'OP', cause: 'sim' });
      for (const d of [repo, results]) mkdirSync(d, { recursive: true });
      const git = (...args: string[]): string => {
        const r = gitAt(repo)(['-c', 'user.name=Sim', '-c', 'user.email=sim@example.com', ...args]);
        if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
        return (r.stdout ?? '').trim();
      };
      git('init', '-q', '--bare', origin);
      git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', origin);
      const land = (pr: number): string => {
        writeFileSync(join(repo, `${pr}.txt`), `${pr}\n`); git('add', '-A'); git('commit', '-qm', `Change ${pr} (#${pr})`);
        const head = git('rev-parse', 'HEAD'); git('push', '-q', 'origin', 'main', `HEAD:refs/pull/${pr}/head`); return head;
      };
      const model = resourceFacts().review.primary;
      const review = (pr: number, head: string, verdict: string, mustFix: string[], securityFindings: string[] = []): void =>
        writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), headCommit: head, reviewed: true, model, respondedModel: model, verdict, mustFix, securityFindings, findings: mustFix.map(text => ({ class: 'core', text })) }));
      const heads = new Map([61, 62, 63, 64, 65, 66, 67, 68, 69, 70].map(pr => [pr, land(pr)]));
      git('fetch', '-q', 'origin');
      review(61, heads.get(61)!, 'fail', ['One failed mission stops every host']);
      review(62, heads.get(62)!, 'warn', []);
      review(63, heads.get(63)!, 'fail', ['A timing note the director ruled out']);
      review(64, 'a'.repeat(40), 'fail', ['Repaired before it landed']); review(64, heads.get(64)!, 'pass', []);
      review(65, heads.get(65)!, 'fail', ['A key is printed in the log'], ['A key is printed in the log']);
      const long = `The third one of a pass that opens two · ${'its whole text reaches the hand '.repeat(12)}end`;
      review(66, heads.get(66)!, 'fail', [long]);
      writeFileSync(join(results, `pr-67-${heads.get(67)!.slice(0, 12)}.json`), '{"verdict":"fa');
      const ledger = join(universeRoot, 'stage-ledger', 'review.jsonl');
      mkdirSync(join(ledger, '..'), { recursive: true });
      writeFileSync(ledger, `${JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: 'sim-68', phase: 'result', at: new Date().toISOString(), actor: 'SELF-REVIEW', path: 'self-review', subject: `68@${heads.get(68)}`, outcome: 'done',
        meta: { state: 'result', via: 'self-review', pr: 68, head: heads.get(68), reviewer: 'terra', model, reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['Only the ledger knows this one'],
          findings: [{ class: 'core', text: 'Only the ledger knows this one' }], securityFindings: [], securityReviewed: true } })}\n`);
      review(70, 'b'.repeat(40), 'fail', ['Pushed again before it landed, and nobody read the new head']);
      const rulings = join(universeRoot, 'rulings.tsv');
      writeFileSync(rulings, `12-23\tREVIEW-63-EDGE\t${heads.get(63)!.slice(0, 10)}\n`);
      const shipped = loadPostLandRepairPolicy(), policy = { ...shipped, perPass: 2 };

      const at = (min: number): Date => new Date(Date.now() + min * 60_000);
      const ids = (): string[] => listChecklist(version).items.map(i => i.id).sort();
      livePostLandRepairs(universeRoot, repo, at(0), policy, join(universeRoot, 'gone.tsv'));
      const unreadable = { ids: ids(), said: postLandRepairStatus(universeRoot) };
      const holder = tryAdvisoryFileLock(join(universeRoot, 'land-graph', 'post-land-repair.lock'))!;
      const together = livePostLandRepairs(universeRoot, repo, at(2), policy, rulings); holder();
      const soon = livePostLandRepairs(universeRoot, repo, at(0), policy, rulings);
      livePostLandRepairs(universeRoot, repo, at(2), policy, rulings);
      const first = { ids: ids(), said: postLandRepairStatus(universeRoot) };
      livePostLandRepairs(universeRoot, repo, at(4), policy, rulings);
      livePostLandRepairs(universeRoot, repo, at(6), policy, rulings);
      const last = { ids: ids(), said: postLandRepairStatus(universeRoot) };
      appendFileSync(ledger, `{"stage":"review","subject":"69@${heads.get(69)}","meta":{"verdict":"fa\n`);
      livePostLandRepairs(universeRoot, repo, at(8), policy, rulings);
      const items = listChecklist(version).items, cell = items.find(i => i.id === 'POST-LAND-CORE-61');
      const seen = { unread: [...readPostLandRepair(universeRoot)?.unread ?? []].sort(), unreadable, together, soon, first, last: { ...last, whole: items.find(i => i.id === 'POST-LAND-CORE-66')?.body?.includes(long) },
        cell: { owner: cell?.owner ?? null, priority: cell?.priority, kind: cell?.dispatchKind, text: cell?.body?.includes('One failed mission stops every host'), head: cell?.body?.includes(heads.get(61)!) },
        security: items.find(i => i.id === 'POST-LAND-CORE-65')?.body?.includes('reviewed before it lands') };
      recorder.event('land.post-land-fail-opens-repair', seen);
      const wrong = [
        ...(unreadable.ids.length || !unreadable.said.includes('미측정') ? ['unreadable rulings read as none'] : []),
        ...(together !== null ? ['two processes in one pass'] : []),
        ...(soon !== null ? ['a second pass inside the gap'] : []),
        ...(first.ids.length !== 2 || !first.said.endsWith('수리 칸 없음 2 · 못 읽음 1 · 착지 head 판정 없음 1') ? ['the first pass did not say what it left'] : []),
        ...(seen.last.ids.join() !== 'POST-LAND-CORE-61,POST-LAND-CORE-65,POST-LAND-CORE-66,POST-LAND-CORE-68' || !seen.last.said.endsWith('수리 칸 없음 0 · 못 읽음 1 · 착지 head 판정 없음 1') ? ['cells and failed lands differ'] : []),
        ...(seen.unread?.join() !== '67,68,69' || !seen.last.whole ? ['an unreadable review is silent, or a long finding is cut'] : []),
        ...(seen.cell.owner || seen.cell.priority !== 'P0' || seen.cell.kind !== 'code' || !seen.cell.text || !seen.cell.head || !seen.security ? ['the cell does not carry the findings'] : []),
      ];
      return wrong.length ? { ok: false, diff: JSON.stringify({ wrong, seen }) } : { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
