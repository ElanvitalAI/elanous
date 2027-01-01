import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { decideApp } from '../app-rules/decide.js';
import { loadAppRules, type AppRule } from '../app-rules/load.js';
import { createInstantAppStore, isInstantSlug } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { createAppLifecycleStore } from '../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../nexus/apps/app-lifecycle-ledger.js';
import { createAppSimulationStore } from '../nexus/apps/app-simulation-db.js';
import { formatVersionThumbnailKey, type AppVersionCheckpoint } from '../nexus/apps/app-versions.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { createObjectStore } from '../storage/object-store.js';
import type { AppCard } from './card.js';
import { listAppCards, type AppCardSources } from './list.js';
import { createAppGitRepo } from './on-commit.js';

export type OnePageGrowthNeed = 'stored-data' | 'background-job';

export interface OnePageGrowthAssessment {
  readonly need: OnePageGrowthNeed;
  readonly ruleId: string;
  readonly explanation: string;
}

export type AppGrowResult =
  | {
    readonly status: 'needs-grow-confirmation';
    readonly app: AppCard;
    readonly need: OnePageGrowthNeed;
    readonly ruleId: string;
    readonly explanation: string;
    readonly prompt: string;
  }
  | {
    readonly status: 'grow-refused';
    readonly app: AppCard;
    readonly need: OnePageGrowthNeed;
    readonly ruleId: string;
    readonly reason: string;
    readonly prompt: string;
  }
  | {
    readonly status: 'grown';
    readonly app: AppCard;
    readonly appId: string;
    readonly need: OnePageGrowthNeed;
    readonly ruleId: string;
    readonly explanation: string;
    readonly databaseBacked: true;
    readonly firstScreenPreserved: true;
    readonly versions: readonly AppVersionCheckpoint[];
  };

const ONE_PAGE_STAGE_LABEL = 'one-page stage';
const HOSTED_STAGE_LABEL = 'hosted service';
const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nZsAAAAASUVORK5CYII=',
  'base64',
);

const BACKGROUND_JOB_RE = /\b(?:background\s+jobs?|scheduled\s+jobs?|cron\s+jobs?|background\s+workers?)\b|백그라운드\s*작업|정기\s*작업|주기적\s*실행/iu;
const STORED_DATA_RE = /\b(?:(?:store|save|persist|keep)\s+(?:bookings?|reservations?|records?|data|entries|submissions?|users?|orders?|notes?)|stored\s+data|database|sqlite)\b|저장(?!\s*(?:버튼|단추|아이콘|메뉴|라벨|텍스트))|보관|데이터베이스|디비|기록을\s*남기/iu;

export function detectOnePageGrowthNeed(sentence: string): OnePageGrowthNeed | null {
  const trimmed = sentence.trim();
  if (!trimmed) return null;
  if (BACKGROUND_JOB_RE.test(trimmed)) return 'background-job';
  if (STORED_DATA_RE.test(trimmed)) return 'stored-data';
  return null;
}

function loadRulesSafely(): AppRule[] {
  try { return loadAppRules(); }
  catch { return []; }
}

