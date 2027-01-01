import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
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
      // Exercise the live tick with identical green receipts and completed reviews,
      // varying only the author and whether the body contains the refusal.
      const authors = new TrainWorld(() => ({ mins: 0, end: 'merge' }), 8);
      try {
        authors.addPr(301, { author: 'human', body: REFUSED });
        authors.addPr(302, { author: 'automation', body: REFUSED });
        authors.addPr(303, { author: 'human', body: 'Normal change' });
        const authorTick = await tickLand(authors.deps({ desk: false }));
        const authorRows = readLedger(authors.stateRoot);
        for (const n of [301, 302]) {
          const reason = authorRows.some(r => r.pr === n && (r.why ?? '').includes(REFUSED));
          if (authors.merged.has(n) || !reason) return { ok: false, diff: `Refused PR ${n}: expected held with refusal reason, observed merged=${authors.merged.has(n)} reason=${reason}.` };
        }
        if (!authors.merged.has(303)) return { ok: false, diff: `Normal PR 303: expected merged, observed merged=${authors.merged.has(303)}.` };
        ctx.recorder.event('land.capsule-authors', { decisions: authorTick.decisions, merged: [...authors.merged] });
      } finally { authors.cleanup(); }
      // Keep the PR open until both head-specific outcomes have been observed.
      const release = new TrainWorld(() => ({ mins: 0, end: 'merge' }), 8);
      try {
        const original = release.addPr(401, { body: REFUSED });
        const d = { ...release.deps({ desk: false }), reviewHold: () => ({ admit: true as const, via: 'clear' as const, why: 'Review complete' }) };
        await tickLand(d);
        if (release.merged.has(401)) return { ok: false, diff: 'Override setup: expected held, observed merged.' };
        const cli = spawnSync(process.execPath, [join(import.meta.dir, 'capsule-refusal-cli-fixture.ts'), release.stateRoot, JSON.stringify(original), original.head], { encoding: 'utf8', timeout: 30000 });
        if (cli.status !== 0 || !cli.stdout.includes('CAPSULE-OVERRIDE #401@')) return { ok: false, diff: `Capsule CLI: expected successful override, observed status=${cli.status} stdout=${cli.stdout} stderr=${cli.stderr} error=${cli.error?.message ?? ''}.` };
        const newer = 'b'.repeat(40);
        release.prs.set(401, { ...original, head: newer });
        release.receipts.set(401, release.receipt(401, newer));
        const before = readLedger(release.stateRoot).length;
        await tickLand(d);
        const newHold = readLedger(release.stateRoot).slice(before).some(r => r.pr === 401 && (r.why ?? '').includes(REFUSED));
        if (release.merged.has(401) || !newHold) return { ok: false, diff: `New head: expected held with reason, observed merged=${release.merged.has(401)} reason=${newHold}.` };
        release.prs.set(401, original);
        release.receipts.set(401, release.receipt(401, original.head));
        await tickLand(d);
        if (!release.merged.has(401)) return { ok: false, diff: 'Authorized head: expected merged, observed not merged.' };
        ctx.recorder.event('land.capsule-override-tick', { head: original.head, newer, merged: [...release.merged], newHold });
      } finally { release.cleanup(); }
      return { ok: true };
    } finally { rmSync(w.dir, { recursive: true, force: true }); }
  },
}];
