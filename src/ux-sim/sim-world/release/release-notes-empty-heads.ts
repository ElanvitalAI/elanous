import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageReleaseNotes } from '../../../cli/release-cli.js';
import { createRun, loadRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.16';
const PREVIOUS = '0.4.15';
const TIME = '2026-12-14T12:00:00Z';
const CLOCK = { rehearsalAt: '2026-12-14T10:00:00Z', cutAt: '2026-12-14T11:00:00Z', publishAt: TIME };
const DRAFT = '# Elanous 0.4.16\n\n## What you get\n<!-- pending -->\n\n## Fix\n';
const SUMMARY = '- The desktop reconnects after sleep.';
const CHANGES = ['Improve desktop reconnect', 'Restore the connection after sleep', 'Keep reconnect status visible'];
const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_DATE: TIME, GIT_COMMITTER_DATE: TIME, LC_ALL: 'C' };

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
}

type Sample = 'normal' | 'empty' | 'customer' | 'path' | 'secret' | 'unchanged' | 'not-yet' | 'only-not-yet';

async function drive(root: string, sample: Sample) {
  const repo = join(root, 'repo');
  const notesFile = join(root, 'draft.md');
  const prepDir = join(root, 'prepared');
  const redactionsPath = join(root, 'redactions.tsv');
  mkdirSync(join(repo, 'release'), { recursive: true });
  writeFileSync(redactionsPath, 'Example Customer\tCustomer\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Release simulation');
  git(repo, 'config', 'user.email', 'simulation@example.invalid');
  const commit = (file: string, data: string, subject: string) => {
    writeFileSync(join(repo, file), data);
    git(repo, 'add', file);
    git(repo, 'commit', '-qm', subject);
  };
  commit(`release/${VERSION}-draft.md`, DRAFT, 'Seed version draft');
  commit('release/next.md', '## What you get\n- Benefit from another version.\n', 'Seed next version');
  const base = git(repo, 'rev-parse', 'HEAD');
  const receiptDir = join(root, 'release', PREVIOUS);
  mkdirSync(receiptDir, { recursive: true });
  writeFileSync(join(receiptDir, 'release.json'), JSON.stringify({ version: PREVIOUS, publishedAt: TIME, sourceCommit: base }));
  if (sample !== 'unchanged') {
    for (const title of CHANGES) commit('desktop.ts', `// ${title}\n`, title);
  }
  commit('package.json', JSON.stringify({ version: VERSION }), `release: ${VERSION}`);
  const cutSha = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'cut.sha'), cutSha + '\n');
  commit(`release/${VERSION}-draft.md`, '## What you get\n- Main advanced after the cut.\n', 'Unrelated main advance');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

  const now = () => new Date(TIME);
  const planOptions = { repo, worktree: repo, instanceRoot: root, seatState: root, railHqHost: null, pregateHosts: [] };
  createRun(root, { version: VERSION, clock: CLOCK, quick: true, notesFile, prepDir }, now(), planOptions);
  markDone(root, VERSION, 'cut', 'REL', cutSha, now(), planOptions);
  const started: string[] = [];
  const cards: string[] = [];
  const prompts: string[] = [];
  const jobs: Promise<void>[] = [];
  let failure = '';
  let commits: number | undefined;
  let graphRunId: string | undefined;
  const output: Record<Sample, string> = {
    normal: SUMMARY, empty: '<!-- nothing -->', customer: '- Improved support for Example Customer.',
    path: '- Inspect /Users/host-a/private/logs.', secret: '- Use Authorization: Bearer sample_secret_value_0123456789.', unchanged: '',
    // The first sentence is the public 0.4.23 text.
    'not-yet': '- Use the browser from chat and other tools to navigate pages, record demonstrations, and replay them as recipes. Page and destination checks help prevent actions on untrusted sites.\n- The desktop reconnects after sleep.',
    'only-not-yet': '- Run a recorded recipe again with one click.',
  };
  const deps: ExecDeps = {
    stateRoot: root, planOptions, now, mode: () => 'live', detect: async () => null, alive: () => false,
    post: (to, _kind, body) => { if (to === 'OP') cards.push(body); return 'simulation'; },
    probes: {
      now, watch: async () => null, mtimeMs: () => null,
      readJson: () => ({ ok: true, sha: cutSha }),
      readLines: () => [JSON.stringify({ poll: `${VERSION}:L-3`, voter: 'OP', answer: 'GO', sha: cutSha, evidence: 'Simulation' })],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null,
    },
    start(step, cmd, logPath, rcPath) {
      started.push(step.id);
      writeFileSync(logPath, '');
      if (step.id === 'notes' && cmd.includes('release notes --stage-version')) {
        // Expand the planned shell command and run the CLI implementation with a simulated provider transport.
        const shell = spawnSync('sh', ['-c', `bun() { printf '%s\\0' "$@"; }; ${cmd}`],
          { cwd: repo, encoding: 'utf8', env: GIT_ENV });
        const argv = shell.stdout.split('\0');
        const [, configFlag, configDir, group, action, versionFlag, version, toFlag, to, outFlag, out] = argv;
        if (shell.status !== 0 || configFlag !== '--config-dir' || configDir !== root
            || group !== 'release' || action !== 'notes' || versionFlag !== '--stage-version' || version !== VERSION
            || toFlag !== '--to' || to !== cutSha || outFlag !== '--out' || out !== notesFile) {
          throw new Error('Unexpected release notes command arguments');
        }
        jobs.push(stageReleaseNotes({ version, to, out },
          { cwd: repo, root, ledgerRoot: root, redactionsPath, callLLM: async prompt => { prompts.push(prompt); return output[sample]; } })
          .then(receipt => { commits = receipt.commits; graphRunId = receipt.graphRunId; writeFileSync(rcPath, '0\n'); },
            error => { failure = String(error); writeFileSync(rcPath, '1\n'); }));
      } else if (step.id === 'notes' || step.id === 'notes-public') {
        const result = spawnSync('sh', ['-c', cmd], { cwd: repo, encoding: 'utf8', env: GIT_ENV });
        failure = result.stderr.trim();
        writeFileSync(rcPath, `${result.status ?? 1}\n`);
      } else {
        writeFileSync(rcPath, '0\n');
      }
      return process.pid;
    },
  };
  // Tick to quiescence using the production scheduler and its ordinary command receipts.
  while (!loadRun(root, VERSION)?.done) {
    const before = started.length;
    const result = await tickRelease(VERSION, deps);
    await Promise.all(jobs.splice(0));
    if (result.done || (started.length === before && !result.events.some(event => event.kind === 'step-done'))) break;
  }
  const publicPath = join(root, 'draft.public.md');
  return { started, cards, prompts, commits, graphRunId, failure, hardStop: loadRun(root, VERSION)?.hardStop,
    publishedNotes: existsSync(publicPath) ? readFileSync(publicPath, 'utf8') : null };
}

