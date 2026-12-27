import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { setElanousConfigDir, getElanousConfigDirOverride, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { repairCellDeps } from '../../../cli/land-graph-cli.js';
import { repairCellPass } from '../../../land-graph/repair-cell.js';
import { readConflictScanSummary } from '../../../land-graph/conflict-route.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONFLICTED-FLEET-PR-GETS-ONE-REPAIR',
  title: 'Conflicts outside the landing line reach their owner once',
  async run(ctx) {
    const old = getElanousConfigDirOverride(), root = join(ctx.universeRoot, 'conflict-route');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: '9.9.9' } } }));
    setElanousConfigDir(root);
    try {
      const graph = readGraphFile(resolve(import.meta.dir, '../../../../graphs/triggers/flow-council-watch.yaml')) as { entry_node?: string; loop?: { trigger?: { condition?: { max_wait_min?: number; on_max_wait?: string } } } };
      if (graph.entry_node !== 'conflicts' || !graph.loop?.trigger?.condition?.max_wait_min || graph.loop.trigger.condition.max_wait_min > 30 || graph.loop.trigger.condition.on_max_wait !== 'fire') return { ok: false, reason: 'conflict scan is not scheduled within the deadline', diff: JSON.stringify(graph) };
      const sha = (n: number) => n.toString(16).padStart(40, '0');
      const mk = (n: number, branch: string, move: PrInfo['headMove'] = 'CONFLICTING'): PrInfo => ({
        number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `work ${n}`, author: 'OP',
        files: ['src/example.ts'], headRef: branch, ...(move ? { headMove: move } : {}),
      });
      const prs = [mk(101, 'fleet/one'), mk(102, 'fleet/two'), mk(103, 'fleet/already'), mk(104, 'hand/work'), mk(105, 'fleet/unknown', undefined), mk(106, 'fleet/unreadable')];
      delete prs[4]!.headMove;
      const existing = prs[1]!;
      const seed: TickResult['decisions'] = [{ pr: existing.number, head: existing.head, action: 'refuse', cls: 'pregate-red', why: 'existing review reason', next: { owner: 'author', action: 'fix' } }];
      const seeded = repairCellPass(repairCellDeps().repairCell!, seed, new Map([[existing.number, existing]]), [], true);
      if (seeded.outcomes[0]?.action !== 'added') return { ok: false, reason: 'fixture failed', diff: JSON.stringify(seeded) };
      const main = sha(900), tree = sha(901); const sent: string[] = [];
      const io = {
        listPrs: async () => prs,
        prNow: async (n: number) => prs.find(p => p.number === n) ?? null,
        git: (args: string[], options?: { input?: string }): { status: number | null; stdout: string; stderr: string } => {
          const result = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
          if (args[0] === 'ls-remote') return result(0, `${main}\trefs/heads/main\n`);
          if (args[0] === 'fetch' || args[0] === 'cat-file') return result(0);
          if (args[0] === 'rev-parse') return result(0, args[1]?.includes('tree') ? tree : main);
          if (args[0] === 'merge-base') return args[1] === '--is-ancestor' ? result(1) : result(0, sha(897));
          if (args[0] === 'diff') return result(0, `patch:${args.at(-1)}`);
          if (args[0] === 'read-tree') return result(0);
          if (args[0] === 'apply') return options?.input === `patch:${sha(103)}` ? result(0) : result(1, '', 'patch does not apply');
          if (args[0] === 'merge-tree') {
            const head = args.at(-1);
            if (head === sha(105) || head === sha(106)) return result(128, '', 'read error');
            return result(1, `${sha(902)}\nsrc/example.ts\n`);
          }
          if (args[0] === 'rev-list') return result(0);
          if (args[0] === 'cherry') return result(0, `${args.at(-1) === sha(103) ? '-' : '+'} ${args.at(-1)}\n`);
          return result(128, '', `unexpected git ${args.join(' ')}`);
        },
        post: (to: string, body: string) => { sent.push(`${to}:${body}`); },
      };
      const invoke = (ports = io) => Reflect.apply(runFlowNode, undefined, [{ nodeInput: { operation: 'conflicts' }, input: { vars: { stateRoot: root } }, outputs: {} }, Date.parse('2026-12-23T00:00:00Z'), undefined, undefined, undefined, undefined, ports]);
      let noMain: { outcome?: string } | undefined;
      try { noMain = await invoke({ ...io, git: args => args[0] === 'fetch' ? { status: null, stdout: '', stderr: 'timeout' } : io.git(args) }); }
      catch { return { ok: false, reason: 'scheduled conflict route unavailable', diff: 'flow node did not accept the conflict operation' }; }
      if (noMain?.outcome !== 'fail' || listChecklist('9.9.9').items.some(i => i.source === 'PR #101')) return { ok: false, reason: 'unreadable main was accepted', diff: JSON.stringify(noMain) };
      const quiet: PrInfo = { ...prs[0]!, headMove: 'BEHIND', mergeableNow: true };
      const quietIo = { ...io, listPrs: async () => [quiet], prNow: async () => quiet, git: (args: string[]) => {
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${sha(899)}\trefs/heads/main\n`, stderr: '' };
        if (args[0] === 'merge-tree') return { status: 0, stdout: `${sha(898)}\n`, stderr: '' };
        return io.git(args);
      } };
      await invoke(quietIo);
      if (listChecklist('9.9.9').items.some(i => i.source === 'PR #101')) return { ok: false, reason: 'clean PR received a repair goal', diff: 'a goal was created before main moved' };
      delete prs[0]!.headMove; // the shared inventory's rotating hint missed this PR after main moved
      await Promise.all([invoke(), invoke()]);
      const items = listChecklist('9.9.9').items;
      const byPr = (n: number) => items.filter(i => i.source === `PR #${n}`);
      const path = join(root, 'flow-council', 'conflicts.jsonl');
      const rows = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind?: string; pr?: number; evidence?: string }) : [];
      const close = rows.filter(r => r.kind === 'close-candidate' && r.pr === 103);
      const summary = readConflictScanSummary(root);
      if (!summary) return { ok: false, reason: 'conflict scan summary unreadable', diff: 'the status reader could not read the scan' };
      const ok = summary.closeCandidates.some(r => r.pr === 103 && !!r.evidence) && summary.unmeasured.some(r => r.pr === 105) && summary.unmeasured.some(r => r.pr === 106) && byPr(101).length === 1 && byPr(102).length === 1 && !!byPr(102)[0]?.body?.includes('existing review reason') && !!byPr(102)[0]?.body?.includes('merge-conflict')
        && byPr(103).length === 0 && close.length === 1 && !!close[0]?.evidence && byPr(104).length === 0 && sent.length === 1 && sent[0]?.startsWith('OP:')
        && byPr(105).length === 0 && byPr(106).length === 0;
      ctx.recorder.event('conflict-route', { cells: items.map(i => i.id), rows, sent: sent.length });
      return ok ? { ok: true } : { ok: false, reason: 'conflict routing', diff: JSON.stringify({ items, rows, sent }) };
    } finally { if (old) setElanousConfigDir(old); else resetElanousConfigDir(); }
  },
}];
