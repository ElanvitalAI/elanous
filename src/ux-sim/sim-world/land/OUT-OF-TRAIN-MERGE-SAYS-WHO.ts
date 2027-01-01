import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseOutOfTrainPolicy } from '../../../kit/out-of-train-merge/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { OUT_OF_TRAIN_POLICY_PATH } from '../../../loop-agent/v3/out-of-train-merge-door.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;

const git = (repo: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim',
      GIT_AUTHOR_EMAIL: 'sim@example.invalid',
      GIT_COMMITTER_NAME: 'sim',
      GIT_COMMITTER_EMAIL: 'sim@example.invalid',
      ...env,
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OUT-OF-TRAIN-MERGE-SAYS-WHO',
  title: 'Out-of-train alerts name who merged and which server (or not known), and exempt pure version commits only',
  async run(ctx) {
    const { policy } = parseOutOfTrainPolicy(readFileSync(OUT_OF_TRAIN_POLICY_PATH, 'utf8'));
    if (!policy) return simWorldFailure('policy-refused', 'out-of-train-merge policy refused');
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const lg = join(stateRoot, 'land-graph');
    const trainReceipts = join(lg, 'train-receipts');
    const butlerDir = join(stateRoot, 'loop-agents', 'judge-butler');
    mkdirSync(repo, { recursive: true });
    mkdirSync(trainReceipts, { recursive: true });
    mkdirSync(butlerDir, { recursive: true });

    const seed = ctx.seed ?? 1;
    const whoPr = `pr-merger-${seed}`;
    const serverA = `build-server-${seed}`;
    const committerSpoof = `spoof-committer-${seed}`;
    const committerEdge = `edge-committer-${seed}`;

    const T0 = Date.parse('2026-12-28T00:00:00Z') + seed * MIN;
    git(repo, ['init', '-q', '-b', 'main']);

    const commitFiles = (subject: string, files: Record<string, string>, dateMs: number, committer?: string) => {
      for (const [rel, content] of Object.entries(files)) {
        const full = join(repo, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
      git(repo, ['add', '.']);
      const date = `@${Math.floor(dateMs / 1000)} +0000`;
      const env: Record<string, string> = { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
      if (committer) {
        env.GIT_COMMITTER_NAME = committer;
        env.GIT_AUTHOR_NAME = committer;
      }
      git(repo, ['commit', '-q', '-m', subject], env);
      git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      return git(repo, ['rev-parse', 'HEAD']);
    };

    const ledgerRow = (pr: number) => `${JSON.stringify({ at: new Date(T0).toISOString(), mode: 'live', pr, head: 'a'.repeat(40), event: 'landed' })}\n`;
    writeFileSync(join(lg, 'ledger.jsonl'), ledgerRow(101));
    writeFileSync(join(lg, 'train.jsonl'), '');
    writeFileSync(join(butlerDir, 'pr-meta.json'), JSON.stringify({
      201: { mergedBy: { login: whoPr } },
    }));

    const card = loadCard(policy.carrier);
    mkdirSync(agentHome(stateRoot, card.id), { recursive: true });
    const mails: { key: string; to: string; body: string }[] = [];
    const keys = new Set<string>();
    const post = (key: string, to: string, body: string) => {
      if (keys.has(key)) return null;
      keys.add(key);
      mails.push({ key, to, body });
      return mails.length;
    };

    const prevRepo = process.env.ELANOUS_REPO;
    process.env.ELANOUS_REPO = repo;
    try {
      const body = createObligationBody({ stateRoot, card }, { ...liveObligationDeps({ stateRoot, card }), post });
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post, beat: () => {} };
      const tick = async (min: number) => { await supervisorTick(card, body, ports, new Date(T0 + min * MIN)); };
      const alerts = () => mails.filter(m => m.key.startsWith('out-of-train:'));

      // Baseline in-train commit
      commitFiles('feat: through the train (#101)', { 'src/base.ts': 'export const base = 1;\n' }, T0 - 120 * MIN);
      await tick(0);

      // 1. Merge by hand (PR #201 outside ledger, with PR login and landing receipt)
      const handPr = commitFiles('fix: hand merge (#201)', { 'src/hand.ts': `export const hand = ${seed};\n` }, T0, 'GitHub');
      writeFileSync(join(trainReceipts, `${handPr.slice(0, 12)}.json`), JSON.stringify({
        status: 'passed', commit: handPr, prs: [201], host: serverA,
      }));

      // 2. Pure version commit (subject matches version commit AND changes version files only) -> exempt
      const versionOk = commitFiles(
        'version: 0.4.31-dev.0 (#202)',
        {
          'package.json': '{"name":"elanous","version":"0.4.31-dev.0"}\n',
          'server.json': '{"version":"0.4.31-dev.0"}\n',
          'integrations/acp-registry/elanous/agent.json': '{"version":"0.4.31-dev.0"}\n',
          'release/0.4.31-draft.md': '# Elanous 0.4.31\n',
        },
        T0,
        'release-bot',
      );

      // 3. Version-named commit that ALSO changes a source file -> NOT exempt, alerted with committer & server not known
      const versionSpoof = commitFiles(
        'version: 0.4.32-dev.0',
        {
          'package.json': '{"name":"elanous","version":"0.4.32-dev.0"}\n',
          'src/extra.ts': 'export const extra = true;\n',
        },
        T0,
        committerSpoof,
      );

      // 4. E1: Merge by hand whose receipt cannot be read (corrupt JSON) -> alert still goes out and says «server not known»
      const handBadReceipt = commitFiles('hotfix: corrupt receipt merge', { 'src/edge.ts': 'export const edge = 1;\n' }, T0, committerEdge);
      writeFileSync(join(trainReceipts, `${handBadReceipt.slice(0, 12)}.json`), '{broken-json');

      await tick(1);
      await tick(1 + policy.graceMin + 1);

      const gotKeys = alerts().map(m => m.key.replace('out-of-train:', '')).sort();
      const wantKeys = [handPr, versionSpoof, handBadReceipt].sort();
      if (JSON.stringify(gotKeys) !== JSON.stringify(wantKeys)) {
        return simWorldFailure('wrong-alert-set', `alerts=${JSON.stringify(gotKeys)} want=${JSON.stringify(wantKeys)} versionOk=${versionOk.slice(0, 8)}`);
      }

      const handAlert = alerts().find(m => m.key.endsWith(handPr))!;
      if (!handAlert.body.includes(whoPr) || !handAlert.body.includes(serverA)) {
        return simWorldFailure('missing-who-or-server', `handAlert=${handAlert.body}`);
      }

      const spoofAlert = alerts().find(m => m.key.endsWith(versionSpoof))!;
      if (!spoofAlert.body.includes(committerSpoof) || !spoofAlert.body.includes('server not known')) {
        return simWorldFailure('missing-spoof-who-or-server', `spoofAlert=${spoofAlert.body}`);
      }

      const edgeAlert = alerts().find(m => m.key.endsWith(handBadReceipt))!;
      if (!edgeAlert.body.includes(committerEdge) || !edgeAlert.body.includes('server not known')) {
        return simWorldFailure('edge-unreadable-receipt', `edgeAlert=${edgeAlert.body}`);
      }

      ctx.recorder.event('land.out-of-train-merge-says-who', {
        seed,
        alerted: alerts().length,
        versionExempt: true,
        whoPr,
        serverA,
      });
      return { ok: true };
    } finally {
      if (prevRepo === undefined) delete process.env.ELANOUS_REPO;
      else process.env.ELANOUS_REPO = prevRepo;
    }
  },
}];
