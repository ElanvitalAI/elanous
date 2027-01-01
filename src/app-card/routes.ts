// The owner-only action roster. Actions are deliberately not implemented in this cell.
export const MY_APPS_PATH = '/v1/my-apps';
export const isMyAppsPath = (path: string): boolean => path === MY_APPS_PATH || path.startsWith(`${MY_APPS_PATH}/`);

import { APP_ACTIONS } from './acts.js';
import { handleAppCardJobs } from './acts/jobs.js';
import { handleBuildLogRead } from './acts/build-log.js';

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { AppRunLogRecord } from '../nexus/apps/app-run-log.js';

const logRecordId = (record: AppRunLogRecord): string => createHash('sha256').update(JSON.stringify(record)).digest('hex');
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { listAppCards, type AppCardSources } from './list.js';
import { pagePlace } from './acts/place.js';
import { changeAppFromSentence, type AppChangeRequest } from './change.js';
import { growOnePageApp } from './grow.js';
import { COMMIT_KEY_HEADER, commitKeyMatches, onAppCommit, readAppCommitBuilds } from './on-commit.js';
import { isInstantSlug } from '../instant-apps/store.js';
import { ownerKeyAuth } from '../nexus/api/meta-auth.js';
import { publicAppAddress } from '../nexus/apps/console-address.js';
import { fingerGap, gapAnswer } from '../nexus/api/finger-of-request.js';
import { gradeAct } from './acts/grade.js';
import { readPagePicture } from './page-picture.js';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export async function handleMyApps(req: Request, source: AppCardSources | undefined): Promise<Response> {
  const parts = new URL(req.url).pathname.slice(MY_APPS_PATH.length).split('/').slice(1);
  if (parts.length === 2 && parts[0] && parts[1] === 'jobs' && (req.method === 'GET' || req.method === 'POST')) {
    let appId: string;
    try { appId = decodeURIComponent(parts[0]); } catch { return json({ error: 'invalid-app' }, 400); }
    const slug = appId.startsWith('hosted:') ? appId.slice(7) : appId;
    const cronJobs = source?.host?.getManifest(slug)?.scheduledJobs;
    if (!(req.method === 'GET' && cronJobs)) return handleAppCardJobs(req, parts[0], source?.jobs);
  }
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'picture') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    const params = new URL(req.url).searchParams;
    const version = params.get('v');
    const size = params.get('size');
    if (!id.startsWith('page:') || !version || !/^[1-9]\d*$/.test(version) || (size !== 'wide' && size !== 'phone') || params.getAll('v').length !== 1 || params.getAll('size').length !== 1) return json({ error: 'invalid-picture-request' }, 400);
    const bytes = readPagePicture(source.root, id.slice(5), Number(version), size);
    return bytes ? new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } }) : json({ error: 'not-found' }, 404);
  }
  if (req.method === 'POST' && parts.length === 1 && parts[0] === 'change') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (!isRecord(body) || typeof body.sentence !== 'string' || !body.sentence.trim()) {
      return json({ error: 'sentence-required' }, 400);
    }
    try {
      const apps = listAppCards(source, new URL(req.url).origin);
      const projectId = typeof body.projectId === 'string' ? body.projectId : undefined;
      const suppliedProjectApps = Array.isArray(body.projectAppIds) && body.projectAppIds.every(id => typeof id === 'string')
        ? body.projectAppIds as string[] : undefined;
      const request: AppChangeRequest = {
        sentence: body.sentence,
        ...(typeof body.liveDataFingerprint === 'string' ? { liveDataFingerprint: body.liveDataFingerprint } : {}),
        ...(projectId ? { projectId } : {}),
        projectAppIds: suppliedProjectApps ?? (projectId ? source.projectApps?.(projectId) : undefined),
        ...(typeof body.appName === 'string' ? { appName: body.appName } : {}),
        changedQuestionIds: Array.isArray(body.changedQuestionIds) && body.changedQuestionIds.every(id => typeof id === 'string')
          ? body.changedQuestionIds as string[] : undefined,
        ...(typeof body.confirmGrow === 'boolean' ? { confirmGrow: body.confirmGrow } : {}),
      };
      const origin = new URL(req.url).origin;
      const result = await changeAppFromSentence(request, apps, {
        root: source.root,
        buildPreview: input => pagePlace(source, input.app.id.slice(5)).preview(input, source),
        growApp: input => growOnePageApp({ ...input, origin, commitOrigin: source.commitOrigin }, source),
      });
      if (result.status === 'preview-created' || result.status === 'grown') return json({ result }, 201);
      if (result.status === 'needs-app-choice' || result.status === 'needs-grow-confirmation' || result.status === 'grow-refused') {
        return json({ result }, 409);
      }
      return json({ result }, 404);
    } catch { return json({ error: 'app-change-unavailable' }, 503); }
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] && parts[1] === 'protect') {
    if (!source?.host.setProtection || !source.host.clearProtection || !source.host.protectionStatus) return json({ error: 'app-protection-unavailable' }, 503);
    const appId = decodeURIComponent(parts[0]);
    const appSlug = appId.startsWith('hosted:') ? appId.slice('hosted:'.length) : '';
    if (!appSlug || !source.host.slugs.includes(appSlug)) return json({ error: 'no-such-app' }, 404);
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (!isRecord(body) || (body.environment !== 'preview' && body.environment !== 'live')) return json({ error: 'environment-required' }, 400);
    const environment = body.environment;
    try {
      if (body.enabled === false) source.host.clearProtection(appSlug, environment);
      else if (typeof body.password === 'string' && body.password.length > 0) source.host.setProtection(appSlug, environment, body.password);
      else return json({ error: 'password-required' }, 400);
      return json({ protection: source.host.protectionStatus(appSlug, environment) }, 200);
    } catch { return json({ error: 'app-protection-unavailable' }, 503); }
  }
  if (parts.length >= 2 && parts[1] === 'limits') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('hosted:')) return json({ error: 'invalid-app' }, 400);
    const slug = id.slice(7);
    try {
      if (req.method === 'GET' && parts.length === 2 && source.host.limitSnapshot) return json(source.host.limitSnapshot(slug), 200);
      if (req.method === 'POST' && parts.length === 3 && /^[a-f0-9]{64}$/.test(parts[2] ?? '') && source.host.blockVisitorForDay)
        return source.host.blockVisitorForDay(slug, parts[2]!) ? json({ ok: true }, 200) : json({ error: 'not-found' }, 404);
    } catch { return json({ error: 'limits-unavailable' }, 503); }
    return json({ error: 'not-found' }, 404);
  }
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'logs') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('hosted:')) return json({ error: 'invalid-app' }, 400);
    if (!source.userSlug || !source.host.readRunLogs) return json({ error: 'logs-unavailable' }, 503);
    try {
      const records = await source.host.readRunLogs(id.slice(7), source.userSlug);
      if (records === null) return json({ error: 'not-found' }, 404);
      const url = new URL(req.url);
      const ref = url.searchParams.get('ref');
      if (ref !== null) {
        if (!/^[a-f0-9]{64}$/u.test(ref)) return json({ error: 'invalid-reference' }, 400);
        const index = records.findIndex(record => logRecordId(record) === ref && record.stream === 'stderr');
        if (index < 0) return json({ error: 'log-reference-not-found' }, 404);
        return json({ records: records.slice(Math.max(0, index - 10), index + 11), selected: index - Math.max(0, index - 10) }, 200);
      }
      const raw = url.searchParams.get('before');
      const before = raw === null ? records.length : Number(raw);
      if (!Number.isSafeInteger(before) || before < 0 || before > records.length) return json({ error: 'invalid-cursor' }, 400);
      const start = Math.max(0, before - 50);
      return json({ records: records.slice(start, before).map(record => ({ ...record, ref: logRecordId(record) })), before: start }, 200);
    } catch { return json({ error: 'logs-unavailable' }, 503); }
  }
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'place') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    try {
      const id = decodeURIComponent(parts[0] ?? '');
      const app = listAppCards(source, new URL(req.url).origin).find(item => item.id === id);
      if (!app) return json({ error: 'no-such-app' }, 404);
      if (app.kind !== 'page') return json({ error: 'place-unavailable' }, 501);
      const place = pagePlace(source, id.slice(5));
      const acts = ['preview', 'publish', 'rollback', 'stop', 'start', 'logs', 'values', 'numbers', 'address', 'cost'] as const;
      return json({ location: app.runtimeLocation, capabilities: Object.fromEntries(acts.map(act => [act, place.check(app.kind, act)])) }, 200);
    } catch { return json({ error: 'place-unavailable' }, 503); }
  }
  if (req.method === 'GET' && parts.length === 2 && parts[1] === 'numbers') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('hosted:')) return json({ error: 'invalid-app' }, 400);
    try {
      const numbers = source.host.readNumbers?.(id.slice(7));
      return numbers ? json(numbers, 200) : json({ error: 'not-found' }, 404);
    } catch { return json({ error: 'numbers-unavailable' }, 503); }
  }
  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'grade') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('page:')) return json({ error: 'grade-unavailable' }, 501);
    const slug = id.slice(5);
    try {
      if (source.host.slugs.includes(slug) || source.lifecycles().some(item => item.appId === slug)) return json({ error: 'grade-unavailable' }, 501);
      if (!createInstantAppStore(join(source.root, 'instant-apps'), instantAppsPolicy()).read(slug)) return json({ error: 'no-such-app' }, 404);
      return await gradeAct(req, slug, source.linkDir);
    } catch { return json({ error: 'grade-unavailable' }, 503); }
  }
  if (parts.length >= 2 && parts[1] === 'people') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('hosted:')) return json({ error: 'invalid-app' }, 400);
    const slug = id.slice(7);
    try {
      if (req.method === 'GET' && parts.length === 2 && source.host.listPeople) return json({ people: source.host.listPeople(slug) }, 200);
      if (req.method === 'DELETE' && parts.length === 3 && source.host.removePerson) return source.host.removePerson(slug, parts[2]!) ? json({ ok: true }, 200) : json({ error: 'not-found' }, 404);
      if (req.method === 'POST' && parts.length === 2 && source.host.createPerson) {
        let body: unknown;
        try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
        if (!isRecord(body) || typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200 || !Number.isSafeInteger(body.days) || (body.days as number) < 1 || (body.days as number) > 365) return json({ error: 'name-and-days-required' }, 400);
        const requestUrl = new URL(req.url);
        const address = source.userSlug ? publicAppAddress({ appSlug: slug, userSlug: source.userSlug }) : requestUrl.hostname === 'localhost' || requestUrl.hostname === '127.0.0.1' ? `http://${slug}.app.localhost${requestUrl.port ? `:${requestUrl.port}` : ''}` : null;
        if (!address) return json({ error: 'app-address-unavailable' }, 503);
        const invitation = source.host.createPerson(slug, 'owner', body.name, (body.days as number) * 86400000);
        const link = new URL('/__auth/accept', address);
        link.searchParams.set('token', invitation.token);
        return json({ id: invitation.id, link: link.href, expiresAt: invitation.expiresAt }, 201);
      }
    } catch { return json({ error: 'people-unavailable' }, 503); }
    return json({ error: 'not-found' }, 404);
  }
  if (parts.length >= 2 && parts[1] === 'jobs') {
    if (!source?.scheduledJobs) return json({ error: 'scheduled-jobs-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0] ?? ''); } catch { return json({ error: 'invalid-app' }, 400); }
    const slug = id.startsWith('hosted:') ? id.slice(7) : id;
    if (!id.startsWith('hosted:') && !(req.method === 'GET' && parts.length === 2 && source.host.getManifest(slug)?.scheduledJobs)) return json({ error: 'invalid-app' }, 400);
    if (req.method === 'GET' && parts.length === 2) {
      const jobs = source.scheduledJobs.list(slug);
      return jobs ? json({ jobs }, 200) : json({ error: 'no-such-app' }, 404);
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'run') {
      let jobId: string;
      try { jobId = decodeURIComponent(parts[2] ?? ''); } catch { return json({ error: 'invalid-job' }, 400); }
      const outcome = await source.scheduledJobs.runOnce(slug, jobId);
      if (!outcome.ok) {
        return json({ error: outcome.reason }, outcome.reason === 'already-running' ? 409 : 404);
      }
      return json({ run: outcome.run, jobs: source.scheduledJobs.list(slug) ?? [] }, 200);
    }
    return json({ error: 'not-found' }, 404);
  }
  if (req.method === 'GET' && parts.length === 2 && parts[0] && parts[1] === 'build-history') {
    if (!source || !source.lifecycleStore) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('hosted:')) return json({ error: 'no-such-app' }, 404);
    const slug = id.slice(7);
    try {
      if (!listAppCards(source, new URL(req.url).origin).some(card => card.id === id)) return json({ error: 'no-such-app' }, 404);
      const store = source.lifecycleStore();
      try {
        const { appBuildHistory } = await import('./build-history.js');
        return json({ builds: appBuildHistory(source.root, slug, store) }, 200);
      } finally { store.close(); }
    } catch { return json({ error: 'build-history-unavailable' }, 503); }
  }
  if (req.method === 'GET' && parts.length === 2 && parts[0] && parts[1] === 'versions') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]!); } catch { return json({ error: 'invalid-app' }, 400); }
    const slug = id.startsWith('hosted:') ? id.slice(7) : id.startsWith('page:') ? id.slice(5) : id;
    try {
      const store = source.versions();
      try {
        const hostedVersions = store.list(slug);
        if (hostedVersions.length > 0 || id.startsWith('hosted:')) return json({ versions: hostedVersions }, 200);
      } finally {
        store.close();
      }
      // the name is asked before it becomes a part of a file's path
      if (!isInstantSlug(slug)) return json({ error: 'invalid-app' }, 400);
      const pages = createInstantAppStore(join(source.root, 'instant-apps'), instantAppsPolicy());
      const pageApp = pages.read(slug);
      const commitBuilds = readAppCommitBuilds(source.root, slug);
      if (!pageApp && commitBuilds.length === 0) return json({ error: 'no-such-app' }, 404);
      const pageVersions = (pageApp?.versions ?? []).map(version => {
        const build = commitBuilds.find(b => b.versionId === String(version.n));
        return {
          appId: slug,
          versionId: String(version.n),
          occurredAt: version.at,
          stage: 'one-page',
          stageLabel: 'one-page stage',
          ...(build ? { status: build.status, branch: build.branch, commitSha: build.commitSha, previewAddress: build.previewAddress, buildLogRunId: build.buildLogRunId } : {}),
        };
      });
      const seen = new Set(pageVersions.map(v => v.versionId));
      const extraBuilds = commitBuilds
        .filter(b => !seen.has(b.versionId))
        .map(b => ({
          appId: slug,
          versionId: b.versionId,
          occurredAt: b.finishedAt,
          status: b.status,
          branch: b.branch,
          commitSha: b.commitSha,
          previewAddress: b.previewAddress,
          buildLogRunId: b.buildLogRunId,
        }));
      return json({
        versions: [...pageVersions, ...extraBuilds].reverse(),
      }, 200);
    } catch {
      return json({ error: 'app-stores-unavailable' }, 503);
    }
  }
  if (req.method === 'GET' && parts.length === 2 && parts[0] && parts[1] === 'build-log') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]!); } catch { return json({ error: 'invalid-app' }, 400); }
    const slug = id.startsWith('hosted:') ? id.slice(7) : id.startsWith('page:') ? id.slice(5) : id;
    if (!isInstantSlug(slug)) return json({ error: 'invalid-app' }, 400);
    const builds = readAppCommitBuilds(source.root, slug);
    if (builds.length === 0) return json({ error: 'no-build-log' }, 404);
    const requestedVersion = new URL(req.url).searchParams.get('version');
    if (requestedVersion) {
      const build = builds.find(item => item.versionId === requestedVersion);
      return build ? json({ build }, 200) : json({ error: 'no-such-version' }, 404);
    }
    return json({ latest: builds.at(-1), builds }, 200);
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] && parts[1] === 'commit') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]!); } catch { return json({ error: 'invalid-app' }, 400); }
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (!isRecord(body) || typeof body.branch !== 'string' || !body.branch.trim()
      || typeof body.commitSha !== 'string' || !body.commitSha.trim()) {
      return json({ error: 'branch-and-commit-required' }, 400);
    }
    const slug = id.startsWith('hosted:') ? id.slice(7) : id.startsWith('page:') ? id.slice(5) : id;
    if (!isInstantSlug(slug)) return json({ error: 'invalid-app' }, 400);
    // The folder is always the app's own; the request names neither a folder nor a time limit.
    const repoDir = join(source.appsDir ?? join(source.root, 'apps'), slug);
    // Who may say «a commit was made»: the owner's own key, or the hook of this very folder with the
    // key Elanous put into its `.git`. A page that merely comes from this origin (a made app's page
    // in the same browser) has neither.
    if (!ownerKeyAuth(req) && !commitKeyMatches(repoDir, req.headers.get(COMMIT_KEY_HEADER))) return json({ error: 'unauthorized' }, 401);
    try {
      const result = await onAppCommit({
        appId: id,
        repoDir,
        branch: body.branch,
        commitSha: body.commitSha,
        ...(typeof body.mainBranch === 'string' && body.mainBranch.trim() ? { mainBranch: body.mainBranch } : {}),
        origin: new URL(req.url).origin,
      }, source);
      return json({ result }, 201);
    } catch {
      return json({ error: 'app-commit-build-unavailable' }, 503);
    }
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] && parts[1] === 'rollback') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('page:')) return json({ ok: false, reason: 'not-yet' }, 501);
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (!isRecord(body) || Object.keys(body).some(key => key !== 'finger')) return json({ error: 'invalid-input' }, 400);
    try {
      const slug = id.slice(5);
      if (source.host.slugs.includes(slug) || source.lifecycles().some(item => item.appId === slug)) return json({ ok: false, reason: 'not-yet' }, 501);
      const store = createInstantAppStore(join(source.root, 'instant-apps'), instantAppsPolicy());
      const app = store.read(slug);
      if (!app || app.previous === undefined) return json({ error: 'rollback-unavailable' }, 409);
      const proof = fingerGap(req, body, {
        kind: 'workflow', id: `app-rollback:${id}`, answer: 'rollback',
        text: `Roll back ${id} from version ${app.current} to version ${app.previous}.`,
      });
      if (proof.gap) return gapAnswer(req, proof.gap);
      if (!proof.signed) return json({ error: 'phone-proof-required' }, 403);
      const restored = pagePlace(source, slug).rollback(app.current, app.previous);
      return restored ? json({ ok: true, version: restored.current }, 200) : json({ error: 'rollback-changed-or-invalid' }, 409);
    } catch { return json({ error: 'app-rollback-unavailable' }, 503); }
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] && parts[1] === 'publish') {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    let id: string;
    try { id = decodeURIComponent(parts[0]); } catch { return json({ error: 'invalid-app' }, 400); }
    if (!id.startsWith('page:')) return json({ ok: false, reason: 'not-yet' }, 501);
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (!isRecord(body) || Object.keys(body).some(key => !['version', 'base', 'sha', 'finger'].includes(key))
      || !Number.isSafeInteger(body.version) || !Number.isSafeInteger(body.base)
      || (body.version as number) < 1 || (body.base as number) < 1 || typeof body.sha !== 'string') {
      return json({ error: 'invalid-input' }, 400);
    }
    const proof = fingerGap(req, body, {
      kind: 'workflow', id: `app-publish:${id}`, answer: 'publish',
      text: `Publish ${id}, version ${body.version}, based on version ${body.base}, content ${body.sha}.`,
    });
    if (proof.gap) return gapAnswer(req, proof.gap);
    if (!proof.signed) return json({ error: 'phone-proof-required' }, 403);
    try {
      const slug = id.slice(5);
      // A hosted app with the same slug takes precedence in the card projection.
      if (source.host.slugs.includes(slug) || source.lifecycles().some(item => item.appId === slug)) return json({ ok: false, reason: 'not-yet' }, 501);
      const app = pagePlace(source, slug).publish(body.version as number, body.base as number, body.sha);
      return app ? json({ ok: true }, 200) : json({ error: 'preview-changed-or-invalid' }, 409);
    } catch { return json({ error: 'app-publish-unavailable' }, 503); }
  }
  if (req.method === 'POST' && parts.length === 2 && parts[0] && APP_ACTIONS.some(action => action === parts[1])) {
    if (source && (parts[1] === 'stop' || parts[1] === 'start' || parts[1] === 'logs' || parts[1] === 'values' || parts[1] === 'numbers')) {
      try {
        const id = decodeURIComponent(parts[0]);
        if (id.startsWith('page:')) {
          const capability = pagePlace(source, id.slice(5)).check('page', parts[1]);
          if (!capability.ok) return json({ ok: false, reason: 'not-yet', message: capability.reason }, 501);
        }
      } catch { return json({ ok: false, reason: 'not-yet' }, 501); }
    }
    return json({ ok: false, reason: 'not-yet' }, 501);
  }
  if (req.method === 'GET' && parts.length === 3 && parts[0] && parts[1] === 'build-log' && parts[2] && source) {
    const appId = parts[0].replace(/^hosted:/u, '');
    const result = handleBuildLogRead({ root: source.root, appId, versionId: decodeURIComponent(parts[2]) });
    return json(result.body, result.status);
  }
  if (req.method === 'GET' && (parts.length === 0 || (parts.length === 1 && !!parts[0]))) {
    if (!source) return json({ error: 'app-stores-unavailable' }, 503);
    try {
      const apps = listAppCards(source, new URL(req.url).origin);
      if (!parts.length) return json({ apps }, 200);
      const requestedId = decodeURIComponent(parts[0]!);
      const app = apps.find(card => card.id === requestedId)
        ?? (requestedId.startsWith('page:') ? apps.find(card => card.id === `hosted:${requestedId.slice(5)}`) : undefined);
      return app ? json({ app }, 200) : json({ error: 'no-such-app' }, 404);
    } catch {
      return json({ error: 'app-stores-unavailable' }, 503);
    }
  }
  return json({ error: 'not-found' }, 404);
}
