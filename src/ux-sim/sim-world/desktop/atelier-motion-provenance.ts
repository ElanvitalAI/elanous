import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GENERATED_ASSET_DISCLOSURE,
  attemptGitAddWithProvenanceGuard,
  checkGitStagedGeneratedVideos,
  provenanceSidecarPath,
  readArtifactProvenanceSidecar,
  type MotionArtifactProvenanceInput,
} from '../../../ad-pipeline/provenance.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPH_PATH = join(import.meta.dir, '../../../../graphs/video/motion-provenance.yaml');

interface VerifyNodeResult {
  readonly status?: string;
  readonly delivered_count?: number;
  readonly refused_reasons?: readonly string[];
  readonly delivery_results?: readonly { readonly status: string; readonly delivered: boolean }[];
}

function readVerifyOutput(state: Awaited<ReturnType<typeof runGraph>>): VerifyNodeResult | undefined {
  for (const node of state.nodes) {
    if (!node.output) continue;
    const parsed = typeof node.output === 'string'
      ? (JSON.parse(node.output) as { result?: VerifyNodeResult } & VerifyNodeResult)
      : (node.output as { result?: VerifyNodeResult } & VerifyNodeResult);
    const result = parsed?.result ?? parsed;
    if (result && typeof result.delivered_count === 'number') {
      return result;
    }
  }
  return undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-MOTION-PROVENANCE',
    title: 'Sidecar provenance for rendered motion artifacts and git-add refusal for generated videos',
    async run(ctx) {
      const workRoot = join(ctx.universeRoot, 'motion-provenance-work');
      mkdirSync(workRoot, { recursive: true });

      // 1. U1 + C1: synthetic render artifact (2 generated cuts + 1 music track) -> sidecar provenance written & delivered.
      const artifactPath = join(workRoot, 'showcase-render.mp4');
      writeFileSync(artifactPath, Buffer.from('synthetic-mp4-mdat-payload'));

      const provenanceInput: MotionArtifactProvenanceInput = {
        artifactPath,
        cuts: [
          {
            cutId: 'cut-1',
            source: 'generated',
            provider: 'synthetic-video-provider',
            model: 'gen-video-v1',
            prompt: 'Product hero turntable in soft studio light',
            seed: 4201,
            cost: { usd: 0.2, credits: 15, currency: 'USD', source: 'seat' },
          },
          {
            cutId: 'cut-2',
            source: 'generated',
            provider: 'synthetic-video-provider',
            model: 'gen-video-v1',
            prompt: 'Macro UI transition reveal with clean typography',
            seed: 4202,
            cost: { usd: 0.12, credits: 10, currency: 'USD', source: 'seat' },
          },
        ],
        musicManifest: [
          {
            trackId: 'bgm-01',
            title: 'Upbeat Studio Pulse',
            provider: 'synthetic-music-catalog',
            license: 'commercial-sync',
            licenseRef: 'lic-sync-2026-001',
            cost: { usd: 0.05, credits: 0, currency: 'USD', source: 'subscription' },
          },
        ],
      };

      const deliveryState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: { artifacts: [{ artifactPath, provenanceInput }] },
        deps: { root: join(workRoot, 'graph-state-1') },
      });
      if (deliveryState.status !== 'done' || deliveryState.path.at(-1) !== 'done') {
        return simWorldFailure(
          `Expected graph terminal 'done', got status=${deliveryState.status} path=${deliveryState.path.join('->')}`,
          'delivery-failed',
        );
      }

      const sidecarPath = provenanceSidecarPath(artifactPath);
      if (!existsSync(sidecarPath)) {
        return simWorldFailure(`Missing sidecar provenance file at ${sidecarPath}`, 'missing-sidecar');
      }
      const sidecar = readArtifactProvenanceSidecar(artifactPath);
      if (sidecar.status !== 'ok') {
        return simWorldFailure(`Sidecar read failed: ${sidecar.reason}`, 'sidecar-invalid');
      }
      if (
        sidecar.provenance.schema !== 'ad-provenance@1'
        || sidecar.provenance.provenance !== 'generated'
        || sidecar.provenance.disclosure?.step !== GENERATED_ASSET_DISCLOSURE.step
        || sidecar.provenance.disclosure?.text !== GENERATED_ASSET_DISCLOSURE.text
        || sidecar.provenance.cuts.length !== 2
        || sidecar.provenance.musicManifest.length !== 1
        || sidecar.provenance.totalCost.usd !== 0.37
        || sidecar.provenance.totalCost.credits !== 25
      ) {
        return simWorldFailure(`Sidecar fields mismatch: ${readFileSync(sidecarPath, 'utf8')}`, 'sidecar-mismatch');
      }

      // Check repeated/idempotent run on the same artifact.
      const repeatState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: { artifacts: [{ artifactPath, provenanceInput }] },
        deps: { root: join(workRoot, 'graph-state-repeat') },
      });
      if (repeatState.status !== 'done' || repeatState.path.at(-1) !== 'done') {
        return simWorldFailure(`Repeated delivery failed: ${repeatState.path.join('->')}`, 'repeat-failed');
      }

      // 2. C1 + E1: git add of generated video path must be refused with reason line, leaving git index clean.
      const repoDir = join(workRoot, 'repo');
      mkdirSync(repoDir, { recursive: true });
      const initRes = spawnSync('git', ['init', '-q'], { cwd: repoDir, encoding: 'utf8' });
      if (initRes.status !== 0) {
        return simWorldFailure(`git init failed: ${initRes.stderr}`, 'git-init-failed');
      }
      const repoVideo = join(repoDir, 'generated-cut.mp4');
      writeFileSync(repoVideo, Buffer.from('synthetic-generated-video-bytes'));
      const repoGraphState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: {
          artifacts: [{ artifactPath: repoVideo, provenanceInput: { ...provenanceInput, artifactPath: repoVideo } }],
          repoDir,
          gitAddPaths: ['generated-cut.mp4'],
        },
        deps: { root: join(workRoot, 'graph-state-git') },
      });
      const gitGuard = attemptGitAddWithProvenanceGuard(repoDir, ['generated-cut.mp4']);
      const stagedCheck = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: repoDir, encoding: 'utf8' });
      if (
        repoGraphState.path.at(-1) !== 'failed'
        || gitGuard.ok
        || gitGuard.status !== 'rejected'
        || !gitGuard.reason?.includes('Refused git add for generated video path')
        || stagedCheck.stdout.trim() !== ''
      ) {
        return simWorldFailure(
          `Expected git add refusal for generated video, got path=${repoGraphState.path.join('->')} guard=${JSON.stringify(gitGuard)}`,
          'git-add-not-refused',
        );
      }

      // 3. E1: missing provenance -> delivered 0, refused reason line.
      const missingVideo = join(workRoot, 'no-provenance.mp4');
      writeFileSync(missingVideo, Buffer.from('video-without-provenance'));
      const missingState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: { artifacts: [{ artifactPath: missingVideo }] },
        deps: { root: join(workRoot, 'graph-state-missing') },
      });
      const missingVerify = readVerifyOutput(missingState);
      if (
        missingState.path.at(-1) !== 'failed'
        || missingVerify?.status !== 'rejected'
        || missingVerify?.delivered_count !== 0
        || !missingVerify?.refused_reasons?.some((r) => r.includes('Missing provenance sidecar'))
      ) {
        return simWorldFailure(`Missing provenance was not rejected: ${JSON.stringify(missingVerify)}`, 'missing-not-rejected');
      }

      // 4. E1: customer name included -> delivered 0, refused reason line.
      const customerVideo = join(workRoot, 'customer-leak.mp4');
      writeFileSync(customerVideo, Buffer.from('video-with-customer-name'));
      const customerState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: {
          artifacts: [{
            artifactPath: customerVideo,
            provenanceInput: {
              ...provenanceInput,
              artifactPath: customerVideo,
              cuts: [
                { ...provenanceInput.cuts[0]!, prompt: 'Launch video for Northstar Corp' },
                provenanceInput.cuts[1]!,
              ],
            },
          }],
          forbiddenCustomerNames: ['Northstar Corp'],
        },
        deps: { root: join(workRoot, 'graph-state-customer') },
      });
      if (customerState.path.at(-1) !== 'failed') {
        return simWorldFailure(`Customer name leak was not rejected: ${customerState.path.join('->')}`, 'customer-not-rejected');
      }

      // 5. Rule B: unreadable/corrupt provenance sidecar and unreadable git repo -> unmeasurable, never approved/0.
      const corruptVideo = join(workRoot, 'corrupt.mp4');
      writeFileSync(corruptVideo, Buffer.from('corrupt-provenance-video'));
      writeFileSync(provenanceSidecarPath(corruptVideo), '{not-valid-json', 'utf8');
      const corruptState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: { artifacts: [{ artifactPath: corruptVideo }] },
        deps: { root: join(workRoot, 'graph-state-corrupt') },
      });
      const corruptVerify = readVerifyOutput(corruptState);
      const nonGitRead = checkGitStagedGeneratedVideos(join(workRoot, 'not-a-git-repo'));
      if (
        corruptState.path.at(-1) !== 'failed'
        || corruptVerify?.status !== 'unmeasurable'
        || corruptVerify?.delivered_count !== 0
        || !corruptVerify?.refused_reasons?.some((r) => r.includes('Could not read provenance sidecar'))
        || nonGitRead.status !== 'unreadable'
        || !nonGitRead.reason?.includes('Could not read git staged files')
      ) {
        return simWorldFailure(
          `Unreadable read did not return unmeasurable/unreadable: path=${corruptState.path.join('->')} status=${String(corruptVerify?.status)} deliveredCount=${String(corruptVerify?.delivered_count)} gitStatus=${nonGitRead.status}`,
          'unreadable-collapsed',
        );
      }

      // 6. Rule C: batch isolation — first item broken/unreadable, second valid item still delivers.
      const batchState = await runGraph(GRAPH_PATH, {
        quiet: true,
        input: {
          artifacts: [
            { artifactPath: corruptVideo },
            { artifactPath, provenanceInput },
          ],
        },
        deps: { root: join(workRoot, 'graph-state-batch') },
      });
      const batchVerify = readVerifyOutput(batchState);
      if (
        batchState.path.at(-1) !== 'done'
        || batchVerify?.delivered_count !== 1
        || batchVerify?.delivery_results?.[0]?.status !== 'unmeasurable'
        || batchVerify?.delivery_results?.[1]?.delivered !== true
      ) {
        return simWorldFailure(
          `Batch isolation failed: path=${batchState.path.join('->')} deliveredCount=${String(batchVerify?.delivered_count)} item0=${String(batchVerify?.delivery_results?.[0]?.status)} item1Delivered=${String(batchVerify?.delivery_results?.[1]?.delivered)}`,
          'batch-isolation-failed',
        );
      }

      ctx.recorder.event('motion.provenance.verified', {
        sidecarPath,
        totalCostUsd: sidecar.provenance.totalCost.usd,
        gitRefusalReason: gitGuard.reason,
        batchDeliveredCount: batchVerify.delivered_count,
      });
      return { ok: true };
    },
  },
];
