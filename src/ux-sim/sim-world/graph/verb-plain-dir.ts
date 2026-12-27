// SIM-WORLD graph · HETERO-M1-VERB-PLAIN-DIR — the make-doc / verify verb recipes in a plain folder (hetero-body@1).
//   L1 VERB-PLAIN-DIR: a document ask in a plain folder (no git) → the real graphs/work/run-research.yaml walks make-doc → verify → done.
//      The maker drafts a Markdown file, writes its elan-artifact@1 envelope and hands it over (elanous/handoff@1 · sha256) · verify's gate
//      receives it «ready» and the reviewer reads the handed-over copy.
//   L2 (event injection): the real verb-verify unit with no handoff → rework (back to the maker) · a handed-over file changed after the
//      maker finished → rework naming the file. Neither asks the reviewer.
//   L2 VERB-PLAIN-DIR-REVIEW-REWORK: a rejected review passes its must-fix to the repair loop and verifies the revised handoff.
// Faked boundary only: the native body's turn (the brain). The runner, the work graph, the verb units, their recipe functions
// (plain-dir.ts · verbs-envelope.ts), the contract and receiveHandoff are real.
import { appendFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { implementationRequestFromContext } from '../../../../scripts/graph-units/verbs/headless-goal-loop.js';
import { plainDraft, plainGate, plainReview, plainWorkdir, type PlainBrain, type PlainContext } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const out = (v: unknown) => ({ stdout: `${JSON.stringify(v)}\n`, stderr: '', exitCode: 0 });

/** The runner's recipe boundary, answered by the REAL recipe functions in-process (only the brain is a stand-in). */
function recipes(brain: PlainBrain, seen: string[]) {
  return async (command: string, options: { env?: NodeJS.ProcessEnv }) => {
    const recipe = command.replaceAll('"', '').replaceAll("'", '');
    const ctx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as PlainContext;
    seen.push(`${ctx.graphId}:${ctx.nodeId}`);
    if (recipe.includes('verbs-envelope.ts make-doc-input')) return out(unpackMakeDocEnvelope(ctx.input as never));
    if (recipe.includes('verbs-envelope.ts make-doc-output')) return out(buildMakeDocOutput(ctx as never));
    if (recipe.includes('verbs-envelope.ts verify-envelope')) return out(buildVerifyEnvelope(ctx as never));
    const vo = /verbs-envelope\.ts verify-output (\S+)/u.exec(recipe);
    if (vo) return out(buildVerifyOutput(ctx as never, vo[1] as never));
    if (!plainWorkdir(ctx)) throw new Error(`the sim expected a plain context at ${ctx.graphId}:${ctx.nodeId}`);
    if (recipe.includes('verbs/headless-goal-loop.ts')) return out(await plainDraft(ctx, implementationRequestFromContext(ctx, {}).feature, { brain }));
    if (recipe.includes('verbs/verify-stage.ts gate')) { const { root: _r, ...g } = plainGate(ctx); return out(g); }
    if (recipe.includes('verbs/verify-stage.ts review')) return out(await plainReview(ctx, String(ctx.outputs.prepare?.['review-intent'] ?? ctx.input.ask), { brain }));
    throw new Error(`unexpected recipe: ${command}`);
  };
}

function folder(name: string, root = tmpdir()) {
  const dir = mkdtempSync(join(root, `verb-plain-${name}-`));
  const workdir = join(dir, 'work'); mkdirSync(workdir);
  return { dir, workdir, artifacts: join(dir, 'artifacts'), state: join(dir, 'state') };
}

type R = { ok: boolean; reason?: string; observed: Record<string, unknown> };

export async function verbPlainDir(root?: string): Promise<R> {
  const f = folder('l1', root);
  const prompts: string[] = []; const seen: string[] = [];
  const brain: PlainBrain = async (prompt, cwd) => {
    prompts.push(prompt);
    if (prompt.startsWith('You are the verifier')) return { ok: true, reply: `read brief.md\n{"verdict":"pass","must-fix":[],"summary":"meets the ask (${existsSync(join(cwd, 'brief.md'))})"}` };
    writeFileSync(join(cwd, 'brief.md'), '# Brief\n\nThree organs, one receipt.\n');
    return { ok: true, reply: 'wrote brief.md' };
  };
  try {
    const run = await runGraph(join(REPO, 'graphs/work/run-research.yaml'), {
      input: { ask: 'Write a one-page brief', context: { workdir: f.workdir, artifacts: f.artifacts }, prior: {} },
      deps: { root: f.state, runBash: recipes(brain, seen) },
    });
    const envelopes = readArtifactEnvelopes(f.artifacts).envelopes.map((e) => e.id);
    const manifests = readdirSync(join(f.artifacts, 'handoff')).map((n) => join(f.artifacts, 'handoff', n, 'handoff.json')).filter(existsSync);
    const observed = { status: run.status, path: run.path, units: run.unitCalls?.map((u) => `${u.node}:${u.exit}`), seen, envelopes, manifests,
      git: existsSync(join(f.workdir, '.git')), reviewerSawCopy: prompts.some((p) => p.startsWith('You are the verifier') && p.includes('- brief.md')) };
    if (run.status !== 'done' || run.path.join('>') !== 'make-doc>verify>done') return { ok: false, reason: `run-research did not finish make-doc → verify → done: ${run.status} ${run.path.join('>')}`, observed };
    if (!seen.includes('verb-verify:gate') || !seen.includes('verb-verify:review')) return { ok: false, reason: 'verify did not gate and review', observed };
    if (envelopes.length !== 1 || manifests.length !== 1) return { ok: false, reason: 'the maker left no envelope or no handoff', observed };
    if (!observed.reviewerSawCopy) return { ok: false, reason: 'the reviewer was not handed the maker\'s file', observed };
    if (observed.git) return { ok: false, reason: 'a git repository appeared in the plain folder', observed };
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

export async function verbPlainDirReviewRework(): Promise<R> {
  const f = folder('review-rework');
  const seen: string[] = [];
  const reviews: string[] = [];
  const original = '# Brief\n';
  const revised = '# Brief\n\nThree organs, one receipt.\n';
  const mustFix = 'Add the number of organs.';
  let drafts = 0;
  let repairSawFeedback = false;
  const brain: PlainBrain = async (prompt, cwd) => {
    const file = join(cwd, 'brief.md');
    if (prompt.startsWith('You are the verifier')) {
      const contents = readFileSync(file, 'utf8');
      reviews.push(contents);
      const verdict = contents === revised ? 'pass' : 'fail';
      return { ok: true, reply: JSON.stringify({ verdict, 'must-fix': verdict === 'fail' ? [mustFix] : [], summary: verdict }) };
    }
    drafts += 1;
    if (drafts === 2) repairSawFeedback = prompt.includes(mustFix);
    writeFileSync(file, repairSawFeedback ? revised : original);
    return { ok: true, reply: 'wrote brief.md' };
  };
  try {
    const run = await runGraph(join(REPO, 'graphs/work/run-research.yaml'), {
      input: { ask: 'Write a brief with the number of organs', context: { workdir: f.workdir, artifacts: f.artifacts }, prior: {} },
      deps: { root: f.state, runBash: recipes(brain, seen) },
    });
    const observed = { status: run.status, path: run.path, drafts, reviews, repairSawFeedback, steps: seen };
    if (run.status !== 'done' || run.path.join('>') !== 'make-doc>verify>done' || !seen.includes('verb-verify:rework-loop') || !repairSawFeedback) {
      return { ok: false, reason: 'A rejected review did not route its feedback into the repair loop', observed };
    }
    if (drafts !== 2 || reviews.length !== 2 || reviews[0] !== original || reviews[1] !== revised) {
      return { ok: false, reason: 'The reviewer did not receive both published drafts in order', observed };
    }
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

// WORKGRAPH-ENVELOPE-PART-CONTRACT — the department contract line the organ appends to a part's goal (kit/elan-organ/live.ts).
const CONTRACT_ASK = 'Write research notes on the company.\n'
  + 'deliver: elan-artifact@1 envelope(s) research.notes (facts: company_name, source_count) — each artifact file and its envelope in $ELANOUS_ELAN_ARTIFACTS (format graphs/loop-agents/_shared/elan-artifact.yaml); facts are values read from the artifact itself';

/** L1 VERB-PLAIN-DIR-CONTRACT: two contract facts asked → the maker writes research.notes.md with its facts line → the handed-over
 *  contract envelope carries id research.notes and both facts → verify passes on the first draft (no rework). */
export async function verbPlainDirContract(root?: string): Promise<R> {
  const f = folder('contract', root);
  const seen: string[] = []; const prompts: string[] = []; let drafts = 0; let reviews = 0;
  const brain: PlainBrain = async (prompt, cwd) => {
    prompts.push(prompt);
    if (prompt.startsWith('You are the verifier')) { reviews += 1; return { ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"notes and facts present"}' }; }
    drafts += 1;
    // the stand-in follows the maker prompt's contract section (no hint from the scene): file name and facts line
    const asked = prompt.includes('- research.notes.md') && prompt.includes('elan-facts');
    writeFileSync(join(cwd, asked ? 'research.notes.md' : 'notes.md'),
      `# Research notes\n\nCompany: Example Robotics. Sources: 11.\n\n${asked ? '<!-- elan-facts {"company_name": "Example Robotics", "source_count": 11} -->\n' : ''}`);
    return { ok: true, reply: 'wrote the notes' };
  };
  try {
    const run = await runGraph(join(REPO, 'graphs/work/run-research.yaml'), {
      input: { ask: CONTRACT_ASK, context: { workdir: f.workdir, artifacts: f.artifacts }, prior: {} },
      deps: { root: f.state, runBash: recipes(brain, seen) },
    });
    const envs = readArtifactEnvelopes(f.artifacts).envelopes;
    const contract = envs.find((e) => e.id === 'research.notes');
    const reworks = seen.filter((step) => step === 'verb-verify:rework-loop').length;
    const observed = { status: run.status, path: run.path, drafts, reviews, reworks, envelopes: envs.map((e) => e.id), facts: contract?.facts ?? null, seen };
    if (run.status !== 'done' || run.path.join('>') !== 'make-doc>verify>done') return { ok: false, reason: `the contract run did not finish make-doc → verify → done: ${run.status} ${run.path.join('>')}`, observed };
    if (!contract || contract.facts.company_name !== 'Example Robotics' || contract.facts.source_count !== 11) return { ok: false, reason: 'the contract envelope research.notes does not carry both facts', observed };
    if (drafts !== 1 || reviews !== 1 || reworks !== 0) return { ok: false, reason: 'the contract was not met on the first draft', observed };
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

/** L2 VERB-PLAIN-DIR-CONTRACT-MISSING: the maker never states the facts → verify's gate sends it back naming the part and the exact
 *  missing facts (the reviewer is never asked) · the unit does not finish done. */
export async function verbPlainDirContractMissing(): Promise<R> {
  const f = folder('contract-missing');
  const seen: string[] = []; const prompts: string[] = []; let reviews = 0;
  const brain: PlainBrain = async (prompt, cwd) => {
    prompts.push(prompt);
    if (prompt.startsWith('You are the verifier')) { reviews += 1; return { ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"x"}' }; }
    writeFileSync(join(cwd, 'research.notes.md'), '# Research notes\n\nNo facts line.\n');
    return { ok: true, reply: 'wrote the notes' };
  };
  try {
    const run = await runGraph(join(REPO, 'graphs/work/run-research.yaml'), {
      input: { ask: CONTRACT_ASK, context: { workdir: f.workdir, artifacts: f.artifacts }, prior: {} },
      deps: { root: f.state, runBash: recipes(brain, seen) },
    });
    const told = prompts.filter((p) => !p.startsWith('You are the verifier') && p.includes('facts missing company_name, source_count')).length;
    const observed = { status: run.status, path: run.path, reviews, toldMaker: told, seen };
    if (run.status === 'done' && run.path.at(-1) === 'done') return { ok: false, reason: 'a contract without its facts was accepted', observed };
    if (reviews !== 0) return { ok: false, reason: 'the reviewer was asked although the contract gate failed', observed };
    if (told < 1) return { ok: false, reason: 'the maker was not told the exact missing facts', observed };
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

async function verifyUnit(name: string, handoffIn: string | null, f: ReturnType<typeof folder>, reviewerCalls: { n: number }, handoffRef?: unknown) {
  const brain: PlainBrain = async () => { reviewerCalls.n += 1; return { ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"x"}' }; };
  const seen: string[] = [];
  const run = await runGraph(join(REPO, 'graphs/units/verbs/verify.yaml'), {
    input: { ask: `Check the ${name} brief`, context: { workdir: f.workdir, artifacts: f.artifacts, ...(handoffIn ? { handoff_in: handoffIn, handoff_ref: handoffRef } : {}) }, prior: {} },
    deps: { root: f.state, runBash: recipes(brain, seen) },
  });
  const done = run.nodes.map((n) => { try { return JSON.parse(String(n.output).trim().split('\n').at(-1) ?? '') as Record<string, unknown>; } catch { return {}; } });
  return { status: run.status, path: run.path, gateLog: String(done.find((o) => typeof o['gate-log'] === 'string')?.['gate-log'] ?? '') };
}

export async function verbPlainDirNoHandoff(): Promise<R> {
  const f = folder('none'); const calls = { n: 0 };
  try {
    const v = await verifyUnit('missing', null, f, calls);
    const observed = { ...v, reviewerCalls: calls.n };
    if (v.path.at(-1) !== 'rework' || !v.gateLog.includes('no handoff')) return { ok: false, reason: `no handoff did not send the work back: ${v.path.join('>')} ${v.gateLog}`, observed };
    if (calls.n) return { ok: false, reason: 'the reviewer was asked without a handoff', observed };
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

export async function verbPlainDirChanged(): Promise<R> {
  const f = folder('changed'); const calls = { n: 0 };
  try {
    writeFileSync(join(f.workdir, 'brief.md'), '# Brief\n');
    // the maker's identity is read from the shipped unit (its graph id and its agent node) — the scene names none itself
    const unit = readGraphFile(join(REPO, 'graphs/units/verbs/make-doc.yaml')) as { graph_id: string; nodes: { node_id: string; kind: string }[] };
    const maker = unit.nodes.find((n) => n.kind === 'agent')!.node_id;
    const ctx: PlainContext = { graphId: unit.graph_id, runId: 'sim', nodeId: maker, input: { ask: 'x', context: { workdir: f.workdir, artifacts: f.artifacts } }, outputs: {} };
    const made = await plainDraft(ctx, 'Write it', { brain: async (_p, cwd) => { writeFileSync(join(cwd, 'notes.md'), '# Notes\n'); return { ok: true, reply: 'ok' }; } });
    const evidence = made.evidence as Record<string, unknown>;
    const manifest = String(evidence.handoff);
    appendFileSync(join(manifest, '..', 'files', 'notes.md'), 'edited after handover\n');
    const v = await verifyUnit('changed', manifest, f, calls, evidence.handoff_ref);
    const observed = { made: made.outcome, ...v, reviewerCalls: calls.n, contract: loadHeteroBodyContract().salvage.partialOutcome };
    if (v.path.at(-1) !== 'rework' || !v.gateLog.includes('notes.md') || !v.gateLog.includes('changed')) return { ok: false, reason: `a changed handoff was not sent back: ${v.path.join('>')} ${v.gateLog}`, observed };
    if (calls.n) return { ok: false, reason: 'the reviewer was asked on a changed handoff', observed };
    return { ok: true, observed };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

const scene = (id: string, title: string, fn: () => Promise<R>): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    const r = await fn();
    ctx.recorder.event(`${id.toLowerCase()}.end`, r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed).slice(0, 2000) };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('VERB-PLAIN-DIR', 'A document ask in a plain folder walks make-doc → verify → done with an envelope and a sha256 handoff', verbPlainDir),
  scene('VERB-PLAIN-DIR-REVIEW-REWORK', 'A rejected review sends the draft back and verifies the revised handoff', verbPlainDirReviewRework),
  scene('VERB-PLAIN-DIR-NO-HANDOFF', 'verify in a plain folder with no handoff sends the work back to the maker', verbPlainDirNoHandoff),
  scene('VERB-PLAIN-DIR-CONTRACT', 'A department contract asking two facts is met on the first draft: research.notes envelope with both facts, verify passes', verbPlainDirContract),
  scene('VERB-PLAIN-DIR-CONTRACT-MISSING', 'A contract part without its facts is sent back by the gate naming the exact missing facts', verbPlainDirContractMissing),
  scene('VERB-PLAIN-DIR-CHANGED', 'a handed-over file changed after the maker finished is sent back for rework', verbPlainDirChanged),
];
