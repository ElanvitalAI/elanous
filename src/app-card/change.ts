import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AppTryChangeManager, type AppTryChangeSession } from '../nexus/apps/app-try-change.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import type { AppCard } from './card.js';
import { assessOnePageGrowth, detectOnePageGrowthNeed, type AppGrowResult } from './grow.js';

export interface AppChangeRequest {
  readonly sentence: string;
  readonly liveDataFingerprint?: string;
  readonly projectId?: string;
  readonly projectAppIds?: readonly string[];
  readonly appName?: string;
  readonly changedQuestionIds?: readonly string[];
  readonly confirmGrow?: boolean;
}

export interface AppChangeBuildInput {
  readonly app: AppCard;
  readonly sentence: string;
  readonly baseVersionId: string;
  readonly baseFingerprint: string;
}

export interface AppChangeBuildOutput {
  readonly previewVersionId: string;
  readonly previewFingerprint: string;
  readonly previewUrl: string;
  readonly touchedDocuments: readonly string[];
  readonly changedQuestionIds?: readonly string[];
}

export interface AppChangeAsBuiltRecord extends AppChangeBuildOutput {
  readonly appId: string;
  readonly sentence: string;
  readonly liveVersion: string;
  readonly liveDataFingerprint: string;
  readonly changeId: string;
  readonly recordedAt: string;
}

export interface AppChangeDeps {
  readonly root: string;
  readonly now?: () => Date;
  readonly manager?: AppTryChangeManager;
  readonly buildPreview?: (input: AppChangeBuildInput) => Promise<AppChangeBuildOutput> | AppChangeBuildOutput;
  readonly growApp?: (input: { readonly app: AppCard; readonly sentence: string; readonly confirmGrow?: boolean }) => Promise<AppGrowResult> | AppGrowResult;
}

export type AppChangeResolution =
  | { readonly status: 'needs-app-choice'; readonly prompt: string; readonly options: readonly AppCard[] }
  | { readonly status: 'no-app-match'; readonly prompt: string; readonly options: readonly AppCard[] };

export interface AppChangePreview {
  readonly status: 'preview-created';
  readonly app: AppCard;
  readonly session: AppTryChangeSession;
  readonly previewUrl: string;
  readonly asBuiltFile: string;
  readonly touchedDocuments: readonly string[];
  readonly questionsToRepeat: readonly string[];
  readonly liveVersion: string;
  readonly liveDataFingerprint: string;
}

const normalize = (value: string): string => value.trim().toLocaleLowerCase();
const keyFor = (appId: string, sentence: string): string =>
  createHash('sha256').update(`${appId}\0${sentence.trim()}`).digest('hex').slice(0, 16);
const fingerprintFor = (appId: string, version: string, data: string): string =>
  createHash('sha256').update(`${appId}\0${version}\0${data}`).digest('hex');
const appNameMatches = (app: AppCard, value: string): boolean => {
  const needle = normalize(value);
  const slug = app.id.startsWith('page:') ? app.id.slice(5) : app.id.startsWith('hosted:') ? app.id.slice(7) : app.id;
  return needle === normalize(app.id) || needle === normalize(app.title) || needle === normalize(slug);
};

export function resolveAppForChange(request: AppChangeRequest, apps: readonly AppCard[]): AppCard | AppChangeResolution {
  const sentence = request.sentence.trim();
  if (!sentence) return { status: 'no-app-match', prompt: 'Which app should I change, or should I create a new one?', options: apps };
  const explicit = request.appName?.trim();
  if (explicit) {
    const matches = apps.filter(app => appNameMatches(app, explicit));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) return { status: 'needs-app-choice', prompt: `Which app should I change: ${matches.map(app => app.title).join(' or ')}?`, options: matches };
    return { status: 'no-app-match', prompt: `새 앱인가요, ${explicit}을(를) 고칠까요?`, options: apps };
  }
  const projectMatches = (request.projectAppIds ?? []).map(id => apps.find(app => app.id === id)).filter((app): app is AppCard => !!app);
  if (projectMatches.length === 1) return projectMatches[0]!;
  if (projectMatches.length > 1) return { status: 'needs-app-choice', prompt: `Which app should I change: ${projectMatches.map(app => app.title).join(' or ')}?`, options: projectMatches };
  const mentioned = apps.filter(app => {
    const text = normalize(sentence);
    return text.includes(normalize(app.id)) || text.includes(normalize(app.title));
  });
  if (mentioned.length === 1) return mentioned[0]!;
  if (mentioned.length > 1) return { status: 'needs-app-choice', prompt: `Which app should I change: ${mentioned.map(app => app.title).join(' or ')}?`, options: mentioned };
  return { status: 'no-app-match', prompt: 'Which app should I change, or should I create a new one?', options: apps };
}

