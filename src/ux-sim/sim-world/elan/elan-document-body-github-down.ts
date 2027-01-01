// Done-when (two scenes on the real child-harness driver, GitHub down in both):
// · ELAN-DOCUMENT-BODY-GITHUB-DOWN — an Elan that declares a document deliverable (task.organs.deliverable: document) grows a
//   document body through the generic body selector: no `self implement --open-pr`, its «done» is judged by the envelope, and no
//   PR, PR lookup or salvage push is ever asked (12-04 demo run7 aws2: the PR guard «inventory-unknown» swallowed four deliveries).
// · ELAN-BODY-CRASH — the body's process is killed mid-work after a half-written file: the end is not «done», the half file is not a
//   delivery, and the next body for the same department delivers (the organ-level re-split is LIVE-DIES in elan-organ-live).
// Faked boundaries only: the brain's reply (a stand-in `eln graph run` process (HETERO-M1-WORKGRAPH-RUNTIME)) and GitHub (every PR call throws). The driver, the body
// selector, the workdir contract, the continue loop and the done-artifact judge are real.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const DELIVERS = `
const { mkdirSync, writeFileSync, existsSync } = require('node:fs');
if (!process.argv[2] || !existsSync(process.argv[2])) throw new Error('work graph missing');
const { join } = require('node:path');
const dir = process.env.ELANOUS_ELAN_ARTIFACTS;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'mice.requirements.md'), '| booth | 54 m2 |\\n');
writeFileSync(join(dir, 'mice.requirements.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'mice.requirements',
  kind: 'doc', title: 'requirements', path: 'mice.requirements.md', producedBy: { elan: 'sim', template: 'mice-analyst', role: 'analyst' },
  version: 1, facts: { booth_area_m2: 54 } }));
process.stdout.write(JSON.stringify({ graphId: 'work-run-research', runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] }) + '\\n');
`;

const CRASHES = `
const { mkdirSync, writeFileSync, existsSync } = require('node:fs');
if (!process.argv[2] || !existsSync(process.argv[2])) throw new Error('work graph missing');
const { join } = require('node:path');
const dir = process.env.ELANOUS_ELAN_ARTIFACTS;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'mice.requirements.md'), '| booth | 5');
process.kill(process.pid, 'SIGKILL');
`;

interface BodyEnd { readonly ok: boolean; readonly endState: string | null; readonly endReason: string | null; readonly files: readonly string[] }

async function runBody(dir: string, name: string, script: string, github: string[]): Promise<BodyEnd> {
  const repo = join(dir, `repo-${name}`);
  const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const brain = join(dir, `brain-${name}.cjs`);
  writeFileSync(brain, script);
  const policy: FleetDriverPolicy = {
    id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
    collectTailLines: 5, defaultRuntime: 'graph',
    // the document runtime's argv is the boundary: a stand-in for `eln agent --json {goal}` (the brain rides ELANOUS_LLM_MODEL)
    runtimes: { graph: ['false'], 'work-graph': [process.execPath, brain, '{work_graph}', '{work_input}'] },
    cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  const down = (what: string) => (): never => { github.push(what); throw new Error('GitHub unreachable (sim: inventory-unknown)'); };
  const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: down('pr-exists'), openDraftPr: down('open-draft-pr') }, { afterDone: null });
  let result: { ok: boolean } | null = null;
  // the universe's own run contract (a sim universe is already isolated) under a run name of this scene; removed after
  const workdir = resolveCurrentElanWorkdir({ run: `sim-body-${name}-${process.pid}-${Date.now()}`, repo });
  const runDir = workdir.runDir;
  const s = await d.spawn({ goal: 'Write the requirements table', owner: 'sim', params: { repo, deliverable: 'document', workdir } }, policy,
    (e) => { if (e.kind === 'result') result = { ok: e.ok }; });
  for (let i = 0; i < 200 && !result; i++) await new Promise(r => setTimeout(r, 25));
  const end = d.end(s.ref);
  let files: string[] = [];
  try { for (const b of readdirSync(join(runDir, 'bodies'))) files.push(...readdirSync(join(runDir, 'bodies', b, workdir.layout.artifacts))); } catch { /* none */ }
  files = files.sort();
  rmSync(runDir, { recursive: true, force: true });
  await d.cleanup?.(s.ref, policy).catch(() => undefined);
  return { ok: (result as { ok: boolean } | null)?.ok ?? false, endState: end?.state ?? null, endReason: end?.reason ?? null, files };
}

export async function runDocumentBodyGithubDown(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-doc-body-'));
  try {
    const github: string[] = [];
    const b = await runBody(dir, 'one', DELIVERS, github);
    const observed = { body: b, github };
    if (!b.ok || b.endState !== 'done') return { ok: false, reason: `document body did not deliver: ${b.endState} ${b.endReason}`, observed };
    if (!b.endReason?.includes('checked: elan-artifact@1 envelope(s) mice.requirements')) return { ok: false, reason: `done without the envelope receipt: ${b.endReason}`, observed };
    if (github.length) return { ok: false, reason: `GitHub was asked: ${github.join(' · ')}`, observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function runBodyCrash(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'elan-body-crash-'));
  try {
    const github: string[] = [];
    const crashed = await runBody(dir, 'crashed', CRASHES, github);
    const next = await runBody(dir, 'next', DELIVERS, github);
    const observed = { crashed, next, github };
    if (crashed.ok || crashed.endState === 'done') return { ok: false, reason: `a killed body counted as done: ${crashed.endReason}`, observed };
    if (crashed.files.some(f => f.endsWith('.artifact.json'))) return { ok: false, reason: 'a killed body left an envelope', observed };
    if (!next.ok || next.endState !== 'done') return { ok: false, reason: `the next body did not deliver: ${next.endState} ${next.endReason}`, observed };
    if (github.length) return { ok: false, reason: `GitHub was asked: ${github.join(' · ')}`, observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-DOCUMENT-BODY-GITHUB-DOWN',
  title: 'A document department delivers its envelope with GitHub down — no PR asked',
  async run(ctx) {
    const r = await runDocumentBodyGithubDown();
    ctx.recorder.event('document-body.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: r.reason! };
  },
}, {
  id: 'ELAN-BODY-CRASH',
  title: 'A body killed mid-work is not a delivery — the next body for the department delivers',
  async run(ctx) {
    const r = await runBodyCrash();
    ctx.recorder.event('body-crash.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: r.reason! };
  },
}];
