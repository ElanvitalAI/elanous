import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import { lintStage } from '../../../kit/principles-lint/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' } as const;
const base: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'A synthetic request is accepted', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Repeated request', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a synthetic request', proof }],
};
const red = (diff: string) => ({ ok: false as const, reason: 'goal-contract', diff });

// Goal and review excerpts from the cited PR descriptions and review-over-strict comments.
const cases = [
  [43204, '7', 'Serialize watchdog dispatch per agent and track the detached child by PID and process birth identity alongside the existing graph lock.',
    ['Child stays in a synchronous call', 'reaper spawn failure', 'Windows has no reaper'], []],
  [43182, "≥4", "Can a spot run the existing mission lifecycle while HQ supplies the brain and opens the PR? Clean up the relay child process on tool timeout.",
    ['setsid child survives tool timeout', 'double fork escapes the process group', 'Inherited fd keeps the tool output open'], []],
  [43675, '3', 'One window: command and snapshot in, result out. A running job of a kind this desk does not know is reaped only when its runner is dead.',
    ['Unknown-kind job on another runner host or pid null stays running', 'Legacy job does not carry a timeout'], []],
  [43652, '≥2', 'Can the fleet pool place CLI work by host room and payer concurrency, then explain and recover from a failed start?',
    [], ['A successful CLI prompt returns its retained workspace on the execution host', 'Step tasks preserve execution order']],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CONTRACT-DOOR',
  title: 'Contract refusal and repair at goal, cell and launch doors',
  async run(ctx) {
    const check = (id: string, goal: string) => lintStage('launch', { subject: 'goal', id, evidenceTags: [], goalText: goal, contract: contractFromDocument(goal) });
    for (const [pr, observedBefore, goal, edges, core] of cases) {
      const before = check(String(pr), goal);
      if (!before.findings.some(f => f.level === 'refuse' && f.fix)) return red(`#${pr} original goal passed`);
      const claims = core.length ? core : [goal];
      const planned = (row: string) => ({ kind: 'sim' as const, status: 'new' as const, ref: `supervisors/REPLAY-${pr}-${row}` });
      const amended: GoalContract = { ...base, core: claims.map((claim, i) => ({ id: `C${i + 1}`, claim, security4: 'none', proof: planned(`C${i + 1}`) })),
        edges: (edges.length ? edges : ['Repeated request']).map((edge, i) => ({ id: `E${i + 1}`, case: edge, expect: 'fixed', proof: planned(`E${i + 1}`) })) };
      const after = check(String(pr), goal + '\n\n' + contractDocumentBlock(amended));
      if (after.policyProblems.length || after.findings.some(f => f.level === 'refuse')) return red(after.lines.join('\n'));
      // §5 charges one round per unresolved blocking finding outside the contract.
      const findings = [...core.map(text => ({ text, blocking: true })), ...edges.map(text => ({ text, blocking: false }))];
      const modeledRounds = (planned: readonly string[]) => 1 + findings.filter(f => f.blocking && !planned.includes(f.text)).length;
      ctx.recorder.event('goal-contract-review-rounds', { pr, observedBefore, before: modeledRounds([]), after: modeledRounds(amended.core.map(row => row.claim)), refusal: before.lines });
    }
    const spawn = check('spawn', 'Reap a child process after it times out');
    if (!spawn.findings.some(f => f.level === 'warn' && f.message.includes('setsid child') && f.message.includes('Windows'))) return red(spawn.lines.join('\n'));

    const previous = getElanousConfigDirOverride();
    const exitCode = process.exitCode;
    try {
      setElanousConfigDir(ctx.universeRoot, 'programmatic');
      const { registerReleaseCommands } = await import('../../../cli/release-cli.js');
      const release = new Command().exitOverride();
      registerReleaseCommands(release);
      const file = join(ctx.universeRoot, 'contract.yaml');
      writeFileSync(file, JSON.stringify(base));
      const args = ['release', 'checklist', '--version', '9.9.9'];
      let refused = '';
      try { await release.parseAsync([...args, 'add', 'NO-CONTRACT', 'A code goal', '--kind', 'code'], { from: 'user' }); }
      catch (error) { refused = String(error); }
      if (!refused.includes('core-edge-proof @cell-door') || listChecklist('9.9.9').items.length) return red(refused || 'Cell written before lint');
      await release.parseAsync([...args, 'add', 'WITH-CONTRACT', 'A code goal', '--kind', 'code', '--contract', file], { from: 'user' });
      if (listChecklist('9.9.9').items[0]?.contract?.core[0]?.id !== 'C1') return red('CLI contract did not persist');

      const bulk = join(ctx.universeRoot, 'bulk.jsonl');
      writeFileSync(bulk, JSON.stringify({ id: 'BULK-CONTRACT', title: 'Bulk goal', kind: 'code' }));
      await release.parseAsync([...args, 'add-bulk', '--file', bulk, '--contract', file], { from: 'user' });
      const invalid = { ...base, core: [{ ...base.core[0], proof: { ...proof, ref: 'supervisors/NO-SUCH-SCENE' } }] };
      writeFileSync(file, JSON.stringify(invalid));
      try {
        await release.parseAsync([...args, 'set', 'BULK-CONTRACT', '--contract', file], { from: 'user' });
        return red('Checklist set accepted a missing proof');
      } catch (error) {
        if (!String(error).includes('proof unavailable')) return red(String(error));
      }
      if (listChecklist('9.9.9').items.find(row => row.id === 'BULK-CONTRACT')?.contract?.core[0]?.proof.ref !== proof.ref) return red('Bulk contract was not stored or the refused set modified it');

      const { lintGoalFile } = await import('../../../self-implement/goal-author.js');
      if (!lintGoalFile('No contract', 'scene').some(f => f.level === 'ERROR' && f.message.includes('core-edge-proof @goal'))) return red('Goal author accepted a missing contract');
      if (lintGoalFile(contractDocumentBlock(base), 'scene').some(f => f.level === 'ERROR' && f.message.includes('core-edge-proof @goal'))) return red('Goal author refused the valid contract');

      const { registerFleetCommands } = await import('../../../cli/fleet-cli.js');
      const fleet = new Command().exitOverride();
      registerFleetCommands(fleet);
      writeFileSync(bulk, JSON.stringify([{ id: 'refused', goal: 'No proof' }, { id: 'accepted', goal: 'Synthetic task', contract: base }]));
      const log = console.log;
      const fleetLines: string[] = [];
      console.log = (...lines: string[]) => { fleetLines.push(lines.join(' ')); };
      try {
        await fleet.parseAsync(['fleet', 'batch', '--goals-file', bulk, '--dry-run'], { from: 'user' });
      } finally { console.log = log; }
      if (!fleetLines.some(line => line.includes('[refused] refused') && line.includes('core-edge-proof @launch'))
        || !fleetLines.some(line => line.includes('[planned] accepted'))) return red(fleetLines.join('\n'));

      const mission = new Command().exitOverride();
      let errors = '', output = '';
      registerMissionOutCommand(mission, { error: line => { errors += line; }, write: line => { output += line; } });
      const launch = ['mission', 'run', '--agent', 'codex', '--out', join(ctx.universeRoot, 'result'), '--dry-run', '--json', '--prompt'];
      await mission.parseAsync([...launch, 'Missing contract'], { from: 'user' });
      const refusal = JSON.parse(output);
      if (!refusal.refused || !refusal.reason.includes('core-edge-proof @launch') || refusal.missionId) return red(output || errors);
      output = '';
      process.exitCode = 0;
      await mission.parseAsync([...launch, contractDocumentBlock(base)], { from: 'user' });
      if (!output.includes('"resolved":true')) return red(output || errors);
      ctx.recorder.event('goal-contract-doors', { cellRefused: true, cellStored: true, goalRefused: true, fleetMixed: true, missionRefused: true, missionResolved: true });
      return { ok: true };
    } finally {
      process.exitCode = exitCode;
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, 'programmatic');
    }
  },
}];
