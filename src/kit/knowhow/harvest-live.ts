import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { hqLocalHostName } from '../../hq/hq.js';
import { elanousCliArgv, runtimeRoot } from '../../instance/cli-bin.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import { liveLandRepo } from '../../land-graph/land-repo.js';
import { shellQuoteRemote } from '../../ssh/ssh-fs.js';
import { execOnHost } from '../host-exec/index.js';
import { resourceFacts } from '../resource-facts/index.js';
import { harvestFleet, type LearnedPacks } from './harvest.js';

/**
 * TRIGGER-TRIAGE-1209: the harvest commits from a scratch checkout under a cmd recipe — no seat cwd and no run id
 * in env, so `eln git commit` added no trailers and `eln git push` refused it (attribution enforced since 12-07).
 * The commit is machine-authored by this daily graph: name its runtime (harness).
 */
export function harvestGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, ELANOUS_AUTHOR_RUNTIME: env.ELANOUS_AUTHOR_RUNTIME || 'harness' };
}

interface HarvestPolicy {
  first_card_number: number;
  pack_directory: string;
  ledger: string;
  learned_file: string;
  branch_prefix: string;
  read_timeout_ms: number;
  read_max_bytes: number;
  publish_timeout_ms: number;
}

function readIfPresent(path: string) {
  try { return readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

function localPacks(root: string, relative: string): LearnedPacks {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  return Object.fromEntries(entries.filter(e => e.isDirectory()).map(e => [e.name, readIfPresent(join(root, e.name, relative))]));
}

// A bounded, read-only transport for the existing per-agent learned file.
const remoteRead = `import json, os, sys
from pathlib import Path
root = Path(os.environ.get("ELANOUS_STATE_DIR") or os.environ.get("ELANOUS_CONFIG_DIR") or Path.home() / sys.argv[1]) / sys.argv[2]
packs = {}
for folder in root.iterdir() if root.exists() else ():
    if not folder.is_dir() or folder.is_symlink():
        continue
    try:
        packs[folder.name] = (folder / sys.argv[3]).read_text(encoding="utf-8")
    except FileNotFoundError:
        pass
print(json.dumps(packs))`;

export function runDailyHarvest() {
  const stateRoot = effectiveInstanceRoot();
  const policy = parse(readFileSync(join(runtimeRoot(), 'graphs/policies/knowhow-harvest.yaml'), 'utf8')) as HarvestPolicy;
  const now = new Date();
  const logFile = join(stateRoot, 'loops', 'knowhow-harvest.jsonl');
  const record = (row: Record<string, unknown>) => {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, JSON.stringify({ at: now.toISOString(), ...row }) + '\n');
    return row;
  };
  const { root, slug } = liveLandRepo();
  if (!root || !slug) throw new Error('The repository for knowhow harvest could not be resolved');
  const branch = policy.branch_prefix + now.toISOString().slice(0, 10);
  const base = 'main';
  const gh = (args: string[], cwd = root) => {
    const result = runGhCliWithResult([...args, '--repo', slug], { cwd, timeoutMs: policy.publish_timeout_ms });
    if (!result.ok) throw new Error(`GitHub command failed (${args.slice(0, 2).join(' ')})`);
    return result.stdout.toString('utf8').trim();
  };
  const list = (args: string[]) => JSON.parse(gh(['pr', 'list', ...args, '--json', 'headRefName,url'])) as Array<{ headRefName: string; url: string }>;
  const title = '[T] docs: Preserve learned operating knowledge';
  const existing = list(['--state', 'all', '--head', branch]).find(pr => pr.headRefName === branch)
    ?? list(['--state', 'open', '--search', '"Preserve learned operating knowledge" in:title']).find(pr => pr.headRefName.startsWith(policy.branch_prefix));
  if (existing) return record({ outcome: 'ok', pr: existing.url, pending: true });

  const [cli, ...pre] = elanousCliArgv();
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync(cli!, [...pre, 'git', ...args], { cwd, encoding: 'utf8', timeout: policy.publish_timeout_ms, env: harvestGitEnv(process.env) });
    if (result.status !== 0) throw new Error(`Git command failed (${args[0]}): ${(result.stderr || result.error?.message || '').trim()}`);
  };
  const open = (body: string) => gh(['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', body]);
  const readGit = gitAt(root, { timeoutMs: policy.publish_timeout_ms });
  const pushed = readGit(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
  if (pushed.status !== 0) throw new Error('Could not check the harvest branch on origin');
  if (pushed.stdout.trim()) {
    const pr = open('## Situation\nOperating knowledge is stored on individual hosts.\n\n## Complication\nA move can leave it behind.\n\n## Question\nHow can it be reused?\n\n## Answer\nRecover the previously pushed harvest. Each card has a row in the harvest ledger.\n\nCell: KNOWHOW-HARVEST-DAILY');
    return record({ outcome: 'ok', pr, recovered: true });
  }

  git(root, 'fetch', '--no-tags', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`);
  const scratch = mkdtempSync(join(stateRoot, 'knowhow-harvest-'));
  const checkout = join(scratch, 'checkout');
  let registered = false;
  try {
    git(root, 'worktree', 'add', '--detach', checkout, 'origin/' + base);
    registered = true;
    const packRoot = join(checkout, policy.pack_directory);
    // Use the checked-out agent definitions as the allowlist for writes, including agents with no seed yet.
    const seeds = Object.fromEntries(readdirSync(packRoot, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^[a-z][a-z0-9-]*$/u.test(e.name))
      .filter(e => readdirSync(join(packRoot, e.name)).some(f => ['agent.yaml', 'goal.yaml', 'knowhow.md'].includes(f)))
      .map(e => [e.name, readIfPresent(join(packRoot, e.name, 'knowhow.md'))]));
    const facts = resourceFacts();
    const local = hqLocalHostName();
    const stateDirectory = 'loop-agents';
    const hosts = [local, ...facts.hosts.map(h => h.host).filter(h => h.toLowerCase() !== local.toLowerCase())];
    const read = (host: string): LearnedPacks => {
      if (host === local) return localPacks(join(stateRoot, stateDirectory), policy.learned_file);
      const args = [remoteRead, basename(prodInstanceRoot()), stateDirectory, policy.learned_file];
      const receipt = execOnHost({
        host, allowUnroutedHost: true, command: `python3 -c ${args.map(shellQuoteRemote).join(' ')}`,
        timeoutMs: policy.read_timeout_ms, maxOutputBytes: policy.read_max_bytes,
      }, { facts });
      if (receipt.status !== 'ok' || receipt.stdoutTruncated) throw new Error('Learned cards could not be read');
      return JSON.parse(receipt.stdout) as LearnedPacks;
    };
    const result = harvestFleet(seeds, hosts, read, (plan, unavailable) => {
      const files: string[] = [];
      for (const [agent, content] of Object.entries(plan.packs)) {
        const file = join(policy.pack_directory, agent, 'knowhow.md');
        writeFileSync(join(checkout, file), content);
        files.push(file);
      }
      appendFileSync(join(checkout, policy.ledger), plan.rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      git(checkout, 'add', '--', ...files, policy.ledger);
      git(checkout, 'commit', '-m', 'docs: Preserve learned operating knowledge');
      git(checkout, 'push', 'origin', `HEAD:refs/heads/${branch}`);
      return open(`## Situation\nLoop agents record operating lessons on their hosts.\n\n## Complication\nA host move can leave those lessons behind.\n\n## Question\nHow can agents reuse what the fleet learned?\n\n## Answer\nPreserve ${plan.rows.length} distinct cards in the repository and record their sources in the harvest ledger. Hosts are reread every day.\n\nUnavailable hosts: ${unavailable.join(', ') || 'None'}\n\nCell: KNOWHOW-HARVEST-DAILY\n\n«사용자에게 무엇» What the system learns operating itself is kept and reused after a move or restart.\n\n«지도 갱신 메모: 없음»`);
    }, policy.first_card_number, now);
    return record({ outcome: result.unavailable.length ? 'fail' : 'ok', ...result });
  } finally {
    // Let git remove its registered checkout before removing the empty scratch directory.
    if (registered) git(root, 'worktree', 'remove', '--force', checkout);
    rmSync(scratch, { recursive: true });
  }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(runDailyHarvest())); } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
  }
}