export function assessOnePageGrowth(need: OnePageGrowthNeed): OnePageGrowthAssessment {
  const rules = loadRulesSafely();
  const baseDecision = rules.length
    ? decideApp({ audience: 'link', storage: 'none', money: 'no', availability: 'while-on' }, rules)
    : null;
  const targetDecision = rules.length
    ? decideApp({ audience: 'link', storage: 'records', money: need === 'background-job' ? 'yes' : 'no', availability: 'while-on' }, rules)
    : null;

  const baseRuleSentence = baseDecision?.rules.find(rule => rule.id === 'form-page')?.why.en
    ?? 'A single page is the smallest form without stored records or payments.';
  const targetRuleId = need === 'background-job' ? 'form-payment' : 'form-records';
  const targetRuleSentence = targetDecision?.rules.find(rule => rule.id === targetRuleId)?.why.en
    ?? (need === 'background-job'
      ? 'A native service and worker handle background jobs.'
      : 'A native service with one file stores the records.');

  const capability = need === 'background-job' ? 'background jobs' : 'stored data';
  const explanation = `${baseRuleSentence} This change requires ${capability}, so the app must grow into a database-backed hosted service. ${targetRuleSentence}`;
  return { need, ruleId: targetRuleId, explanation };
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const pending = `${path}.tmp-${randomUUID()}`;
  writeFileSync(pending, content, { mode: 0o600 });
  renameSync(pending, path);
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function buildGrownManifestYaml(slug: string, title: string, version: string): string {
  return stringifyYaml({
    apiVersion: 'elanous.app/v0',
    slug,
    title,
    version,
    frontend: { kind: 'static-export', out: 'out' },
    roles: {
      owner: { via: 'nexus-session' },
      viewer: { via: 'share-link' },
    },
    tables: {
      records: {
        columns: {
          id: { type: 'text', primary: true },
          data: { type: 'text' },
          created_at: { type: 'timestamp', default: 'now' },
        },
      },
    },
    rpc: {
      list: {
        sql: 'SELECT id, data, created_at FROM records ORDER BY created_at DESC',
        params: {},
        allow: ['owner', 'viewer'],
      },
      save: {
        sql: 'INSERT INTO records (id, data) VALUES (:id, :data)',
        params: { id: { type: 'text' }, data: { type: 'text' } },
        allow: ['owner'],
      },
    },
  });
}

export interface GrowOnePageInput {
  readonly app: AppCard;
  readonly sentence: string;
  readonly confirmGrow?: boolean;
  readonly origin?: string;
  /** Local listener origin, not the caller-controlled HTTP Host. */
  readonly commitOrigin?: string;
}

export async function growOnePageApp(input: GrowOnePageInput, sources: AppCardSources): Promise<AppGrowResult> {
  const need = detectOnePageGrowthNeed(input.sentence);
  if (!need) throw new Error('Requested change does not require growing the one-page app');
  const assessment = assessOnePageGrowth(need);

  if (input.confirmGrow === undefined) {
    return {
      status: 'needs-grow-confirmation',
      app: input.app,
      need: assessment.need,
      ruleId: assessment.ruleId,
      explanation: assessment.explanation,
      prompt: `${assessment.explanation} Confirm to grow this app while keeping its name, link, and earlier versions.`,
    };
  }

  if (input.confirmGrow === false) {
    return {
      status: 'grow-refused',
      app: input.app,
      need: assessment.need,
      ruleId: assessment.ruleId,
      reason: assessment.explanation,
      prompt: assessment.explanation,
    };
  }

  if (!input.app.id.startsWith('page:')) throw new Error('Only a one-page app can grow');
  const slug = input.app.id.slice(5);
  if (!isInstantSlug(slug)) throw new Error('Invalid one-page app id');

  mkdirSync(sources.root, { recursive: true, mode: 0o700 });
  const lock = await acquireLockAsync(join(sources.root, `.app-grow-${slug}.lock`), { breakDeadHolder: true });
  try {
    // Read-only access to the one-page store: never mutate instant-apps.
    const instantStore = createInstantAppStore(join(sources.root, 'instant-apps'), instantAppsPolicy());
    const instantApp = instantStore.read(slug);
    const originalHtml = instantApp ? instantStore.page(slug) : null;
    if (!instantApp || originalHtml === null) throw new Error('One-page app is unavailable to grow');

    const nextVersionNumber = Math.max(0, ...instantApp.versions.map(version => version.n)) + 1;
    const liveVersion = `v${nextVersionNumber}`;
    const appsDir = sources.appsDir ?? join(sources.root, 'apps');
    const appDir = join(appsDir, slug);

    // Never adopt an unrelated service just because it happens to share the slug.
    // In particular, reporting success here would discard the promised first screen.
    if (existsSync(appDir) || sources.host.getManifest(slug)) {
      throw new Error('A hosted app already uses this address; the one-page app was not grown');
    }
    // Claim the directory atomically: a folder created by another process must never be adopted.
    mkdirSync(appsDir, { recursive: true, mode: 0o700 });
    mkdirSync(appDir, { mode: 0o700 });
    writeAtomic(join(appDir, 'out', 'index.html'), originalHtml);
    writeAtomic(join(appDir, 'app.yaml'), buildGrownManifestYaml(slug, instantApp.title, liveVersion));
    let gitWarning: string | undefined;
    if (input.commitOrigin) {
      try {
        await createAppGitRepo({ repoDir: appDir, notifyUrl: `${input.commitOrigin}/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/commit`, initialCommit: true });
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('git init failed') && (error.message.includes('ENOENT') || error.message.includes('Executable not found in $PATH')))) throw error;
        gitWarning = 'Git is unavailable here; manual commits cannot trigger builds on this computer.';
        writeAtomic(join(appDir, '.elanous-git-unavailable'), gitWarning);
      }
    } else {
      gitWarning = 'The local commit endpoint is unavailable; manual commits cannot trigger builds on this computer.';
    }

    const ownsLifecycle = !sources.lifecycleStore;
    const ownsSimulations = !sources.simulations;
    const lifecycle = sources.lifecycleStore ? sources.lifecycleStore() : createAppLifecycleStore(join(sources.root, 'app-lifecycle.sqlite'));
    const simulations = sources.simulations ? sources.simulations() : createAppSimulationStore(join(sources.root, 'app-simulation.sqlite'));
    const thumbnails = sources.thumbnails ?? createObjectStore({
      provider: 'local', localDir: join(sources.root, 'objects'), bucket: '', publicBucket: '', prefix: '',
    });
    const versions = sources.versions();

    try {
      const existingEvents = lifecycle.events(slug);
      const existingReceipts = simulations.snapshot(slug).receipts;

      if (!existingEvents.some(event => event.id === `grow-created-${slug}`)) {
        const createdAt = instantApp.versions[0]?.at ?? new Date().toISOString();
        lifecycle.appendEvent(createAppLifecycleEvent({
          appId: slug,
          action: 'created',
          environment: 'live',
          actor: 'user',
          outcome: 'succeeded',
        }, { id: () => `grow-created-${slug}`, now: () => new Date(createdAt) }));
      }

      for (const pageVersion of instantApp.versions) {
        const versionId = String(pageVersion.n);
        const eventId = `grow-page-${slug}-v${pageVersion.n}`;
        const runId = `grow-page-run-${slug}-v${pageVersion.n}`;
        const receiptId = `grow-page-receipt-${slug}-v${pageVersion.n}`;
        const pageContent = instantStore.page(slug, pageVersion.n) ?? originalHtml;
        const fingerprint = /^[a-f0-9]{64}$/i.test(pageVersion.sha) ? pageVersion.sha.toLowerCase() : sha256Hex(pageContent);
        const thumbnailObjectKey = formatVersionThumbnailKey(slug, versionId, fingerprint, receiptId);

        if (!existingEvents.some(event => event.id === eventId)) {
          lifecycle.appendEvent(createAppLifecycleEvent({
            appId: slug,
            action: 'simulated',
            environment: 'simulation',
            actor: 'system',
            outcome: 'succeeded',
            appVersion: versionId,
            appFingerprint: fingerprint,
            receiptId,
            runId,
          }, { id: () => eventId, now: () => new Date(pageVersion.at) }));
        }
        if (!existingReceipts.some(receipt => receipt.id === receiptId)) {
          simulations.record({
            runId,
            events: [{ kind: 'app.sim.step', appId: slug, runId, ts: pageVersion.n, data: { step: 'preview', message: 'One-page version', receiptId } }],
            receipts: [{ id: receiptId, appId: slug, runId, appFingerprint: fingerprint, outcome: 'passed', summary: `One-page version ${pageVersion.n}` }],
          });
        }
        if (!thumbnails.head(thumbnailObjectKey).exists) {
          thumbnails.put(thumbnailObjectKey, PLACEHOLDER_PNG, { contentType: 'image/png' });
        }
        versions.checkpoint(slug, {
          eventId,
          trigger: 'edit',
          summary: `One-page version ${pageVersion.n}`,
          thumbnailObjectKey,
          stage: 'one-page',
          stageLabel: ONE_PAGE_STAGE_LABEL,
        });
      }

      const hostedEventId = `grow-hosted-${slug}-${liveVersion}`;
      const hostedRunId = `grow-hosted-run-${slug}-${liveVersion}`;
      const hostedReceiptId = `grow-hosted-receipt-${slug}-${liveVersion}`;
      const hostedFingerprint = sha256Hex(originalHtml);
      const hostedThumbnailKey = formatVersionThumbnailKey(slug, liveVersion, hostedFingerprint, hostedReceiptId);
      const now = new Date();

      if (!existingEvents.some(event => event.id === hostedEventId)) {
        lifecycle.appendEvent(createAppLifecycleEvent({
          appId: slug,
          action: 'promoted',
          environment: 'live',
          actor: 'user',
          outcome: 'succeeded',
          appVersion: liveVersion,
          appFingerprint: hostedFingerprint,
          receiptId: hostedReceiptId,
          runId: hostedRunId,
        }, { id: () => hostedEventId, now: () => now }));
      }
      if (!existingReceipts.some(receipt => receipt.id === hostedReceiptId)) {
        simulations.record({
          runId: hostedRunId,
          events: [{ kind: 'app.sim.step', appId: slug, runId: hostedRunId, ts: nextVersionNumber, data: { step: 'preview', message: 'Grown service', receiptId: hostedReceiptId } }],
          receipts: [{ id: hostedReceiptId, appId: slug, runId: hostedRunId, appFingerprint: hostedFingerprint, outcome: 'passed', summary: 'Grown to database-backed service' }],
        });
      }
      if (!thumbnails.head(hostedThumbnailKey).exists) {
        thumbnails.put(hostedThumbnailKey, PLACEHOLDER_PNG, { contentType: 'image/png' });
      }
      versions.checkpoint(slug, {
        eventId: hostedEventId,
        trigger: 'deploy',
        summary: 'Grown to database-backed hosted service',
        thumbnailObjectKey: hostedThumbnailKey,
        stage: 'hosted',
        stageLabel: HOSTED_STAGE_LABEL,
      });

      if (!sources.host.getManifest(slug)) {
        if (!sources.host.mountDirectory) throw new Error('Hosted app mounting is unavailable');
        sources.host.mountDirectory(slug);
      }

      const listedVersions = versions.list(slug);
      const origin = input.origin ?? 'http://localhost';
      const grownCard = listAppCards(sources, origin).find(card => card.id === `hosted:${slug}`);
      if (!grownCard) throw new Error('Grown app card could not be loaded');

      return {
        status: 'grown',
        app: gitWarning && !grownCard.reason?.includes(gitWarning) ? { ...grownCard, reason: [grownCard.reason, gitWarning].filter(Boolean).join(' ') } : grownCard,
        appId: slug,
        need: assessment.need,
        ruleId: assessment.ruleId,
        explanation: assessment.explanation,
        databaseBacked: true,
        firstScreenPreserved: true,
        versions: listedVersions,
      };
    } finally {
      versions.close();
      if (ownsSimulations) simulations.close();
      if (ownsLifecycle) lifecycle.close();
    }
  } finally {
    lock.release();
  }
}
