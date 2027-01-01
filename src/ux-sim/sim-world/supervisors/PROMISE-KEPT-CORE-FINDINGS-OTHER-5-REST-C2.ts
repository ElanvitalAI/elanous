import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { decideMainLineageLanding, repairMainLineage } from '../../../land-graph/main-lineage-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as deliveredScenarios } from './core-findings-other-5-rest-c2.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function mergeBase(cwd: string): { readonly status: number | null; readonly stdout: string } {
  const result = spawnSync('git', ['merge-base', 'origin/main', 'HEAD'], { cwd, encoding: 'utf8' });
  return { status: result.status, stdout: String(result.stdout ?? '').trim() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2',
  title: 'The TC mail door repairs a genuinely unrelated canonical main lineage',
  async run(ctx) {
    const canonical = join(ctx.universeRoot, 'canonical');
    const topic = join(ctx.universeRoot, 'topic');
    const remote = join(ctx.universeRoot, 'topic-remote.git');
    const checkout = join(ctx.universeRoot, 'checkout');
    mkdirSync(canonical, { recursive: true });
    mkdirSync(topic, { recursive: true });

    git(canonical, 'init', '-q', '-b', 'main');
    git(canonical, 'config', 'user.name', 'Synthetic Canonical');
    git(canonical, 'config', 'user.email', 'canonical@example.invalid');
    writeFileSync(join(canonical, 'canonical.txt'), 'canonical\n');
    git(canonical, 'add', 'canonical.txt');
    git(canonical, '-c', 'user.name=Synthetic Canonical', '-c', 'user.email=canonical@example.invalid', 'commit', '-qm', 'canonical root');
    const canonicalSha = git(canonical, 'rev-parse', 'HEAD');

    git(topic, 'init', '-q', '-b', 'topic');
    git(topic, 'config', 'user.name', 'Synthetic Topic');
    git(topic, 'config', 'user.email', 'topic@example.invalid');
    writeFileSync(join(topic, 'topic.txt'), 'topic\n');
    git(topic, 'add', 'topic.txt');
    git(topic, '-c', 'user.name=Synthetic Topic', '-c', 'user.email=topic@example.invalid', 'commit', '-qm', 'topic root');
    const topicSha = git(topic, 'rev-parse', 'HEAD');
    git(topic, 'clone', '-q', '--bare', '.', remote);
    git(ctx.universeRoot, 'clone', '-q', '--branch', 'topic', `file://${remote}`, checkout);
    git(checkout, 'config', 'user.name', 'Synthetic Topic');
    git(checkout, 'config', 'user.email', 'topic@example.invalid');
    git(checkout, 'remote', 'add', 'canonical', `file://${canonical}`);
    git(checkout, 'fetch', '-q', 'canonical', 'main:refs/remotes/origin/main');

    const body = `[TRAIN-MANAGER → L0 TC] HAND-08 mail#484827: GitHub origin/main(${canonicalSha}) and existing lineage(${topicSha}) have unrelated histories; pregate merge-main git exit=128(MAIN_MERGE_CONFLICT), lands 0 in 60 min, Main verification main_status_stale. Canonical main lineage and landing-blocking decision required.`;
    if (mergeBase(checkout).status === 0) return simWorldFailure('fixture unexpectedly has a merge base before repair');

    const deliveredRoot = join(ctx.universeRoot, 'delivered');
    mkdirSync(deliveredRoot, { recursive: true });
    const delivered = await deliveredScenarios[0]!.run({ ...ctx, universeRoot: deliveredRoot });
    if (!delivered.ok) return delivered;

    const policy = Bun.YAML.parse(readFileSync('graphs/policies/coordinator-organs.yaml', 'utf8')) as { mail_route: { goal_cell: { causes: Array<{ id: string; measure: string }> } } };
    const measure = policy.mail_route.goal_cell.causes.find(cause => cause.id === 'MAIN-LINEAGE-UNRELATED-HISTORIES')?.measure;
    if (!measure) return simWorldFailure('expected lineage measure in policy, observed none');
    const runMeasure = () => spawnSync('sh', ['-c', measure], { cwd: checkout, encoding: 'utf8' }).status;
    const beforeMeasure = runMeasure();
    if (beforeMeasure !== 1) return simWorldFailure(`expected unrelated lineage measure exit 1, observed ${beforeMeasure}`);

    // Exercise the actual pregate merge stage, not just the mail door or its measure.
    // The runner records each real Git command and preserves pregate's failure semantics.
    const gateScript = `import importlib.util, subprocess, sys
spec = importlib.util.spec_from_file_location('pregate', sys.argv[1])
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
def run(name, command, cwd):
    result = subprocess.run(command, cwd=cwd, capture_output=True, text=True)
    if result.returncode: raise RuntimeError(name + '_RED: ' + result.stderr)
try:
    p.merge_origin_main(sys.argv[2], run)
except RuntimeError as exc:
    print(str(exc))
    sys.exit(1)
print('GREEN')`;
    const runGate = () => spawnSync('python3', ['-c', gateScript, join(process.cwd(), 'seat-state/RES/tools/pregate.py'), checkout], { encoding: 'utf8' });

    const spec = loadOrgans().find(organ => organ.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 484827, from: 'TRAIN-MANAGER', kind: 'request', body }];
    const decisions: string[] = [];
    let filed = 0;
    let repairEnabled = false;
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const index = box.findIndex(mail => mail.id === id); if (index >= 0) box.splice(index, 1); },
      mainLineageDecision: (mailBody, enabled) => {
        const decision = decideMainLineageLanding(mailBody, enabled && repairEnabled, {
          repair: facts => repairMainLineage(checkout, facts),
        });
        decisions.push(`${decision.status}:${decision.repaired}`);
        return decision;
      },
      fileGoal: cell => { filed++; return cell; },
    };

    const disabled = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-30T00:00:00Z'), port);
    if (disabled.read !== 1 || filed !== 0 || box.length !== 1 || decisions[0] !== 'RED:false' || mergeBase(checkout).status === 0)
      return simWorldFailure(JSON.stringify({ disabled, filed, unread: box.length, decisions }), 'repair-disabled entry did not stay RED against unrelated histories');
    const blockedGate = runGate();
    if (blockedGate.status !== 1 || !blockedGate.stdout.includes('MAIN_MERGE_CONFLICT'))
      return simWorldFailure(`expected unrelated histories to block pregate, observed ${JSON.stringify({ status: blockedGate.status, stdout: blockedGate.stdout, stderr: blockedGate.stderr })}`);

    repairEnabled = true;
    const enabled = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-30T00:00:00Z'), port);
    const restored = mergeBase(checkout);
    if (Number(enabled.read) !== 1 || Number(filed) !== 1 || Number(box.length) !== 0 || JSON.stringify(decisions) !== '["RED:false","GREEN:true"]' ||
        Number(restored.status) !== 0 || restored.stdout !== canonicalSha)
      return simWorldFailure(JSON.stringify({ enabled, filed, unread: box.length, decisions, mergeBase: restored }), 'repair-enabled entry did not restore canonical lineage');

    const afterMeasure = runMeasure();
    if (afterMeasure !== 0) return simWorldFailure(`expected repaired lineage measure exit 0, observed ${afterMeasure}`);
    const repairedGate = runGate();
    if (repairedGate.status !== 0 || !repairedGate.stdout.includes('GREEN'))
      return simWorldFailure(`expected repaired history to pass pregate, observed ${JSON.stringify({ status: repairedGate.status, stdout: repairedGate.stdout, stderr: repairedGate.stderr })}`);

    // Main went on and the checkout is only behind: its history is shared, so the repair leaves it alone.
    writeFileSync(join(canonical, 'new-main.txt'), 'new main\n');
    git(canonical, 'add', 'new-main.txt');
    git(canonical, 'commit', '-qm', 'advance canonical');
    const advancedMain = git(canonical, 'rev-parse', 'HEAD');
    git(checkout, 'fetch', '-q', 'canonical', 'main:refs/remotes/origin/main');
    const oldHead = git(checkout, 'rev-parse', 'HEAD');
    const divergent = repairMainLineage(checkout, { canonicalMain: advancedMain, previousLineage: oldHead, unrelatedHistories: true });
    const headAfter = git(checkout, 'rev-parse', 'HEAD');
    if (!divergent.ok || headAfter !== oldHead)
      return simWorldFailure(`expected a checkout that is only behind to keep its head, observed ${JSON.stringify({ divergent, oldHead, headAfter })}`);

    ctx.recorder.event('promise-kept-c2-lineage', {
      seed: ctx.seed,
      repairDisabled: 'RED',
      repairEnabled: 'GREEN',
      canonicalMain: canonicalSha,
      repairedMergeBase: restored.stdout,
    });
    return { ok: true };
  },
}];