export const simWorldScenarios = [
  {
    id: 'RELEASE-NOTES-EMPTY-HEADS',
    title: 'Release graph publishes summarized cut notes and cards an empty summary once',
    async run(ctx) {
      const good = await drive(join(ctx.universeRoot, 'good'), 'normal');
      const empty = await drive(join(ctx.universeRoot, 'empty'), 'empty');
      ctx.recorder.event('release.notes-verdict', { commits: good.commits, published: good.started.includes('publish'), stop: empty.hardStop?.step });
      const ok = good.commits === 3 && good.prompts.length === 1 && good.started.includes('publish')
        && good.publishedNotes === '# Elanous 0.4.16\n\n## What you get\n\n- The desktop reconnects after sleep.\n\n## Fix\n'
        && empty.hardStop?.step === 'notes' && empty.cards.filter(card => card.includes('notes')).length === 1
        && empty.failure.includes('What you get is empty or missing') && !empty.started.includes('publish');
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ good, empty }) };
    },
  },
  {
    id: 'RELEASE-NOTES-EMPTY-HEADS-EDGES',
    title: 'Release notes reject leaks, preserve no-change behavior and use the fixed version draft',
    async run(ctx) {
      const samples = ['customer', 'path', 'secret', 'unchanged'] as const;
      const [customer, path, secret, unchanged] = await Promise.all(samples.map(sample => drive(join(ctx.universeRoot, sample), sample)));
      const ok = [customer, path, secret].every(result => result.hardStop?.step === 'notes'
        && result.failure.includes('leak check') && !result.started.includes('publish'))
        && unchanged.commits === 0 && unchanged.prompts.length === 0 && unchanged.started.includes('publish')
        && unchanged.publishedNotes === '# Elanous 0.4.16\n\n## What you get\n<!-- pending -->\n\n## Fix\n';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ customer, path, secret, unchanged }) };
    },
  },
  {
    id: 'RELEASE-NOTES-EMPTY-HEADS-EVENT',
    title: 'A fixed cut with three landed changes runs the summary graph before dispatching publish',
    async run(ctx) {
      const result = await drive(ctx.universeRoot, 'normal');
      ctx.recorder.event('release.notes-summary', { runId: result.graphRunId, commits: result.commits });
      const prompt = result.prompts[0] ?? '';
      const ok = typeof result.graphRunId === 'string' && ['Improve desktop reconnect', 'Restore the connection after sleep', 'Keep reconnect status visible']
          .every(title => prompt.includes(title))
        && !prompt.includes('Unrelated main advance') && !prompt.includes('Seed next version')
        && result.publishedNotes?.includes('## What you get\n\n- The desktop reconnects after sleep.')
        && result.started.indexOf('notes-public') >= 0 && result.started.indexOf('publish') > result.started.indexOf('notes-public');
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
    },
  },
  {
    id: 'RELEASE-NOTES-NOT-YET',
    title: 'A landed feature that does not work yet is told to the summary and dropped if it says so anyway, without stopping the release',
    async run(ctx) {
      const claimed = await drive(join(ctx.universeRoot, 'claimed'), 'not-yet');
      const only = await drive(join(ctx.universeRoot, 'only'), 'only-not-yet');
      ctx.recorder.event('release.notes-not-yet', { published: claimed.publishedNotes });
      const ok = (claimed.prompts[0] ?? '').includes('These do not work yet') && !claimed.failure && claimed.started.includes('publish')
        && claimed.publishedNotes === '# Elanous 0.4.16\n\n## What you get\n\n- Page and destination checks help prevent actions on untrusted sites.\n- The desktop reconnects after sleep.\n\n## Fix\n'
        && only.started.includes('publish') && only.publishedNotes === '# Elanous 0.4.16\n\n## What you get\n\n- This release includes stability and usability improvements.\n\n## Fix\n';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ claimed, only }) };
    },
  },
] satisfies readonly SimWorldScenario[];
