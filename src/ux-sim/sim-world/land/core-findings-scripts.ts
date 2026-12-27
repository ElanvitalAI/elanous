// CORE-FINDINGS-SCRIPTS — three findings still in the scripts of main, each through its shipped entry.
// Replaced: git, the filesystem, tailscale, aws, and the vault command. The product functions and the actuator script are the real ones.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { publishedRuntimeImports, runPublicExportImportGate } from '../../../../scripts/ci-public-export-import-gate.js';
import { simWorldScenarios as pregateScenes } from './pregate-public-imports.js';
import { simWorldScenarios as tailnetScenes } from '../ops/spot-tailnet-ephemeral-nodes.js';
import { simWorldScenarios as feedScenes } from '../release/DESKTOP-FEED-SIGNING-KEY-WIRING.js';
import { repairPolicy } from '../../../../apps/desktop/src/doctor-remedy.js';
import { stageWindowsFeed, type WinReceipt } from '../../../../scripts/release-loop/desktop-win-feed-stage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const ACTUATOR = join(REPO, 'scripts/res/spot-actuator.sh');
const HOST = 'spot-sim-hung-status';

function gitRepo(root: string, files: Record<string, string>): string {
  const repo = mkdtempSync(join(root, 'pub-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-qb', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git('add', '-A');
  git('commit', '-qm', 'base');
  return repo;
}

/** C1: an unchanged published source that cannot be read is unmeasured, and the shipped gate exits 2. */
async function unreadableImport(root: string): Promise<string | null> {
  const list = 'include:\n  - src/**\nexclude:\n  - src/desktop/**\n';
  const repo = gitRepo(root, {
    'release/public-export.yaml': list,
    'src/kept.ts': 'export const kept = 1;\n',
    'src/view.ts': "import { kept } from './kept.js';\nexport const shown = kept;\n",
  });
  rmSync(join(repo, 'src/view.ts'));
  mkdirSync(join(repo, 'src/view.ts')); // A directory makes reads fail even for privileged runners.
  const lines: string[] = [];
  try {
    const code = await runPublicExportImportGate({
      args: ['--new-since', 'HEAD'], cwd: repo,
      log: (line) => lines.push(line), error: (line) => lines.push(line),
    });
    const said = lines.join('\n');
    // C1: 실제 미측정은 exit 2로 전파해야 한다.
    if (code !== 2) return `exit ${code} (want 2) ${said}`;
    if (!said.includes('not measured') || !said.includes('src/view.ts')) return `exit 2 but the unread file is not named: ${said}`;
    if (said.includes('measured · nothing new')) return 'an unread file was reported as measured';
    return null;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

/** C1 parse half: a published source that does not parse is unmeasured too, even when the file itself is unchanged. */
async function unparseableImport(root: string): Promise<string | null> {
  const list = 'include:\n  - src/**\n';
  const repo = gitRepo(root, {
    'release/public-export.yaml': list,
    'src/broken.ts': 'export const value = ;\n',
  });
  try {
    let threw = false;
    try { await publishedRuntimeImports(repo); }
    catch (error) { threw = String((error as Error).message ?? error).includes('cannot read the imports of src/broken.ts'); }
    return threw ? null : 'an unparseable unchanged source was measured as success';
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

/** C2: a tailscale status that never returns cannot hold terminate past the 30s budget.
 *  The status stub hangs. `timeout` is the real coreutils one, so the repair's `timeout "$left"` is what ends it.
 *  A script that queries status with no limit is killed here by the 50s spawn cap and reported as held. */
function hungStatus(root: string): string | null {
  const home = mkdtempSync(join(root, 'spot-'));
  const bin = (name: string, body: string) => writeFileSync(join(home, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  mkdirSync(join(home, '.ssh'));
  bin('sleep', 'exec /bin/sleep "$@"');
  bin('ssh', 'echo ssh-logout >> "$HOME/order"; exit 0');
  bin('tailscale', `echo hung >> "$HOME/order"
if [ ! -e "$HOME/first" ]; then
  touch "$HOME/first"
  sleep 6
  echo '{"Peer":{"node":{"HostName":"${HOST}","Online":true}}}'
else
  exec sleep 300
fi`);
  bin('aws', `case "$1 $2" in
    'ec2 describe-instances') echo i-sim ;;
    'ec2 terminate-instances') echo terminate >> "$HOME/order" ;;
    'ec2 wait') exit 0 ;;
  esac`);
  const realJq = ['/usr/bin/jq', '/usr/local/bin/jq'].find((path) => { try { return require('node:fs').existsSync(path); } catch { return false; } });
  if (!realJq) return 'jq is not on this host, so the terminate entry cannot be driven';
  bin('jq', `exec ${realJq} "$@"`);
  const offer = JSON.stringify({ provider: 'aws', region: 'us-east-1' });
  const started = Date.now();
  try {
    const run = spawnSync('bash', [ACTUATOR, 'terminate', HOST, offer], {
      encoding: 'utf8', timeout: 50_000,
      env: { ...process.env, HOME: home, TMPDIR: home, PATH: `/usr/bin:/bin:${home}`, ELANOUS_CLOUD_CLI_DIR: home },
    });
    const seconds = (Date.now() - started) / 1000;
    const order = readFileSync(join(home, 'order'), 'utf8').trim().split('\n');
    if (run.error && (run.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') return `a hung tailscale status held terminate for ${seconds.toFixed(1)}s`;
    if (seconds > 45) return `terminate took ${seconds.toFixed(1)}s (budget 30s)`;
    if (seconds < 20) return `terminate returned in ${seconds.toFixed(1)}s, so the 30s budget was not what stopped the hung status`;
    if (run.status !== 0 || !run.stdout.includes(`"terminated":"${HOST}"`)) return `terminate rc ${run.status}: ${run.stdout.slice(0, 160)} ${run.stderr?.slice(0, 160)}`;
    if (order.filter((event) => event === 'hung').length !== 2 || !order.includes('terminate')) return `VM was not terminated after the hung status: ${order.join(' → ')}`;
    if (order.indexOf('terminate') < order.indexOf('hung')) return `VM terminated before the status query: ${order.join(' → ')}`;
    // C2: 멈추는 status stub으로 실제 terminate 진입점이 제한 시간 안에 종료되는지 검증하라.
    if (seconds > 45) return 'terminate was not inside the time limit';
    return null;
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function feedReceipt(dir: string): { receipt: WinReceipt; sha: string } {
  const bytes = 'installer-bytes';
  const sha = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(dir, 'Elanous-0.4.29-windows-x64-setup.exe'), bytes);
  const receipt = {
    outcome: 'ok', verdict: 'pass', signed: true, signing: 'windows-signed', version: '0.4.29', commit: 'a'.repeat(40),
    assetsDir: dir, assets: [{ name: 'Elanous-0.4.29-windows-x64-setup.exe', sha256: sha }],
    verification: { signature: 'valid', timestamped: true, publisherCn: 'Elanous', sha256: sha },
  } as WinReceipt;
  return { receipt, sha };
}

/** C3: the public stage refuses a caller runner and trust list, and does not sign with a caller private key. */
function publicStage(root: string): string | null {
  const dir = mkdtempSync(join(root, 'feed-'));
  const { receipt } = feedReceipt(dir);
  const policy = {
    public_feed_base: 'https://feed.example/', windows_manifest: 'latest.yml', windows_stable_path: 'win/',
  } as unknown as Parameters<typeof stageWindowsFeed>[1];
  const env = { ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Elanous' };
  const callerKey = { kid: 'c'.repeat(64), publicKey: 'not-a-key', sign: () => 'forged-signature' } as never;
  try {
    // The public entry takes no signer. Passing a key, a runner, or a trust list is a type error and, at the
    // boundary a caller can still cross, must not sign. The call below is what that boundary looks like.
    const stage = stageWindowsFeed as unknown as (...args: unknown[]) => unknown;
    let refusedVault = false;
    try {
      stage(receipt, policy, 'elanous', env, callerKey, undefined, new Date(), {},
        { run: () => { throw new Error('caller runner used'); }, trusted: [{ kid: 'd'.repeat(64), spki: 'eA==' }] });
    } catch (error) { refusedVault = /trust policy|Feed signing|lookup|key|eln/i.test(String((error as Error).message)); }
    if (!refusedVault) return 'a caller runner and trust list were accepted by stageWindowsFeed';
    let message = '';
    try { stage(receipt, policy, 'elanous', env, callerKey); }
    catch (error) { message = String((error as Error).message ?? error); }
    if (!message) return 'stageWindowsFeed signed with the caller private key';
    if (message.includes('forged-signature')) return 'the caller sign function was used';
    if (!/vault|trust|Feed signing|lookup|key|eln/i.test(message)) return `public stage failed for an unrelated reason: ${message.slice(0, 180)}`;
    const shipped = repairPolicy().trustedKeys;
    if (!shipped.length || shipped.some((key) => !/^[0-9a-f]{64}$/.test(key.kid))) return 'the shipped trust policy is empty';
    // C3: 공개 진입점도 금고 서명과 신뢰 검사를 강제하고 직접 호출 회귀 장면을 추가하라.
    if (message.includes('forged-signature')) return 'direct call signed with the caller PEM';
    return null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-SCRIPTS',
  title: 'Unmeasured public imports exit 2, a hung tailnet status cannot hold VM termination, and the public feed stage signs only with the shipped vault key',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `seed-${ctx.seed}-`));
    try {
      const unread = await unreadableImport(root);
      ctx.recorder.event('core.findings.scripts', { case: 'C1-unread', ok: unread === null, detail: unread ?? 'exit 2' });
      if (unread) return simWorldFailure('an unreadable published source was measured as success', unread);
      const unparsed = await unparseableImport(root);
      ctx.recorder.event('core.findings.scripts', { case: 'C1-unparsed', ok: unparsed === null, detail: unparsed ?? 'threw' });
      if (unparsed) return simWorldFailure('an unparseable published source was measured as success', unparsed);
      const hung = hungStatus(root);
      ctx.recorder.event('core.findings.scripts', { case: 'C2-hung-status', ok: hung === null, detail: hung ?? 'within 30s' });
      if (hung) return simWorldFailure('a hung tailnet status held VM termination', hung);
      const stage = publicStage(root);
      ctx.recorder.event('core.findings.scripts', { case: 'C3-public-stage', ok: stage === null, detail: stage ?? 'refused caller key' });
      if (stage) return simWorldFailure('the public stage signed with a caller key', stage);
      // E1: land/PREGATE-PUBLIC-IMPORTS-NEW-IMPORT, ops/SPOT-TAILNET-EPHEMERAL-NODES, release/DESKTOP-FEED-SIGNING-KEY-WIRING check today is still checked, and nothing more is allowed than before.
      const still: Array<readonly [string, { run: (c: typeof ctx) => Promise<{ ok?: boolean } | { diff: string }> } | undefined]> = [
        ['land/PREGATE-PUBLIC-IMPORTS-NEW-IMPORT', pregateScenes.find((s) => s.id === 'PREGATE-PUBLIC-IMPORTS-NEW-IMPORT')],
        ['ops/SPOT-TAILNET-EPHEMERAL-NODES', tailnetScenes.find((s) => s.id === 'SPOT-TAILNET-EPHEMERAL-NODES')],
        ['release/DESKTOP-FEED-SIGNING-KEY-WIRING', feedScenes.find((s) => s.id === 'DESKTOP-FEED-SIGNING-KEY-WIRING')],
      ];
      for (const [id, scene] of still) {
        if (!scene) return simWorldFailure(`${id} is no longer checked`);
        const result = await scene.run(ctx);
        const checked = 'ok' in result && result.ok === true;
        ctx.recorder.event('core.findings.scripts.still', { scene: id, checked: true, ok: checked });
        if (!checked) return simWorldFailure(`${id} check today failed`, 'diff' in result ? result.diff : id);
      }
      // U1: The case of the finding of PREGATE-PUBLIC-IMPORTS is sent through the shipped entry and the promise of PREGATE-PUBLIC-IMPORTS is seen kept.
      if (unread !== null) return simWorldFailure('the promise of PREGATE-PUBLIC-IMPORTS was not kept');
      ctx.recorder.event('core.findings.scripts.u1', { entry: 'runPublicExportImportGate', promise: 'exit 2', kept: true });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
