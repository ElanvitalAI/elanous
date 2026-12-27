import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readFreshLandBody, readLandTickSnapshot, resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { readLedger, tickLand, vetoFor, type PrInfo } from '../../../land-graph/land-graph.js';
import { recordCapsuleOverride } from '../../../land-graph/capsule-refusal.js';
import { REFUSED } from '../../../worker/capsule-security-result.js';
import { readOpenPrSnapshot } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { TrainWorld } from '../supervisors/train-desk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REFUSAL-HELD-AT-LAND',
  title: 'Capsule refusal holds the landing line',
  async run(ctx) {
    const pr: PrInfo = { number: 17, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'Change', author: 'anyone', files: [], body: 'workspace-requires-child-harness: subagent result not exported' };
    const deps = { org: {}, judHold: () => null, stateRoot: ctx.universeRoot };
    const held = vetoFor(deps, {}, pr);
    const normal = vetoFor(deps, {}, { ...pr, number: 18, body: 'Normal change' });
    ctx.recorder.event('land.capsule-veto', { held, normal });
    if (held !== 'Capsule security refusal: workspace-requires-child-harness: subagent result not exported') return { ok: false, diff: 'refusal must hold with its reason' };
    if (normal !== null) return { ok: false, diff: 'normal PR must not be held by this rule' };
    // Records that release nothing: another head's, another PR's, one not written by a person, and broken lines.
    const blocked = 'Capsule security refusal: workspace-requires-child-harness: subagent result not exported';
    const row = { pr: 17, head: pr.head, reason: 'Human inspected the refusal', by: 'CROWN', at: new Date(0).toISOString() };
    mkdirSync(join(ctx.universeRoot, 'land-graph'), { recursive: true });
    recordCapsuleOverride(ctx.universeRoot, 17, 'c'.repeat(40), 'Human inspected another head', 'CROWN');
    if (vetoFor(deps, {}, pr) !== blocked) return { ok: false, diff: 'a record of another head must release nothing' };
    for (const [name, line] of [['another PR', JSON.stringify({ ...row, pr: 18 })], ['an automatic waiver', JSON.stringify({ ...row, by: 'OP' })],
      ['no reason', JSON.stringify({ ...row, reason: ' ' })], ['no time', JSON.stringify({ ...row, at: 'soon' })], ['a cut line', JSON.stringify(row).slice(0, -9)]] as const) {
      appendFileSync(join(ctx.universeRoot, 'land-graph', 'capsule-refusal-overrides.jsonl'), `${line}\n`);
      const still = vetoFor(deps, {}, pr);
      ctx.recorder.event('land.capsule-veto', { record: name, still });
      if (still !== blocked) return { ok: false, diff: `a record with ${name} must release nothing` };
    }
    recordCapsuleOverride(ctx.universeRoot, 17, pr.head, 'Human inspected the refusal', 'CROWN');
    if (vetoFor(deps, {}, pr) !== null) return { ok: false, diff: 'human override must release exact head' };
    if (vetoFor(deps, {}, { ...pr, head: 'b'.repeat(40) }) !== 'Capsule security refusal: workspace-requires-child-harness: subagent result not exported') return { ok: false, diff: 'new head must be held again' };

    const w = new TrainWorld(() => ({ mins: 0, end: 'merge' }), 8);
    try {
      const cases = [REFUSED, 'comment only', 'The guard disallows an unsafe result.', 'Plain change', 'Before decision'];
      for (let i = 0; i < cases.length; i++) w.addPr(101 + i, { body: cases[i] });
      const comments = new Map([[102, REFUSED]]);
      const target = { slug: 'sim/example' };
      const policy = liveGhGovernorPolicy();
      if (!policy) return { ok: false, diff: 'Governor policy: expected available, observed missing.' };
      let listFields = '';
      const fakeGh = (args: string[]) => {
        if (args[0] === 'pr' && args[1] === 'list') {
          listFields = args[args.indexOf('--json') + 1] ?? '';
          const fields = new Set(listFields.split(','));
          const prs = [...w.prs.values()].map(p => {
            const all: Record<string, unknown> = { number: p.number, headRefOid: p.head, headRefName: p.headRef, baseRefName: p.base, isDraft: p.draft, state: p.state, title: p.title, author: { login: p.author }, body: p.body, changedFiles: 1 };
            return Object.fromEntries(Object.entries(all).filter(([key]) => fields.has(key)));
          });
          return { ok: true, exitCode: 0, stdout: JSON.stringify(prs), stderr: '' };
        }
        const nodes = Object.fromEntries([...w.prs.values()].map(p => [`p${p.number}`, { headRefOid: p.head, files: { nodes: p.files.map(path => ({ path })), pageInfo: { hasNextPage: false } } }]));
        return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: nodes } }), stderr: '' };
      };
      const snapshot = readOpenPrSnapshot(target, { stateRoot: w.stateRoot, now: () => w.now, policy, run: fakeGh, sleep: () => {} });
      const base = w.deps({ desk: false });
      let lateChanged = false;
      const result = await tickLand({ ...base,
        listPrs: async () => readLandTickSnapshot(w.stateRoot, {}, { root: null, slug: target.slug }, { readPrs: () => snapshot.prs }).prs,
        prNow: async (n, _snapshot, freshBody) => {
          if (n === 105 && freshBody && !lateChanged && readLedger(w.stateRoot).some(r => r.pr === n && r.event === 'decision' && r.action === 'land')) {
            w.prs.set(n, { ...w.prs.get(n)!, body: REFUSED }); lateChanged = true;
          }
          const pr = await resolveLandPrNow(n, { repo: { root: null, slug: target.slug }, stateRoot: w.stateRoot, now: () => w.now, policy, snapshot });
          if (!freshBody || !pr) return pr;
          return readFreshLandBody(pr, args => {
            if (args[0] !== 'pr' || args[1] !== 'view' || Number(args[2]) !== n || !args[4]?.split(',').includes('body')) throw Error(`PR view: expected body for ${n}, observed ${args.join(' ')}.`);
            const current = w.prs.get(n)!;
            return { number: n, headRefOid: current.head, state: current.state, isDraft: current.draft, body: current.body };
          });
        },
      });
      const rows = readLedger(w.stateRoot);
      const held = rows.find(r => r.pr === 101 && (r.why ?? '').includes(REFUSED));
      const late = rows.find(r => r.pr === 105 && (r.why ?? '').includes(REFUSED));
      ctx.recorder.event('land.capsule-entry', { listFields, comments: comments.size, merged: [...w.merged], lateChanged, decisions: result.decisions });
      if (!listFields.split(',').includes('body')) return { ok: false, diff: 'PR list fields: expected body, observed missing.' };
      if (comments.get(102) !== REFUSED || cases[1] === REFUSED || cases[2] !== 'The guard disallows an unsafe result.' || cases[3] !== 'Plain change') return { ok: false, diff: 'Control inputs: expected comment-only, paraphrase and plain, observed different inputs.' };
      if (w.merged.has(101) || !held) return { ok: false, diff: `Refused body: expected merged=false reason=true, observed merged=${w.merged.has(101)} reason=${Boolean(held)}.` };
      for (const n of [102, 103, 104]) if (!w.merged.has(n)) return { ok: false, diff: `PR ${n}: expected merged, observed not merged.` };
      if (!result.decisions.some(d => d.pr === 105 && d.action === 'land')) return { ok: false, diff: 'Late PR decision: expected land before body edit, observed no land decision.' };
      if (!lateChanged || w.merged.has(105) || !late) return { ok: false, diff: `Late refusal: expected changed=true merged=false reason=true, observed changed=${lateChanged} merged=${w.merged.has(105)} reason=${Boolean(late)}.` };
      if (w.tickLandCalls !== 3) return { ok: false, diff: `Live landing calls: expected 3, observed ${w.tickLandCalls}.` };
      return { ok: true };
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  },
}];
