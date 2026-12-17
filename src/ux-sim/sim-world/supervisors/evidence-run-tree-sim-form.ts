// EVIDENCE-RUN-TREE-SIM-FORM — a cell whose doneProof / title evidence command is the tree form
// «bun bin/elanous.mjs sim run <scene> [--cell <ID>]» was refused by `release checklist evidence run` (judging.yaml allowed only
// «eln sim run …»), so no E4 could exist (12-17: RTCU-REAL-MACHINE-SPIKE scene GREEN + real-machine receipt, E4 missing · 20 cells
// of 0.4.18 carry this form). The tree form is now a policy head with the same meaning; its run records universe=tree ⊕ the HEAD sha.
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { defaultChecklistEvidenceRunDeps, evidenceTreeClean, runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { e4ReceiptOf } from '../../../kit/requirement-judge/contract-evidence.js';
import { devVersion, evidenceCommandResolution, isTestRunCommand, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { loadEvidenceCommandPolicy, parseEvidenceRunCommand } from '../../../release-loop/checklist-evidence-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EVIDENCE-RUN-TREE-SIM-FORM',
    title: 'a tree-form sim evidence command (bun bin/elanous.mjs sim run …) runs like eln sim run and its E4 line names universe tree and the HEAD sha',
    async run(ctx) {
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      const fail = (diff: string) => ({ ok: false as const, diff, reason: diff });
      try {
        setElanousConfigDir(ctx.universeRoot, 'programmatic');
        const version = devVersion().split('-')[0]!;
        const program = new Command().exitOverride();
        registerReleaseCommands(program);
        const add = (id: string, proof: string) => program.parseAsync(['release', 'checklist', '--version', version, 'add', id,
          'Synthetic tree-form sim proof', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', proof], { from: 'user' });
        const read = (id: string) => listChecklist(version).items.find(item => item.id === id);
        const ref = `${ctx.world}/${ctx.scenarioId}`;
        const head = 'c'.repeat(40);
        const ran: string[][] = [];
        const logs: Record<string, unknown>[] = [];
        const deps: ChecklistEvidenceRunDeps = {
          hqWriteAllowed: () => true, readItem: (v, id) => listChecklist(v).items.find(item => item.id === id), localHost: () => 'sim',
          registryHosts: () => [], headSha: () => head, treeClean: () => true, localTreeRunsTests: () => true,
          dispatch: () => { throw new Error('unexpected remote dispatch'); }, logDispatch: () => { throw new Error('unexpected remote dispatch log'); },
          remoteEventObserved: () => false, cwd: process.cwd(), execute: argv => { ran.push([...argv]); return { status: 0 }; },
          now: () => new Date('2026-12-17T11:00:00.000Z'), runId: () => 'sim-tree-1', log: data => { logs.push(data); },
          appendEvidence: (_, item, evidence) => { setItem(version, item.id, { evidence }, 'sim'); },
        };

        // ① the tree form is allow-listed with the same meaning as «eln sim run» and carries universe tree
        const tree = 'TREE-FORM-PROOF';
        const treeProof = `bun bin/elanous.mjs sim run ${ref} --cell ${tree}`;
        await add(tree, treeProof);
        const parsed = parseEvidenceRunCommand(treeProof);
        if ('refused' in parsed || parsed.argv.join(' ') !== `eln sim run ${ref} --cell ${tree}` || parsed.universe !== 'tree')
          return fail(`tree form is not the eln sim run argv with universe tree: ${JSON.stringify(parsed)}`);
        const r1 = evidenceCommandResolution(read(tree)!);
        if (r1.command !== treeProof || r1.source !== 'doneProof' || r1.refused.length || !isTestRunCommand(treeProof))
          return fail(`tree-form doneProof not the cell's evidence command: ${JSON.stringify(r1)}`);
        const local = runChecklistEvidence(version, tree, deps);
        const line = local.evidenceLine ?? '';
        if (local.rc !== 0 || ran.at(-1)?.join(' ') !== `eln sim run ${ref} --cell ${tree}`)
          return fail(`tree form did not run as eln sim run (ran ${JSON.stringify(ran)})`);
        if (!line.includes(`증거 명령: ${treeProof} · rc 0 · universe tree @${head.slice(0, 12)} · tree_clean=true (evidence run`) || logs.at(-1)?.treeClean !== true || e4ReceiptOf(line)?.command !== treeProof ||
            local.universe?.name !== 'tree' || local.universe.commit !== head || logs.at(-1)?.universe !== 'tree' || logs.at(-1)?.commit !== head ||
            !(read(tree)!.evidence ?? '').includes(line))
          return fail(`tree-form receipt lost universe/HEAD or is not read back as E4: ${line} · ${JSON.stringify(logs.at(-1))}`);
        ctx.recorder.event('tree-local', { line });

        // ①' the HQ path: dispatched to a registered test host at the HQ commit, same universe word
        const remote = 'TREE-FORM-REMOTE';
        await add(remote, `bun bin/elanous.mjs sim run ${ref} --cell ${remote}`);
        const dispatched: Record<string, unknown>[] = [];
        const remoteReceipt = runChecklistEvidence(version, remote, {
          ...deps, localTreeRunsTests: () => false, registryHosts: () => [{ key: 'sim-host-a', host: 'sim-host-a' }],
          execute: () => { throw new Error('HQ must dispatch, not run locally'); }, logDispatch: data => { dispatched.push(data); }, remoteEventObserved: () => true,
          dispatch: request => {
            if (request.argv.join(' ') !== `eln sim run ${ref} --cell ${remote}`) throw new Error(`dispatched argv: ${request.argv.join(' ')}`);
            return { kind: 'ran', rc: 0, outputTail: '', receipt: { runId: request.runId, cellId: request.cellId, version: request.version, host: request.host,
              selfReportedHost: request.host, ledgerHost: request.ledgerHost, commit: request.commit, command: request.argv.join(' '), rc: 0, durationMs: 1, at: '2026-12-17T11:00:00.000Z' } };
          },
        });
        const remoteLine = remoteReceipt.evidenceLine ?? '';
        if (remoteReceipt.dispatch?.commit !== head || !remoteLine.includes(`실행 sim-host-a @${head.slice(0, 12)} · universe tree @${head.slice(0, 12)} · tree_clean=true (evidence run`) || e4ReceiptOf(remoteLine)?.command !== `bun bin/elanous.mjs sim run ${ref} --cell ${remote}` ||
            dispatched.at(-1)?.universe !== 'tree' || remoteReceipt.universe?.commit !== head)
          return fail(`dispatched tree-form receipt lost universe/HEAD: ${remoteLine}`);
        ctx.recorder.event('tree-remote', { line: remoteLine });

        // ② the eln form is unchanged: no universe token
        const eln = 'ELN-FORM-PROOF';
        await add(eln, `eln sim run ${ref} --cell ${eln}`);
        const elnLine = runChecklistEvidence(version, eln, deps).evidenceLine ?? '';
        if (!elnLine || elnLine.includes('universe ')) return fail(`eln form gained a universe token: ${elnLine}`);

        // ③ another subcommand / shell / option before «sim» / another script stays refused · ④ a non-identifier --cell value too
        const refusedForms = [
          'bun bin/elanous.mjs rm -rf .',
          'bun bin/elanous.mjs self gate',
          `bun bin/elanous.mjs sim run ${ref}; rm -rf /`,
          `bun bin/elanous.mjs --config-dir /tmp sim run ${ref}`,
          `bun bin/other.mjs sim run ${ref}`,
          `bun bin/elanousXmjs sim run ${ref}`,
          `bunx bin/elanous.mjs sim run ${ref}`,
          `bun bin/elanous.mjs sim run ${ref} --seeds 1..2`,
          `bun bin/elanous.mjs sim run ${ref} --cell ../ETC`,
          `bun bin/elanous.mjs sim run ${ref} --cell $(id)`,
          `bun bin/elanous.mjs sim run ${ref} --cell`,
        ];
        for (const command of refusedForms) {
          const result = parseEvidenceRunCommand(command);
          if (!('refused' in result)) return fail(`refused form was allowed: ${command} → ${JSON.stringify(result)}`);
        }
        const bad = 'TREE-FORM-BAD-CELL';
        await add(bad, `bun bin/elanous.mjs sim run ${ref} --cell ../ETC`);
        const before = ran.length;
        let refusal = '';
        try { runChecklistEvidence(version, bad, deps); } catch (e) { refusal = String(e); }
        if (!refusal.includes('허용 밖 값: --cell ../ETC') || ran.length !== before || (read(bad)!.evidence ?? '').includes('E4 '))
          return fail(`bad --cell ran or wrote a receipt (${refusal || 'no refusal'})`);
        ctx.recorder.event('refused', { forms: refusedForms.length, cell: refusal.slice(0, 80) });

        // ⑤ HEAD unreadable → a tree-form run cannot record its HEAD, so nothing runs
        const nohead = 'TREE-FORM-NO-HEAD';
        await add(nohead, `bun bin/elanous.mjs sim run ${ref} --cell ${nohead}`);
        let headRefusal = '';
        try { runChecklistEvidence(version, nohead, { ...deps, headSha: () => null }); } catch (e) { headRefusal = String(e); }
        if (!headRefusal.includes('HEAD') || ran.length !== before || (read(nohead)!.evidence ?? '').includes('E4 '))
          return fail(`tree form ran without a HEAD (${headRefusal || 'no refusal'})`);

        // ⑤' r1 must 1: a dirty tree (git status --porcelain not empty) — or an unknown cleanliness — runs nothing, writes nothing
        for (const [label, clean] of [['dirty', () => false], ['unknown', undefined]] as const) {
          const dirty = `TREE-FORM-${label.toUpperCase()}`;
          await add(dirty, `bun bin/elanous.mjs sim run ${ref} --cell ${dirty}`);
          let dirtyRefusal = '';
          const { treeClean: _omit, ...noClean } = deps;
          try { runChecklistEvidence(version, dirty, clean ? { ...deps, treeClean: clean } : noClean); } catch (e) { dirtyRefusal = String(e); }
          if (!dirtyRefusal.includes('깨끗하지 않다') || ran.length !== before || (read(dirty)!.evidence ?? '').includes('E4 '))
            return fail(`tree form ran on a ${label} tree (${dirtyRefusal || 'no refusal'})`);
        }
        // r1b: the real door on a real git repository (no injection) — modified tracked · untracked · assume-unchanged · skip-worktree
        //      edits are all «not clean»; a fresh commit is clean.
        const repo = join(ctx.universeRoot, 'tree-clean-repo');
        mkdirSync(repo, { recursive: true });
        const g = (...args: string[]) => {
          const r = spawnSync('git', ['-c', 'user.email=sim@example.invalid', '-c', 'user.name=sim', ...args], { cwd: repo, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as NodeJS.ProcessEnv });
          if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
        };
        g('init', '-q'); writeFileSync(join(repo, 'run.ts'), 'export const x = 1;\n'); writeFileSync(join(repo, 'keep.ts'), 'k\n'); g('add', '.'); g('commit', '-q', '-m', 'base');
        const states: Record<string, boolean> = { committed: evidenceTreeClean(repo) };
        writeFileSync(join(repo, 'run.ts'), 'export const x = 2;\n'); states.modified = evidenceTreeClean(repo); g('checkout', '-q', '--', 'run.ts');
        writeFileSync(join(repo, 'scratch.ts'), 's\n'); states.untracked = evidenceTreeClean(repo); rmSync(join(repo, 'scratch.ts'));
        g('update-index', '--assume-unchanged', 'run.ts'); writeFileSync(join(repo, 'run.ts'), 'export const x = 3;\n'); states.assumeUnchanged = evidenceTreeClean(repo);
        g('update-index', '--no-assume-unchanged', 'run.ts'); g('checkout', '-q', '--', 'run.ts');
        g('update-index', '--skip-worktree', 'keep.ts'); writeFileSync(join(repo, 'keep.ts'), 'k2\n'); states.skipWorktree = evidenceTreeClean(repo);
        if (!states.committed || states.modified || states.untracked || states.assumeUnchanged || states.skipWorktree)
          return fail(`evidenceTreeClean misread a real repository: ${JSON.stringify(states)}`);
        // ...and the production defaults gate the run (r1c · no treeClean/headSha/cwd injection): defaultChecklistEvidenceRunDeps pointed
        //    at the dirty scratch repository refuses before anything runs or is written. Only the host routing is pinned (local · no
        //    registry → never a remote dispatch from the scene) and execute is a tripwire that must stay untouched.
        const live = defaultChecklistEvidenceRunDeps('sim', () => true, { treeRoot: repo });
        let executed = 0;
        const liveDeps: ChecklistEvidenceRunDeps = { ...live, localHost: () => 'sim', registryHosts: () => [], hostHealth: () => null,
          execute: () => { executed++; return { status: 0 }; } };
        const injected = (['treeClean', 'headSha', 'cwd', 'localTreeRunsTests'] as const).filter(k => liveDeps[k] !== live[k]);
        for (const [label, dirtyIt] of [
          ['modified', () => writeFileSync(join(repo, 'run.ts'), 'export const x = 9;\n')],
          ['assume-unchanged', () => { g('checkout', '-q', '--', 'run.ts'); g('update-index', '--assume-unchanged', 'run.ts'); writeFileSync(join(repo, 'run.ts'), 'export const x = 8;\n'); }],
        ] as const) {
          g('update-index', '--no-skip-worktree', 'keep.ts'); g('checkout', '-q', '--', 'keep.ts');
          dirtyIt();
          const cell = `TREE-FORM-REAL-${label.toUpperCase()}`;
          await add(cell, `bun bin/elanous.mjs sim run ${ref} --cell ${cell}`);
          let realRefusal = '';
          try { runChecklistEvidence(version, cell, liveDeps); } catch (e) { realRefusal = String(e); }
          if (injected.length || !realRefusal.includes('깨끗하지 않다') || executed !== 0 || (read(cell)!.evidence ?? '').includes('E4 '))
            return fail(`production defaults ran on a ${label} tree (injected ${injected.join(',') || 'none'} · executed ${executed} · ${realRefusal || 'no refusal'})`);
        }
        ctx.recorder.event('tree-clean-defaults', { injected: 0, executed, cases: ['modified', 'assume-unchanged'] });

        // ⑤'' r1 must 2: the command is matched as written — a leading/trailing newline or any control character is refused
        for (const command of [`\n${treeProof}`, `${treeProof}\n`, `${treeProof}\nrm -rf /`, `${treeProof}\r`, `${treeProof}\t`, `\u0000${treeProof}`]) {
          const result = parseEvidenceRunCommand(command);
          if (!('refused' in result) || !result.refused.includes('한 줄')) return fail(`a multi-line/control-char command was allowed: ${JSON.stringify(command)} → ${JSON.stringify(result)}`);
        }
        ctx.recorder.event('tree-guards', { dirty: true, newline: true });

        // ⑥ a malformed heads list keeps «eln» only — never a wider spelling
        const malformed = join(ctx.universeRoot, 'judging-heads.yaml');
        writeFileSync(malformed, 'evidence_command:\n  sim_heads:\n    - head: "bun bin/elanous.mjs; sh"\n      universe: tree\n  sim_run_options:\n    cell: identifier\n  sim_elan_options:\n    scene: identifier\n');
        const policy = loadEvidenceCommandPolicy(malformed);
        if (JSON.stringify(policy.simHeads) !== '[{"head":"eln"}]' || !('refused' in parseEvidenceRunCommand(treeProof, policy)))
          return fail(`a malformed sim_heads list widened the allow-list: ${JSON.stringify(policy.simHeads)}`);

        ctx.recorder.event('tree-sim-form', { local: line, remote: remoteLine });
        return { ok: true };
      } finally {
        if (previous) setElanousConfigDir(previous, previousSource);
        else resetElanousConfigDir();
      }
    },
  },
];
