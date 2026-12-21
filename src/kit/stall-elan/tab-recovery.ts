import { execFileSync } from 'node:child_process';
import { parseAddress } from '../../els/address.js';
import { federation } from '../../els/federation-client.js';
import { fedStatePath, recordFact, type Fact } from '../../fed-state/ledger.js';
import { bindRemoteSeatRow, resolveSeatStateRoot } from '../../loops/msg-wake.js';
import { readSeatRegistry, seatRegistryPath } from '../../loops/seat-registry.js';
import { checkoutScript, loadReadinessPolicy } from '../host-readiness/index.js';
import { tabDir } from '../host-readiness/hand-tab.js';
import { loadHandReleasePolicy, type HandWorktree } from '../hand-release/index.js';
import { remoteTargetOf } from '../remote-hand/index.js';

// Run on the owning host. Keep the archive outside the worktrees and their source repository.
export function remoteInventory(f: Fact, preserve: boolean, run = runRemote) {
  const p = loadReadinessPolicy(), policy = loadHandReleasePolicy();
  const dir = tabDir(f, policy.seatsDir), a = parseAddress(f.ref!);
  if (!a?.host || a.host !== f.host || !/^\d+$/.test(f.run!)) throw Error('Invalid holder receipt');
  const timeout = Math.max(1, p.sweep.probeTimeoutS) * 1000;
  const args = Buffer.from(JSON.stringify({ dir, seat: f.seat, pane: a.pane, start: f.run, preserve, timeout, depth: policy.worktreeDepth })).toString('base64');
  const script = `export PATH="${p.sweep.pathPrefix}:$PATH"
${checkoutScript(p.repoPaths)}
[ -n "$R" ] && cd "$R" || exit 1
bun - <<'JS'
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { trustedHandDir } from "./src/kit/hand-release/worktrees.ts";
import { handWorkspacePaths } from "./src/kit/hand-workspace/index.ts";
import { harvest, verified } from "./src/kit/stall-elan/hand-harvest.ts";
const {dir, seat, pane, start, preserve, timeout, depth} = JSON.parse(Buffer.from("${args}", "base64"));
const state = process.env.ELANOUS_STATE_DIR || process.env.ELANOUS_CONFIG_DIR || join(process.env.HOME, ".elanous");
const check = () => {
  const meta = JSON.parse(readFileSync(join(state,"els","holders",pane+".json"),"utf8"));
  if (meta.title !== seat || String(meta.startedAt) !== start || meta.paneId !== pane) throw Error("Holder changed");
  process.kill(meta.pid,0);
};
trustedHandDir(dir, dirname(dir));
const workspace = handWorkspacePaths(seat).seatDir;
const roots = [dir, ...(existsSync(workspace) ? [workspace] : [])];
function walk(path, left) {
  const files = readdirSync(path, {withFileTypes:true});
  const marker = files.find(e=>e.name === ".git");
  if (marker) {
    if (marker.isSymbolicLink()) throw Error("Unsafe Git marker");
    const head = execFileSync("git", ["rev-parse","HEAD"], {cwd:path,encoding:"utf8",timeout}).trim();
    return [{path,head,branch:null,dirty:true,unpushed:1,ignored:true}];
  }
  return left ? files.filter(e=>e.isDirectory() && e.name !== "node_modules").flatMap(e=>walk(join(path,e.name),left-1)) : [];
}
const scan = () => roots.flatMap(root => walk(trustedHandDir(root,dirname(root)),depth));
const trees = scan(), files = readdirSync(dir);
let saved = [];
if (preserve) {
  check();
  if (!existsSync(join(dir,".hq-bin","launch.sh"))) throw Error("Missing launch script");
  const hub = join(state,"hand-harvest.git");
  if (trees.length) {
    execFileSync("git",["init","-q","--bare",hub],{timeout});
    saved = harvest(hub, trees.map(t=>t.path), "OP/harvest/"+seat+"/"+start, timeout);
    if (!verified(hub,saved,timeout)) throw Error("Harvest readback failed");
  }
  if (JSON.stringify(scan()) !== JSON.stringify(trees)) throw Error("Checkout changed");
  check();
}
console.log(JSON.stringify({trees, files, saved:saved.map(s=>s.sha)}));
JS`;
  const result = JSON.parse(run(a.host, script, timeout).trim()) as { trees: HandWorktree[]; files: string[]; saved: string[] };
  if (preserve && result.saved.length !== result.trees.length) throw Error('Incomplete remote harvest');
  return result;
}

function runRemote(host: string, script: string, timeout: number) {
  return execFileSync('ssh', ['-o', 'BatchMode=yes', host, script], { encoding: 'utf8', timeout });
}

export async function replaceTab(root: string, f: Fact, inventory = remoteInventory, els = federation(), seatRoot = resolveSeatStateRoot({})) {
  const seat = f.seat!, host = f.host!, target = els.newTarget(host);
  const registry = readSeatRegistry(seatRegistryPath(seatRoot));
  const row = registry.status === 'ready' && registry.registry.seats.find(r => r.address === seat);
  if (!target || !row || row.host !== host || row.target !== remoteTargetOf(f.ref!, host)) throw Error('Hand binding changed');
  const cwd = tabDir(f, loadHandReleasePolicy().seatsDir);
  const shell = JSON.parse(f.receipt!).os === 'Linux' ? '/bin/bash' : '/bin/zsh';
  const { saved } = inventory(f, true);
  if (!recordFact({ type: 'hand', seat, source: 'RUN-DOCTOR', state: 'harvested', ref: f.ref, result: JSON.stringify(saved) }, fedStatePath(root)))
    throw Error('Missing harvest receipt');
  const closed = await els.close(f.ref!, 'RUN-DOCTOR');
  if (closed.exitCode) throw Error(closed.message);
  const opened = await els.new(target, { ws: parseAddress(f.ref!)!.ws, cwd, title: seat, uniqueSeat: seat,
    command: [shell, '-l', cwd + '/.hq-bin/launch.sh'] }, 'RUN-DOCTOR');
  if (opened.exitCode) throw Error(opened.message);
  const next = remoteTargetOf(JSON.parse(opened.message).address, host);
  bindRemoteSeatRow(seat, host, next, { seatStateRoot: seatRoot }, { keepRuntime: true, optIn: row.optIn });
}
