// REVIEW-CAP-CLAIM-ROLLBACK — SimKit proof for REVIEW-CAP-CLAIM-ROLLBACK-1:
// Drives REAL `runSelfReviewCliCommand` + `cap-override` + `waiver-events.jsonl`:
//   1) Synthetic interrupted extra re-review after r5 rolls back its claim (`cap-override` removed, `uses: 0`)
//   2) A second extra re-review retry on the same PR succeeds (`reviewed: true`, `uses: 1`)
//   3) Edge E1: non-allowlisted over-cap PR and duplicate same-head retries are refused (`waiver-needed` / `cap-refused`)
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand, type SelfReviewCliDeps, type SelfReviewCliOpts } from '../../../agent-substrate/self-review-cli.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { readWaiverEvents } from '../../../release-loop/waiver-events.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function makeReviewDeps(opts: {
  prNum: number;
  head: string;
  base: string;
  throwOnTitleBody?: boolean;
  onClaimCheck?: () => boolean;
}): { deps: SelfReviewCliDeps; reviewCalls: () => number } {
  let clock = 1_000;
  let calls = 0;
  const model = tierModel('best', 'openai-codex');
  const deps: SelfReviewCliDeps = {
    gh: (args) => {
      if (args[1] === 'diff' || (args[0] === 'api' && (args[1] ?? '').includes('/compare/'))) {
        return { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      }
      const jsonIdx = args.indexOf('--json');
      const rawFields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map((f) => f.trim()).filter(Boolean) : [];
      if (opts.throwOnTitleBody && rawFields.join(',') === 'title,body') {
        if (opts.onClaimCheck && !opts.onClaimCheck()) {
          throw new Error('expected active cap-override claim before interruption');
        }
        throw new Error('synthetic interrupted extra re-review');
      }
      const full: Record<string, unknown> = {
        title: `PR #${opts.prNum}`,
        body: '',
        headRefOid: opts.head,
        headRefName: `feature/pr-${opts.prNum}`,
        baseRefName: 'main',
        baseRefOid: opts.base,
        headRepositoryOwner: { login: 'joosung80' },
        headRepository: { name: 'elanous-agent' },
        url: `https://github.com/joosung80/elanous-agent/pull/${opts.prNum}`,
      };
      const picked: Record<string, unknown> = {};
      for (const f of rawFields) if (f in full) picked[f] = full[f]!;
      return { status: 0, stdout: JSON.stringify(picked), stderr: '' };
    },
    reviewPullRequest: async (_input, llm) => {
      calls += 1;
      await llm('prompt');
      return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
    },
    renderReview: () => 'rendered',
    makeApiLlm: (model, options) => async () => {
      options?.onResolved?.('fake-api', model);
      return 'api';
    },
    makeAcpLlm: (acpOpts) => async () => {
      acpOpts.onResolved?.(`acp:${acpOpts.backend}`, acpOpts.model ?? acpOpts.backend);
      return 'acp';
    },
    registerSink: async () => {},
    log: () => {},
    info: () => {},
    error: () => {},
    print: () => {},
    now: () => (clock += 25),
    envModel: () => model,
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  return { deps, reviewCalls: () => calls };
}

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_TRAFFIC_SIGNAL = join(root, 'traffic.json');
  try {
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    const prNum = 5600 + seed;
    const head = `${seed}`.repeat(40).slice(0, 40);
    const base = 'b'.repeat(40);
    for (let i = 0; i < 5; i += 1) {
      const priorHead = String(i + 10).slice(-1).repeat(40);
      writeFileSync(join(dir, `prior-${prNum}-${priorHead.slice(0, 12)}.json`), JSON.stringify({ pr: String(prNum), headCommit: priorHead, reviewed: true }));
    }
    writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [prNum] }));

    const claim = join(dir, `cap-override-${prNum}.json`);
    const ledger = join(dir, 'waiver-events.jsonl');
    const cliOpts: SelfReviewCliOpts = {
      intent: 'rollback proof',
      reviewerMix: null,
      json: true,
      full: true,
      overCapReason: 'Retry after interrupted extra re-review',
    };

    // 1) Interrupted extra re-review -> rolls back claim and keeps uses=0
    let claimWasHeld = false;
    const interrupted = makeReviewDeps({
      prNum,
      head,
      base,
      throwOnTitleBody: true,
      onClaimCheck: () => {
        claimWasHeld = existsSync(claim);
        return claimWasHeld;
      },
    });
    let threw = false;
    try {
      await runSelfReviewCliCommand([String(prNum)], cliOpts, interrupted.deps);
    } catch {
      threw = true;
    }
    if (!threw || !claimWasHeld || existsSync(claim) || !readWaiverEvents(ledger).every((e) => e.uses === 0)) {
      return fail('interrupted extra re-review did not roll back claim cleanly', JSON.stringify({ threw, claimWasHeld, claimExists: existsSync(claim) }));
    }

    // 2) Second extra re-review on same PR is accepted
    const retried = makeReviewDeps({ prNum, head, base });
    const out = await runSelfReviewCliCommand([String(prNum)], cliOpts, retried.deps);
    if (out.failed !== 0 || out.results[0]?.reviewed !== true || retried.reviewCalls() !== 1 ||
        readWaiverEvents(ledger).filter((e) => e.uses === 1).length !== 2) {
      return fail('retry after rolled-back claim was not accepted', JSON.stringify({ out, calls: retried.reviewCalls() }));
    }

    // 3) Edge E1: non-allowlisted over-cap PR refuses as waiver-needed; duplicate on spent head refuses as cap-refused
    const blockedPr = 5900 + seed;
    for (let i = 0; i < 5; i += 1) {
      const priorHead = String(i + 20).slice(-1).repeat(40);
      writeFileSync(join(dir, `prior-${blockedPr}-${priorHead.slice(0, 12)}.json`), JSON.stringify({ pr: String(blockedPr), headCommit: priorHead, reviewed: true }));
    }
    const blocked = makeReviewDeps({ prNum: blockedPr, head, base });
    const blockedOut = await runSelfReviewCliCommand([String(blockedPr)], { intent: 'blocked', reviewerMix: null, json: true }, blocked.deps);
    const dup = makeReviewDeps({ prNum, head, base });
    const dupOut = await runSelfReviewCliCommand([String(prNum)], cliOpts, dup.deps);
    if (blockedOut.results[0]?.refusal !== 'waiver-needed' || dupOut.results[0]?.refusal !== 'cap-refused') {
      return fail('edge E1 refusal drifted from baseline', JSON.stringify({ blockedOut, dupOut }));
    }

    return {
      seed,
      rolledBack: true,
      retryReviewed: out.results[0]?.reviewed === true,
      consumedEvents: readWaiverEvents(ledger).filter((e) => e.uses === 1).length,
      e1WaiverRefusal: blockedOut.results[0]?.refusal,
      e1DupRefusal: dupOut.results[0]?.refusal,
    };
  } finally {
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
    else process.env.ELANOUS_TRAFFIC_SIGNAL = prevTraffic;
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('review-cap-claim-rollback', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-CAP-CLAIM-ROLLBACK',
    title: 'interrupted extra re-review rolls back its over-cap claim so a retry succeeds',
    run,
  },
];
