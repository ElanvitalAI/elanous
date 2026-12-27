// LATE-WEAK-PROOF-REMEASURES-CELL (DIRECTOR 12-23): the live post-land pass on a real board. A cell signed on a head whose later review says
// its proof proves nothing keeps its green, gets one line, and one ownerless goal measures it again. Real: git main, the review ledger file,
// the rulings file, the boards. #51070 of 12-23 is cell SIGNED-LATE.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { livePostLandRepairs } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { readLateWeakProof } from '../../../land-graph/late-weak-proof.js';
import { loadPostLandRepairPolicy, postLandRepairStatus } from '../../../land-graph/post-land-repair.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATE-WEAK-PROOF-REMEASURES-CELL',
  title: 'A review that doubts the proof of a signed cell gets the cell measured again',
  async run({ universeRoot, recorder }) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(universeRoot, 'flag');
    try {
      const now = '0.4.13', older = '0.4.12', repo = join(universeRoot, 'repo'), origin = join(universeRoot, 'origin.git');
      for (const d of [repo, join(universeRoot, 'stage-ledger')]) mkdirSync(d, { recursive: true });
      const git = (...args: string[]): void => {
        const r = gitAt(repo)(['-c', 'user.name=Sim', '-c', 'user.email=sim@example.com', ...args]);
        if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
      };
      git('init', '-q', '--bare', origin); git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', origin);
      git('commit', '-q', '--allow-empty', '-m', 'start'); git('push', '-q', 'origin', 'main'); git('fetch', '-q', 'origin');

      const head = (n: number): string => String(n).padStart(2, '0').repeat(20);
      const signed = (id: string, n: number, status = 'green') => ({ id, title: `Cell ${id}`, status, evidence: `#${n} 🟢 판정 집사 서명 — #${n}@${head(n).slice(0, 12)} focused 5/0`, updatedAt: '2026-12-23T00:00:00.000Z', updatedBy: 'judge-butler' });
      const board = (version: string, items: object[]): void => {
        const dir = join(universeRoot, 'release', version); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'checklist.json'), JSON.stringify({ schema: 'release-checklist/1', version, items, history: [] }));
        listChecklist(version);
      };
      board(older, [signed('SIGNED-LATE', 11)]);
      board(now, [signed('SIGNED-SOUND', 12), signed('SIGNED-RULED', 13), signed('SIGNED-SELF-RULED', 14), signed('NOT-SIGNED', 15, 'yellow'), signed('SIGNED-REREAD', 16), signed('SIGNED-BY-ROW', 17), signed('SIGNED-FIXED', 18), signed('SIGNED-FALSE', 19)]);
      setBoard({ to: now, by: 'OP', cause: 'sim' });
      const ledger = join(universeRoot, 'stage-ledger', 'review.jsonl');
      const review = (n: number, ...texts: string[]): void => appendFileSync(ledger, `${JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `sim-${n}`, phase: 'result', at: new Date().toISOString(), actor: 'SELF-REVIEW', subject: `${n}@${head(n)}`,
        meta: { state: 'result', pr: n, head: head(n), reviewed: true, verdict: 'warn', must: [], findings: texts.map(text => ({ class: 'edge', text })), securityFindings: [] } })}\n`);
      const weak = '증명 부족: the scene calls the check itself, so taking it out of the launch leaves the scene green';
      review(11, weak); review(12, 'One more scene would be nice'); review(13, weak); review(14, weak); review(15, weak); review(16, weak); review(16, 'Nothing doubtful now');
      for (const [n, fixed] of [[18, true], [19, false]] as const) appendFileSync(ledger, `${JSON.stringify({ phase: 'result', meta: { pr: n, head: head(n), reviewed: true, findings: [{ text: weak, fixed }] } })}\n`);
      const rulings = join(universeRoot, 'rulings.tsv');
      const row = (n: number, kind: string, by: string): string => `12-23\tREVIEW-${n}-PROOF-${kind}\t@${head(n).slice(0, 12)} read\t${by}\t${by}\n`;
      writeFileSync(rulings, row(13, 'OK', 'DIRECTOR') + row(14, 'OK', 'TC') + row(17, 'OPEN', 'TC'));

      const policy = { ...loadPostLandRepairPolicy(), perPass: 2 }, start = Date.now();
      const pass = (min: number, file = rulings) => { livePostLandRepairs(universeRoot, repo, new Date(start + min * 60_000), policy, file); return readLateWeakProof(universeRoot); };
      const goals = (): string[] => listChecklist(now).items.map(i => i.id).filter(id => id.startsWith('REMEASURE-')).sort();
      const blind = { state: pass(0, join(universeRoot, 'gone.tsv')), goals: goals(), said: postLandRepairStatus(universeRoot, new Date(start)) };
      const first = { state: pass(2), goals: goals() };
      const soon = pass(4)?.at === first.state?.at && goals().length === first.goals.length;
      const last = { state: pass(13), goals: goals() };
      pass(24);
      const cell = listChecklist(older).items.find(i => i.id === 'SIGNED-LATE'), goal = listChecklist(now).items.find(i => i.id === 'REMEASURE-SIGNED-LATE');
      const seen = { blind, soon, first, last, end: goals(), said: postLandRepairStatus(universeRoot, new Date(start + 24 * 60_000)),
        cell: { status: cell?.status, lines: (cell?.evidence ?? '').split('\n').filter(l => l.includes('REMEASURE-SIGNED-LATE')).length },
        untouched: listChecklist(now).items.filter(i => ['SIGNED-SOUND', 'SIGNED-RULED', 'NOT-SIGNED', 'SIGNED-REREAD', 'SIGNED-FIXED'].includes(i.id) && (i.evidence ?? '').includes('REMEASURE-')).map(i => i.id),
        goal: { owner: goal?.owner ?? null, priority: goal?.priority, kind: goal?.dispatchKind, finding: goal?.body?.includes(weak), head: goal?.body?.includes(`#11@${head(11).slice(0, 12)}`) } };
      recorder.event('land.late-weak-proof-remeasures-cell', seen);
      const all = 'REMEASURE-SIGNED-BY-ROW,REMEASURE-SIGNED-FALSE,REMEASURE-SIGNED-LATE,REMEASURE-SIGNED-SELF-RULED';
      const wrong = [
        ...(blind.goals.length || !blind.state?.unmeasured || !blind.said.includes('서명 뒤 증명 부족 미측정') ? ['unreadable rulings read as none'] : []),
        ...(!soon ? ['a second pass inside the gap'] : []),
        ...(first.goals.length !== 2 || first.state?.missing.length !== 2 ? ['one pass opened more than it may, or did not say what it left'] : []),
        ...(seen.end.join() !== all || last.state?.missing.length ? ['doubted signatures and goals differ'] : []),
        ...(seen.cell.status !== 'green' || seen.cell.lines !== 1 ? ['the signed cell lost its green, or does not say once that it is measured again'] : []),
        ...(seen.untouched.length ? ['a sound, ruled, reread or unsigned cell was marked'] : []),
        ...(seen.goal.owner || seen.goal.priority !== 'P0' || seen.goal.kind !== 'code' || !seen.goal.finding || !seen.goal.head ? ['the goal does not carry the doubt'] : []),
        ...(!seen.said.includes('서명 뒤 증명 부족 4 · 다시 재기 칸 없음 0') ? ['the status line does not count them'] : []),
      ];
      return wrong.length ? { ok: false, diff: JSON.stringify({ wrong, seen }) } : { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
