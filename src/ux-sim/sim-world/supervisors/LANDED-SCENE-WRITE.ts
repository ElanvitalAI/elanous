import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { boardingEnvelope, type LivePaths } from '../../../land-graph/train/live.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const DOCS_DIR = join(REPO_ROOT, 'docs', 'conductor');

const REQUIRED_ROUTES = [
  'One browser runtime',
  'Credential handles and 2FA',
  'Default agent',
  'Recipe co-evolution',
  'Page trust and extensions',
] as const;

export type DocumentaryContractCheck = {
  readonly ok: boolean;
  readonly reason: string;
  readonly routeCount: number;
  readonly linkCount: number;
  readonly missingTargets: readonly string[];
};

export function verifyDocumentaryAcceptanceContract(docsDir: string): DocumentaryContractCheck {
  const mapPath = join(docsDir, 'ELANOUS-BROWSER.md');
  const evidencePath = join(docsDir, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md');
  if (!existsSync(mapPath)) return { ok: false, reason: 'missing ELANOUS-BROWSER.md', routeCount: 0, linkCount: 0, missingTargets: [mapPath] };
  if (!existsSync(evidencePath)) return { ok: false, reason: 'missing BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md', routeCount: 0, linkCount: 0, missingTargets: [evidencePath] };

  const map = readFileSync(mapPath, 'utf8');
  const evidence = readFileSync(evidencePath, 'utf8');
  const section = map.split('### 8.1 0.4.24 browser SOTA map (BROWSER-SOTA-UMBRELLA-0424-MAP)')[1]?.split('\n## 9.')[0];
  if (!section) return { ok: false, reason: 'missing §8.1 map section', routeCount: 0, linkCount: 0, missingTargets: [] };
  if (!section.includes('**Documentary acceptance contract:**')) {
    return { ok: false, reason: 'missing Documentary acceptance contract', routeCount: 0, linkCount: 0, missingTargets: [] };
  }
  if (!section.includes('It does not require its own executable scene.')) {
    return { ok: false, reason: 'missing non-executable documentary clause', routeCount: 0, linkCount: 0, missingTargets: [] };
  }
  if (!section.includes('a proof link alone is not a GREEN receipt')) {
    return { ok: false, reason: 'missing proof-link-not-green clause', routeCount: 0, linkCount: 0, missingTargets: [] };
  }
  if (!evidence.includes('d3da763093') || !evidence.includes('not a product-runtime behavior or a release-status receipt')) {
    return { ok: false, reason: 'evidence note missing revision provenance or status disclaimer', routeCount: 0, linkCount: 0, missingTargets: [] };
  }

  const presentRoutes = REQUIRED_ROUTES.filter(route => section.includes(`| ${route}`));
  if (presentRoutes.length !== REQUIRED_ROUTES.length) {
    return { ok: false, reason: `missing routes (${presentRoutes.length}/${REQUIRED_ROUTES.length})`, routeCount: presentRoutes.length, linkCount: 0, missingTargets: [] };
  }

  const links = [...section.matchAll(/\]\(([^)]+)\)/gu)].map(match => match[1]!);
  const missingTargets = links.filter(link => !existsSync(resolve(docsDir, link.split('#')[0]!)));
  if (links.length !== 13 || !links.includes('RFC-ELANOUS-BROWSER-SOTA.md') || !links.includes('BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md') || missingTargets.length > 0) {
    return { ok: false, reason: `invalid or missing documentary links (${links.length})`, routeCount: presentRoutes.length, linkCount: links.length, missingTargets };
  }
  return { ok: true, reason: 'ok', routeCount: presentRoutes.length, linkCount: links.length, missingTargets: [] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LANDED-SCENE-WRITE',
    title: 'Prove LANDED-SCENE-WRITE with synthetic events at the real entry point',
    async run(ctx) {
      // C1a: Registered scenes added by #52963 are in the world pack with green expectations and pass through runSimWorlds.
      const landPack = loadSimWorldPack('land', SIM_WORLD_PACK_ROOT);
      const expectTable = readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
      const registeredScenes = ['FAST-LANE-REVIEW-FAIL-BLOCKS', 'MAIN-RED-A31051B7E163'] as const;
      const sceneResults: Record<string, { registered: boolean; expect: string | undefined; ok: boolean; actual: string | undefined }> = {};

      for (const sceneId of registeredScenes) {
        const registered = landPack.scenarios.some(row => row.id === sceneId);
        const expectEntry = expectTable.entries[`land/${sceneId}`];
        const runStateRoot = join(ctx.universeRoot, `run-${sceneId.toLowerCase()}`);
        mkdirSync(runStateRoot, { recursive: true });
        const result = await runSimWorlds({
          worldId: 'land',
          only: sceneId,
          engine: ctx.engine,
          seed: ctx.seed,
          isolate: 'inline',
          stateRoot: runStateRoot,
          runId: `landed-scene-write-${sceneId.toLowerCase()}-s${ctx.seed}`,
          expectBaseFile: null,
        });
        const actual = result.scenarios[0]?.actual;
        sceneResults[sceneId] = { registered, expect: expectEntry?.expect, ok: result.ok, actual };
        if (!registered || expectEntry?.expect !== 'green' || !result.ok || actual !== 'pass') {
          return simWorldFailure(
            `registered scene ${sceneId} did not pass`,
            JSON.stringify(sceneResults[sceneId]),
          );
        }
      }
      ctx.recorder.event('landed-scene-write.registered-scenes', sceneResults);

      // C1b: Documentation cell BROWSER-SOTA-UMBRELLA-0424-MAP has an evidence-backed documentary acceptance contract.
      const docCheck = verifyDocumentaryAcceptanceContract(DOCS_DIR);
      ctx.recorder.event('landed-scene-write.documentary-contract', docCheck);
      if (!docCheck.ok) {
        return simWorldFailure('documentary acceptance contract check failed', JSON.stringify(docCheck));
      }

      // E1: Unmet completion conditions are rejected at the real entry points in their fixed form.
      // E1a: Unmet documentary contract (missing contract clause) fails verification.
      const brokenDocs = join(ctx.universeRoot, 'broken-docs');
      mkdirSync(brokenDocs, { recursive: true });
      writeFileSync(join(brokenDocs, 'ELANOUS-BROWSER.md'), '# Browser\n### 8.1 0.4.24 browser SOTA map (BROWSER-SOTA-UMBRELLA-0424-MAP)\nNo contract here.\n## 9. End\n');
      writeFileSync(join(brokenDocs, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md'), 'note\n');
      const brokenDocCheck = verifyDocumentaryAcceptanceContract(brokenDocs);
      ctx.recorder.event('landed-scene-write.unmet-documentary-contract', brokenDocCheck);
      if (brokenDocCheck.ok) {
        return simWorldFailure('unmet documentary contract unexpectedly passed', JSON.stringify(brokenDocCheck));
      }

      // E1b: Unmet review completion condition (core review FAIL on fast-lane PR) is held by boardingEnvelope.
      const root = join(ctx.universeRoot, 'unmet-review');
      const repo = join(root, 'repo');
      const stateRoot = join(root, 'state');
      const configRoot = join(root, 'config');
      const reviewDir = join(configRoot, 'review-results');
      mkdirSync(repo, { recursive: true });
      mkdirSync(reviewDir, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      const git = (...args: string[]) => execFileSync(
        'git',
        ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args],
        { cwd: repo, encoding: 'utf8' },
      ).trim();
      git('init', '-q');
      git('commit', '-qm', 'main', '--allow-empty');
      const mainSha = git('rev-parse', 'HEAD');
      git('checkout', '--detach', '-q');
      git('branch', '-f', 'main', mainSha);
      git('update-ref', 'refs/remotes/origin/main', mainSha);
      git('remote', 'add', 'origin', repo);
      mkdirSync(join(repo, 'docs'), { recursive: true });
      writeFileSync(join(repo, 'docs/change.md'), 'change\n');
      git('add', 'docs/change.md');
      git('commit', '-qm', 'change');
      const head = git('rev-parse', 'HEAD');
      const pr: PrInfo = { number: 52963, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim', author: 'sim', files: ['docs/change.md'] };
      const paths: LivePaths = {
        stateRoot, seatState: stateRoot, repo, tools: root,
        ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
        predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
      };
      const policy = loadReviewHoldPolicy();
      const now = Date.parse('2026-12-24T00:51:05Z');
      const deps = {
        stateRoot,
        now: () => new Date(now),
        receipt: () => ({ dir: join(root, 'green') }),
        reviewHold: (p: PrInfo) => reviewAdmission({
          pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: true, now,
          reviews: createReviewIndex(configRoot, () => true)(p.number),
          waivers: readReviewWaivers(stateRoot, policy, p.number),
          carries: () => ({ same: false, unmeasured: false, reason: 'sim: same head' }),
        }, policy),
      } as unknown as LandDeps;
      const before = boardingEnvelope(deps, paths, pr);
      writeFileSync(join(reviewDir, `pr-52963-${head.slice(0, 12)}.json`), JSON.stringify({
        pr: '52963', model: 'sim-reviewer', verdict: 'fail',
        findings: [{ text: 'Core check missing.', class: 'core' }],
        securityFindings: [], mustFix: ['Core check missing.'], shouldFix: [],
        reviewed: true, invalid: false, headCommit: head, at: '2026-12-24T00:51:00.000Z',
      }));
      const after = boardingEnvelope(deps, paths, pr, undefined, before);
      const disabledDeps = {
        ...deps,
        reviewHold: () => ({ admit: true, via: 'clear', why: 'disabled' }),
      } as unknown as LandDeps;
      const disabledAfter = boardingEnvelope(disabledDeps, paths, pr);
      const admission = {
        before: before.lane,
        after: after.lane,
        reviewFail: 'reviewFail' in after && after.reviewFail === true,
        disabledLane: disabledAfter.lane,
      };
      ctx.recorder.event('landed-scene-write.unmet-review-admission', admission);
      if (admission.before !== 'board' || admission.after !== 'held' || !admission.reviewFail || admission.disabledLane !== 'board') {
        return simWorldFailure('unmet review admission differed', JSON.stringify(admission));
      }

      rmSync(brokenDocs, { recursive: true, force: true });
      ctx.recorder.event('simkit.metric', { scenes: registeredScenes.length, routes: docCheck.routeCount, links: docCheck.linkCount });
      return { ok: true };
    },
  },
];
