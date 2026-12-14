import { writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { collectChecklistEvidenceStages, defaultChecklistEvidenceRunDeps, runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import { planTick, runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { emptyState, fileMemory } from '../../../judge-butler/memory.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simEvidenceLine } from '../../../judge-butler/done-when.js';
import { devVersion, evidenceCommandOf, judgeCellInput, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { runInIsolatedUniverse } from '../../../release-loop/checklist-evidence-run.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-EVIDENCE-ACCEPT-SIM-RUN',
  title: 'Registered simulations and persisted proof commands pass the checklist evidence door',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const fail = (diff: string) => ({ ok: false as const, diff });
    try {
      setElanousConfigDir(ctx.universeRoot, 'programmatic');
      const version = devVersion().split('-')[0]!;
      const id = ctx.scenarioId;
      const simKit = `eln sim run '${ctx.world}/${id}'`;
      const elan = 'eln sim elan brd --scene BRD-DENY-LIST';
      const title = 'Synthetic release checklist evidence';
      const marker = '완료 증거 명령: ';
      const legacy = 'bun test src/release-loop/checklist.test.ts';
      // the cell's title names another (legacy) command — the stored proof must win in the run and in the E4 stage alike
      const conflictingTitle = `${title} · 완료 경계 증거 명령: ${legacy}`;
      const contractFile = join(ctx.universeRoot, 'evidence-contract.json');
      const proof = { kind: 'sim', ref: 'supervisors/JUDGE-EVIDENCE-ACCEPT-SIM-RUN', status: 'exists' };
      writeFileSync(contractFile, JSON.stringify({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'Stored proof is accepted', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'Proof changes during execution; no receipt is written', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'Create a synthetic checklist cell', proof }] }));
      const program = new Command().exitOverride();
      registerReleaseCommands(program);
      await program.parseAsync(['release', 'checklist', '--version', version, 'add', id, conflictingTitle,
        '--contract', contractFile, '--proof-universe', 'sim', '--proof-command', elan], { from: 'user' });
      const readItem = () => listChecklist(version).items.find(item => item.id === id);

      if (evidenceCommandOf({ doneCriterion: marker + simKit }) !== simKit) return fail('SimKit marker was refused');
      const cell = readItem();
      if (!cell || evidenceCommandOf({ ...cell, doneCriterion: marker + simKit }) !== elan)
        return fail('Persisted elan proof did not take precedence over the criterion marker');

      const unsupported = `${simKit} --touched`;
      if (evidenceCommandOf({ doneCriterion: marker + unsupported }) !== null ||
          evidenceCommandOf({ title: '완료 경계 증거 명령: ' + unsupported, doneCriterion: marker + legacy }) !== legacy)
        return fail('The evidence allow-list changed the legacy refusal or test fallback');


      // the judge butler's own path: an «-E4» cell whose only command is its stored proof is planned for an E4 run
      // (first read and re-read share judgeCellInput); the same cell without the proof is counted as noCommand
      const e4Id = `${id}-E4`;
      await program.parseAsync(['release', 'checklist', '--version', version, 'add', e4Id, title,
        '--contract', contractFile, '--proof-universe', 'sim', '--proof-command', elan], { from: 'user' });
      const e4Item = listChecklist(version).items.find(item => item.id === e4Id)!;
      const view = (cells: ReturnType<typeof judgeCellInput>[]) => ({ now: new Date(), version, build: 'e'.repeat(40), cells, prFacts: new Map(), holds: [], blocks: [], hands: [] });
      const planned = planTick(view([judgeCellInput(e4Item)]), emptyState());
      const bare = { ...e4Item, doneProof: undefined };
      const unplanned = planTick(view([judgeCellInput(bare)]), emptyState());
      if (!planned.actions.some(a => a.kind === 'e4-attach' && a.cell === e4Id) || planned.e4.noCommand !== 0)
        return fail(`The judge butler did not plan an E4 run from the stored proof (${JSON.stringify(planned.e4)})`);
      if (unplanned.actions.some(a => a.kind === 'e4-attach') || unplanned.e4.noCommand !== 1)
        return fail('Without the stored proof the butler still planned an E4 run');

      const events: Record<string, unknown>[] = [];
      const host = 'sim';
      const baseDeps = (over: Partial<ChecklistEvidenceRunDeps>): ChecklistEvidenceRunDeps => ({
        hqWriteAllowed: () => true, readItem, localHost: () => host, registryHosts: () => [], headSha: () => null,
        dispatch: () => { throw new Error('unexpected remote dispatch'); },
        logDispatch: () => { throw new Error('unexpected remote dispatch log'); },
        remoteEventObserved: () => false, cwd: process.cwd(), execute: runInIsolatedUniverse,
        now: () => new Date(), runId: () => crypto.randomUUID(), log: event => events.push(event),
        appendEvidence: (_, item, evidence) => { setItem(version, item.id, { evidence }, host); }, ...over,
      });
      // the command changes while it runs → the success is not evidence for the new command (nothing appended)
      let swapped = false;
      const raced = runChecklistEvidence(version, id, baseDeps({
        readItem: () => { const i = readItem(); return i && swapped ? { ...i, doneProof: { universe: 'sim', command: legacy } } : i; },
        execute: () => { swapped = true; return { status: 0 }; },
        appendEvidence: () => { throw new Error('a receipt was appended for a command that changed mid-run'); },
      }));
      if (raced.rc !== 0 || raced.evidenceLine !== null) return fail('A run whose command changed mid-run still produced an evidence line');

      const receipt = runChecklistEvidence(version, id, baseDeps({}));
      const proved = readItem();
      if (receipt.rc !== 0 || receipt.command !== elan || !receipt.evidenceLine || !proved || simEvidenceLine(proved) !== receipt.evidenceLine ||
          !events.some(event => event.cellId === id && event.command === elan && event.rc === 0 && event.runId === receipt.runId))
        return fail(`Elan proof produced no bound successful receipt (rc ${receipt.rc} · ran ${receipt.command})`);
      // the E4 stage of the same conflicting cell names the command that ran (not the title's)
      const e4Stage = collectChecklistEvidenceStages(proved, () => ({ status: 1, stdout: '', stderr: '' })).find(stage => stage.id === 'E4');
      if (e4Stage?.verificationCommand !== elan) return fail(`E4 stage named ${e4Stage?.verificationCommand ?? 'nothing'}, the run executed ${elan}`);

      // the shipped ledger write guards the proof too: a re-read snapshot whose doneProof no longer matches the ledger is refused
      const before = readItem()!.evidence ?? '';
      let refused = false;
      try { defaultChecklistEvidenceRunDeps('sim', () => true).appendEvidence(version, { ...proved, doneProof: { universe: 'sim', command: legacy } }, 'stale proof line'); }
      catch { refused = true; }
      if (!refused || (readItem()!.evidence ?? '') !== before) return fail('The ledger write appended an E4 line under a changed proof');

      // the butler's tick: the planned E4 run for the proof-only «-E4» cell executes through runTick, re-reading the ledger cell
      const readE4 = () => listChecklist(version).items.find(item => item.id === e4Id);
      const ports = {
        memory: fileMemory(join(ctx.universeRoot, 'butler-mem')),
        merged: new Set<number>(),
        sign: () => { throw new Error('unexpected sign'); },
        readCell: (cellId: string) => { const i = listChecklist(version).items.find(item => item.id === cellId); return i ? judgeCellInput(i) : null; },
        freshFacts: () => new Map(),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        runEvidence: (cellId: string, v: string) => { const run = runChecklistEvidence(v, cellId, baseDeps({ readItem: (vv, ii) => listChecklist(vv).items.find(item => item.id === ii) })); return { rc: run.rc, out: run.command }; },
      } as unknown as ButlerPorts;
      const tick = await runTick(view([judgeCellInput(readE4()!)]), ports);
      const reread = readE4();
      if (tick.e4.tried !== 1 || tick.e4.ok !== 1 || !reread || !simEvidenceLine(reread)?.includes(`증거 명령: ${elan}`))
        return fail(`The judge butler's tick did not run the stored proof onto the cell (${JSON.stringify(tick.e4)})`);
      ctx.recorder.event('checklist-sim-evidence-accepted', { cell: id, simKit, elan, rc: receipt.rc });
      return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, previousSource);
      else resetElanousConfigDir();
    }
  },
}];
