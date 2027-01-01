import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function runProofTest(repo: string, testPath: string, root: string) {
  return spawnSync(process.execPath, ['test', testPath, '--test-name-pattern', '^CLEAR-FU-49193 proof scene runs$'], { cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, TMPDIR: root } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490294',
  title: 'CLEAR-FU proof is discoverable and E4 resumes',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const testPath = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
    if (!existsSync(join(repo, testPath)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return simWorldFailure('C1: CLEAR-FU proof test or scene registration missing');
    const test = runProofTest(repo, testPath, ctx.universeRoot);
    if (test.status !== 0 || !test.stderr.includes('1 pass'))
      return simWorldFailure('C1: CLEAR-FU proof test did not pass', `${test.stdout}\n${test.stderr}`);
    // Use an isolated real mail store and the production TC intake.
    const state = join(ctx.universeRoot, 'mail-to-hand');
    const bin = join(state, 'bin');
    mkdirSync(bin, { recursive: true });
    const launcher = join(bin, 'eln');
    writeFileSync(join(state, 'config.json'), JSON.stringify({ hq: { arbiter: 'local', seenGenerationFile: join(state, 'seen-generation') } }));
    const command = join(state, 'command.ts');
    writeFileSync(command, `import { spawnElanous } from ${JSON.stringify(join(repo, 'src/instance/spawn-elanous.ts'))};\nconst child = spawnElanous(['--config-dir', ${JSON.stringify(state)}, ...process.argv.slice(2)], { stateDir: ${JSON.stringify(state)}, stdio: 'inherit' });\nchild.on('close', code => process.exit(code ?? 1));\n`);
    writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(command)} "$@"\n`, { mode: 0o755 });
    const storePath = join(state, 'mail.sqlite');
    const store = new MsgStore(storePath, { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
    const message = '[scene-missing] CLEAR-FU-49193@5b4331950b34e4edc2584011a58b9334926df49f — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    try {
      store.db.run("INSERT INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 490293)");
      const posted = store.post({ from: 'REVIEW-LOOP', to: 'TC', kind: 'request', intent: 'request', body: message });
      if (posted.id !== 490294) return simWorldFailure('U1: synthetic mail id mismatch', String(posted.id));
    } finally { store.close(); }
    const prev = { state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, path: process.env.PATH, home: process.env.HOME };
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.PATH = `${bin}:${prev.path ?? ''}`;
    process.env.HOME = state;
    try {
      const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
      if (!spec) return simWorldFailure('U1: TC organ unavailable');
      const port = liveOrganMail(storePath);
      const first = intakeOrganMail(spec, 'tc', state, new Date(), port);
      const second = intakeOrganMail(spec, 'tc', state, new Date(), port);
      const rows = listChecklist('0.4.25', state).items.filter(i => i.id === 'TC-MAIL-490294');
      // One cell per cause (MAIL-CELL-BY-CAUSE): a mail whose cause no rule names makes no cell. It is written down once, open, with an owner.
      const ledger = readFileSync(prescriptionsPath(state, 'tc'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
      const mine = ledger.filter(r => r.id === 'tc:mail#490294');
      if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || second.rows.length !== 0 || rows.length !== 0
        || mine.length === 0 || mine.length !== ledger.length || mine.some(r => r.status !== 'open' || r.mail !== 490294 || !r.actor || r.why !== 'cause not known')
        || !mine.some(r => r.receipt === true))
        return simWorldFailure('U1: mail of unknown cause was not kept once, open and with an owner', JSON.stringify({ first, second, rows, ledger }));
    } finally {
      if (prev.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev.state;
      if (prev.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = prev.source;
      if (prev.path === undefined) delete process.env.PATH; else process.env.PATH = prev.path;
      if (prev.home === undefined) delete process.env.HOME; else process.env.HOME = prev.home;
    }
    const result = await exercise(join(ctx.universeRoot, 'e4-resume'), ctx.seed, { cell: `SYNTH-E4-${ctx.seed}`, head: '5b4331950b34e4edc2584011a58b9334926df49f', path: testPath });
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return simWorldFailure('C1: E4 did not hold and resume on head or scene', JSON.stringify(result));
    return { ok: true };
  },
}];
