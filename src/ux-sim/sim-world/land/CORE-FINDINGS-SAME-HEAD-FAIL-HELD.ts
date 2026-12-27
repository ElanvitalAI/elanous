// CORE-FINDINGS-SAME-HEAD-FAIL-HELD — shipped save and route entries keep both forms of a same-head FAIL.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult, sameHeadStoredFails } from '../../../agent-substrate/self-review-cli.js';
import { routeCopyKeepsFail } from '../../../llm-route/route-cli.js';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../../../kit/review-loop/unparsed-placeholder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (digit: string): string => digit.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-SAME-HEAD-FAIL-HELD',
  title: 'Unknown-count and judgement-error same-head FAILs remain held through the shipped entries',
  async run(ctx) {
    const rows: Array<{ id: string; got: string; want: string; ok: boolean }> = [];
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('review.same-head-fail-held', { case: id, got, want, ok });
    };
    const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });

    // C1: an unknown-count FAIL has no classified open text, but it is still a blocking same-head record.
    {
      const pr = String(48000 + ctx.seed);
      const head = sha('a');
      const h12 = head.slice(0, 12);
      const headFile = join(dir, `pr-${pr}-${h12}.json`);
      const routeFile = join(dir, `route-terra-third-${pr}-${h12}.json`);
      const unknown = { pr, reviewed: true, headCommit: head, verdict: 'fail', findingsUnparsed: true,
        mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], securityFindings: [] };
      writeFileSync(headFile, `${JSON.stringify(unknown)}\n`);
      writeFileSync(routeFile, `${JSON.stringify({ ...unknown, reviewerRoute: 'terra-third' })}\n`);
      const beforeHead = readFileSync(headFile, 'utf8');
      const beforeRoute = readFileSync(routeFile, 'utf8');
      const clear = { pr, reviewed: true, headCommit: head, currentHeadCommit: head, verdict: 'warn', mustFix: [], shouldFix: [], findings: [], securityFindings: [] };
      const saved = await persistReviewedResult({
        enriched: { ...clear, basedOn: sha('9'), deltaOutcome: 'reviewed' },
        pinnedHead: head, pr, canonicalResultPath: headFile, normalized: { result: { pr, reviewed: true, headCommit: head, verdict: 'warn', findings: [], securityFindings: [] }, count: 0 },
        lessonSignal: false,
      });
      const stored = sameHeadStoredFails(dir, pr, head);
      const got = `${saved.scope ?? 'head-file'} · ${stored.length} stored · ${stored.every(row => row.unknown === true) ? 'unknown-held' : 'unknown-lost'} · ${readFileSync(headFile, 'utf8') === beforeHead && readFileSync(routeFile, 'utf8') === beforeRoute ? 'unchanged' : 'changed'}`;
      check('C1 unknown-count FAIL survives a delta review of the same head', got, 'same-head-rereview · 2 stored · unknown-held · unchanged',
        saved.scope === 'same-head-rereview' && stored.length === 2 && stored.every(row => row.unknown === true)
        && readFileSync(headFile, 'utf8') === beforeHead && readFileSync(routeFile, 'utf8') === beforeRoute);

      const scoped = await persistReviewedResult({
        enriched: { ...clear, reviewScope: 'merge-resolution' }, pinnedHead: head, pr, canonicalResultPath: headFile,
        normalized: { result: clear, count: 0 }, lessonSignal: false,
      });
      check('C1 unknown-count FAIL survives a scoped review of the same head', `${scoped.scope ?? 'head-file'} · ${readFileSync(headFile, 'utf8') === beforeHead ? 'unchanged' : 'changed'}`,
        'merge-resolution · unchanged', scoped.scope === 'merge-resolution' && readFileSync(headFile, 'utf8') === beforeHead);

      const broken = routeCopyKeepsFail(routeFile, pr, head, { ...clear, verdict: 'fail', findingsUnparsed: true, mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], findings: undefined });
      check('C1 another broken answer replaces nothing', broken ? 'kept' : 'written', 'kept', !!broken);

      // The other side: a full review of the same head that was read well takes the place of the broken answer.
      const route = routeCopyKeepsFail(routeFile, pr, head, clear);
      const whole = await persistReviewedResult({
        enriched: clear, pinnedHead: head, pr, canonicalResultPath: headFile, normalized: { result: clear, count: 0 }, lessonSignal: false,
      });
      const now = JSON.parse(readFileSync(headFile, 'utf8')) as { verdict?: string };
      const left = sameHeadStoredFails(dir, pr, head).length;
      check('E1 a full review that was read well replaces it', `${whole.scope ?? 'head-file'} · ${now.verdict} · route ${route ? 'kept' : 'written'} · ${left} stored`, 'head-file · warn · route written · 0 stored',
        whole.scope === undefined && now.verdict === 'warn' && route === null && left === 0);
    }

    // C2: if the same-head judgement itself throws, a new FAIL cannot replace a route-only stored FAIL.
    {
      const pr = String(48100 + ctx.seed);
      const head = sha('b');
      const file = join(dir, `route-terra-third-${pr}-${head.slice(0, 12)}.json`);
      const stored = { pr, reviewed: true, headCommit: head, verdict: 'fail', findings: [{ text: 'open core', class: 'core' }], mustFix: ['open core'], securityFindings: [] };
      writeFileSync(file, `${JSON.stringify(stored)}\n`);
      const before = readFileSync(file, 'utf8');
      const brokenHead = { slice: () => { throw new Error('judgement unavailable'); } } as unknown as string;
      const kept = routeCopyKeepsFail(file, pr, brokenHead, { reviewed: true, verdict: 'fail', findings: [] });
      const got = `${kept ? 'kept' : 'written'} · ${readFileSync(file, 'utf8') === before ? 'unchanged' : 'changed'}`;
      check('C2 judgement error keeps route-only FAIL despite new FAIL verdict', got, 'kept · unchanged', !!kept && readFileSync(file, 'utf8') === before);
    }

    const bad = rows.filter(row => !row.ok);
    return bad.length ? simWorldFailure(bad.map(row => `${row.id}: got ${row.got} · want ${row.want}`).join('\n')) : { ok: true };
  },
}];