function readRecord(path: string): AppChangeAsBuiltRecord | null {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const value = JSON.parse(raw) as AppChangeAsBuiltRecord;
  if (!value || typeof value.appId !== 'string' || typeof value.previewUrl !== 'string') throw new Error('Invalid app change record');
  return value;
}

function recordAsBuilt(path: string, record: AppChangeAsBuiltRecord): void {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  try { writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

export async function changeAppFromSentence(
  request: AppChangeRequest,
  apps: readonly AppCard[],
  deps: AppChangeDeps,
): Promise<AppChangePreview | AppChangeResolution | AppGrowResult> {
  const resolved = resolveAppForChange(request, apps);
  if ('status' in resolved) return resolved;
  const sentence = request.sentence.trim();
  const growthNeed = resolved.kind === 'page' ? detectOnePageGrowthNeed(sentence) : null;
  if (growthNeed) {
    if (deps.growApp) return deps.growApp({ app: resolved, sentence, confirmGrow: request.confirmGrow });
    const assessment = assessOnePageGrowth(growthNeed);
    if (request.confirmGrow === undefined) {
      return {
        status: 'needs-grow-confirmation',
        app: resolved,
        need: assessment.need,
        ruleId: assessment.ruleId,
        explanation: assessment.explanation,
        prompt: `${assessment.explanation} Confirm to grow this app while keeping its name, link, and earlier versions.`,
      };
    }
    if (request.confirmGrow === false) {
      return {
        status: 'grow-refused',
        app: resolved,
        need: assessment.need,
        ruleId: assessment.ruleId,
        reason: assessment.explanation,
        prompt: assessment.explanation,
      };
    }
    throw new Error('App growth handler is unavailable');
  }
  if (!resolved.liveVersion) return { status: 'no-app-match', prompt: `Which app should I change, or should I create a new one?`, options: apps };
  if (!deps.buildPreview) throw new Error('App preview builder is unavailable');
  const liveDataFingerprint = request.liveDataFingerprint ?? fingerprintFor(resolved.id, resolved.liveVersion, 'live-data');
  const file = join(deps.root, '.elanous', 'as-built', `${resolved.id}-${keyFor(resolved.id, sentence)}.json`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = await acquireLockAsync(`${file}.lock`, { breakDeadHolder: true, maxTries: 12_000 });
  try {
  const prior = readRecord(file);
  if (prior) {
    const manager = deps.manager ?? new AppTryChangeManager({ now: deps.now });
    const session = manager.startPreview({
      changeId: prior.changeId, appId: prior.appId,
      baseCheckpoint: { versionId: prior.liveVersion, fingerprint: prior.liveDataFingerprint },
      previewVersionId: prior.previewVersionId, previewFingerprint: prior.previewFingerprint,
      previewUrl: prior.previewUrl, summary: prior.sentence,
    });
    return previewResult(resolved, session, file, prior);
  }
  const baseFingerprint = liveDataFingerprint;
  const built = await deps.buildPreview({ app: resolved, sentence, baseVersionId: resolved.liveVersion, baseFingerprint });
  const manager = deps.manager ?? new AppTryChangeManager({ now: deps.now });
  const session = manager.startPreview({
    changeId: `try-${keyFor(resolved.id, sentence)}`,
    appId: resolved.id,
    baseCheckpoint: { versionId: resolved.liveVersion, fingerprint: baseFingerprint },
    previewVersionId: built.previewVersionId,
    previewFingerprint: built.previewFingerprint,
    previewUrl: built.previewUrl,
    summary: sentence,
  });
  const record: AppChangeAsBuiltRecord = {
    ...built,
    changedQuestionIds: built.changedQuestionIds ?? request.changedQuestionIds ?? [],
    appId: resolved.id,
    sentence,
    liveVersion: resolved.liveVersion,
    liveDataFingerprint,
    changeId: session.changeId,
    recordedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  if (!lock.stillHeld()) throw new Error('App change lock was lost before recording the preview');
  recordAsBuilt(file, record);
  const saved = readRecord(file) ?? record;
  return previewResult(resolved, session, file, saved);
  } finally {
    lock.release();
  }
}

function previewResult(app: AppCard, session: AppTryChangeSession, file: string, record: AppChangeAsBuiltRecord): AppChangePreview {
  return {
    status: 'preview-created',
    app: { ...app, state: 'preview', previewAddress: record.previewUrl },
    session,
    previewUrl: record.previewUrl,
    asBuiltFile: file,
    touchedDocuments: record.touchedDocuments,
    questionsToRepeat: record.changedQuestionIds ?? [],
    liveVersion: record.liveVersion,
    liveDataFingerprint: record.liveDataFingerprint,
  };
}

export function changeIdFor(appId: string, sentence: string): string {
  return `try-${keyFor(appId, sentence)}`;
}
