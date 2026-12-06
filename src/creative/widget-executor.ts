import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { saveRemoteMedia, resolveMediaPath } from '../nexus/api/media-store.js';
import { getProject } from '../project/project-store.js';
import { getProjectKnowledge } from '../project/project-knowledge.js';
import { loadSession } from '../session/index.js';
import { dispatchToolByName } from '../tool-runtime/registry.js';
import { creativeActions, type CreativeAction, type CreativeAsset, type CreativeWidget } from './widget-contract.js';
import { creativeArguments, creativeField, loadCreativePolicy, type CreativeCall, type CreativePolicy, type CreativeProvider } from './widget-policy.js';
import { callCreativePreview } from './preview-source.js';

interface CreativeJob {
  widget: CreativeWidget;
  provider: string;
  input: Record<string, unknown>;
  projectId?: string;
  jobId?: string;
  started?: number;
  request: CreativeAction | 'start';
  assetId?: string;
  parentId?: string;
  reason?: string;
  /** When a result file first failed to be kept; retries run for timeoutMs from here, not from the job start. */
  archiveSince?: number;
}

const active = (job: CreativeJob) => job.widget.status === 'queued' || job.widget.status === 'running';
const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function unwrap(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  if ('isError' in result && result.isError === true) throw new Error('Creative tool unavailable');
  if ('structuredContent' in result) return result.structuredContent;
  const text = 'output' in result ? result.output
    : 'content' in result && Array.isArray(result.content) ? result.content.find((entry) => entry?.type === 'text')?.text
    : undefined;
  if (typeof text === 'string') {
    try { return JSON.parse(text); } catch { /* result may carry fields beside its summary */ }
  }
  return result;
}

function httpsUrl(value: unknown, hosts?: string[]): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password
      && (!hosts || hosts.includes(url.host))) return url.href;
  } catch { /* malformed URL */ }
  return undefined;
}

export class CreativeWidgetExecutor {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly policy: CreativePolicy,
    private readonly root: string,
    private readonly now: () => number = Date.now,
    private readonly dispatch: typeof dispatchToolByName = dispatchToolByName,
    private readonly saveMedia: typeof saveRemoteMedia = saveRemoteMedia,
  ) {}

  private read(id: string): CreativeJob | undefined {
    if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
    try { return JSON.parse(readFileSync(join(this.root, id), 'utf8')) as CreativeJob; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return undefined;
    }
  }

  private write(job: CreativeJob): CreativeWidget {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const path = join(this.root, job.widget.id);
    const temporary = path + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(job), { mode: 0o600 });
    renameSync(temporary, path);
    return job.widget;
  }

  private provider(name: string): CreativeProvider {
    if (!Object.hasOwn(this.policy.providers, name)) throw new Error('Creative provider unavailable');
    return this.policy.providers[name]!;
  }

  private async call(job: CreativeJob, template: CreativeCall, provider: CreativeProvider): Promise<unknown> {
    const args = creativeArguments(template.args, job as unknown as Record<string, unknown>) as Record<string, unknown>;
    if (provider.preview) return callCreativePreview(provider.preview, template.tool, args, this.now());
    const signal = AbortSignal.timeout(this.policy.requestTimeoutMs);
    let onAbort: () => void = () => {};
    const deadline = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return unwrap(await Promise.race([deadline, this.dispatch(template.tool, args, { surface: 'chat', signal })]));
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async begin(providerName: string, input: Record<string, unknown>, projectId?: string, parent?: CreativeJob,
    action: CreativeJob['request'] = 'start', assetId?: string): Promise<CreativeWidget> {
    const provider = this.provider(providerName);
    const widget: CreativeWidget = {
      id: randomUUID(), status: 'failed', pollMs: this.policy.pollMs,
      assets: [], actions: creativeActions.filter((name) => provider.actions?.[name]),
      thumbnail: provider.mode === 'thumbnail', canCancel: !!provider.cancel,
      saved: false, project: !!projectId,
    };
    const job: CreativeJob = {
      provider: providerName, input, widget, request: action,
      ...(projectId ? { projectId } : {}),
      ...(parent?.jobId ? { parentId: parent.jobId } : {}),
      ...(assetId ? { assetId } : {}),
    };
    try {
      const { estimated, balance } = await this.quote(job, provider);
      widget.estimated = estimated;
      if (estimated > balance) {
        this.insufficient(widget, provider);
      } else if (estimated >= this.policy.approvalCredits) {
        widget.status = 'approval';
      } else {
        await this.start(job, provider);
      }
    } catch {
      debug.log('creative.widgets', 'start-failed', { provider: providerName, id: widget.id });
    }
    this.schedule(job);
    return this.write(job);
  }

  private async quote(job: CreativeJob, provider: CreativeProvider) {
    const result = await this.call(job, provider.quote, provider);
    const estimated = number(creativeField(result, provider.quote.estimate));
    const balance = number(creativeField(result, provider.quote.balance));
    if (estimated === undefined || balance === undefined) throw new Error('Creative quote unavailable');
    return { estimated, balance };
  }

  private insufficient(widget: CreativeWidget, provider: CreativeProvider): void {
    widget.status = 'insufficient';
    const topUpUrl = httpsUrl(provider.topUpUrl);
    if (topUpUrl) widget.topUpUrl = topUpUrl;
  }

  private async start(job: CreativeJob, provider: CreativeProvider): Promise<void> {
    const template = job.request === 'start' ? provider.start : provider.actions?.[job.request];
    if (!template) throw new Error('Creative action unavailable');
    // A follow-up action can target its parent's job, while subsequent polls target the new one.
    const result = await this.call({ ...job, jobId: job.parentId }, template, provider);
    const id = creativeField(result, provider.job.id);
    if (typeof id !== 'string' || !id) throw new Error('Creative job ID unavailable');
    job.jobId = id;
    job.started = this.now();
    await this.apply(job, provider, result);
  }

  private async apply(job: CreativeJob, provider: CreativeProvider, result: unknown): Promise<void> {
    const widget = job.widget;
    const status = creativeField(result, provider.job.status);
    const mappedStatus = typeof status === 'string' && provider.statuses && Object.hasOwn(provider.statuses, status)
      ? provider.statuses[status] : status;
    const previous = widget.status;
    switch (mappedStatus) {
      case 'queued': case 'running': case 'done': case 'failed': case 'cancelled':
        widget.status = mappedStatus;
        break;
      case 'insufficient':
        this.insufficient(widget, provider);
        break;
      default:
        throw new Error('Unknown creative job status');
    }
    if (widget.status !== previous) debug.log('creative.widgets', 'status', { id: widget.id, status: widget.status });
    const queue = number(creativeField(result, provider.job.queue));
    if (queue === undefined) delete widget.queue;
    else widget.queue = queue;
    const progress = number(creativeField(result, provider.job.progress));
    // A provider may report a lower value on a later poll (a retried step); the shown progress never moves back.
    if (progress !== undefined && progress <= 1) widget.progress = Math.max(widget.progress ?? 0, progress);
    const actual = number(creativeField(result, provider.job.credits));
    if (actual !== undefined) widget.actual = actual;
    if (widget.status !== 'done') return;
    const items = creativeField(result, provider.media.items);
    if (Array.isArray(items)) {
      const assets = new Map<string, CreativeAsset>();
      for (const item of items) {
        const id = creativeField(item, provider.media.id);
        const type = creativeField(item, provider.media.type);
        const raw = creativeField(item, provider.media.url);
        if (typeof id !== 'string' || typeof type !== 'string' || !/^(image|video)\/[\w.+-]+$/.test(type)) continue;
        const url = provider.preview && raw === provider.preview.imageUrl ? provider.preview.imageUrl : httpsUrl(raw, provider.mediaHosts ?? []);
        if (!url || assets.has(id)) continue;
        assets.set(id, { id, type, url });
      }
      widget.assets = [...assets.values()];
    }
    if (!widget.assets.length) widget.status = 'failed';
    this.write(job);
    await this.archive(job);
  }

  private async archive(job: CreativeJob): Promise<void> {
    const provider = this.provider(job.provider);
    let unavailable = false;
    for (const asset of job.widget.assets) {
      if (asset.localUrl || provider.preview) continue;
      try {
        const stored = await this.saveMedia(asset.url, asset.type.startsWith('image/') ? 'image' : 'video', {
          fetchImpl: (url) => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(this.policy.requestTimeoutMs) }),
        });
        if (stored) asset.localUrl = '/v1/media/' + stored.id;
      } catch {
        // A transient fetch fault: keep the remote URL and retry on the next poll, before the provider URL expires.
        unavailable = true;
        debug.log('creative.widgets', 'archive-retry', { id: job.widget.id, asset: asset.id });
      }
    }
    if (unavailable) {
      job.archiveSince ??= this.now();
      if (this.now() - job.archiveSince < this.policy.timeoutMs) job.widget.archiving = true;
      else delete job.widget.archiving;
    } else {
      delete job.widget.archiving;
      delete job.archiveSince;
    }
    // Persist the files kept so far, so a later failure never loses them.
    this.write(job);
    if (job.projectId && !job.widget.saved) {
      try { await this.harvest(job); }
      catch { debug.log('creative.widgets', 'harvest-unavailable', { id: job.widget.id }); }
    }
  }

  private async harvest(job: CreativeJob): Promise<void> {
    const projectId = job.projectId;
    const folder = projectId ? getProject(projectId)?.primaryFolder : undefined;
    if (!projectId || !folder) throw new Error('Project folder unavailable');
    const project = realpathSync(folder);
    const assetsDir = join(project, this.policy.assetDirectory);
    mkdirSync(assetsDir, { recursive: true });
    if (realpathSync(assetsDir) !== assetsDir) throw new Error('Project assets folder unavailable');
    const files = [];
    for (const asset of job.widget.assets) {
      const preview = this.provider(job.provider).preview;
      const cached = asset.localUrl ? resolveMediaPath(asset.localUrl.split('/').at(-1)!) : undefined;
      const bytes = preview && asset.url === preview.imageUrl
        ? Buffer.from(asset.url.split(',')[1]!, 'base64') : undefined;
      if (!cached && !bytes) throw new Error('Creative file unavailable');
      const digest = createHash('sha256').update(JSON.stringify([job.provider, job.jobId, asset.id])).digest('hex');
      const name = digest + (cached ? extname(cached) : '.png');
      const destination = join(assetsDir, name);
      try {
        if (cached) copyFileSync(cached, destination, constants.COPYFILE_EXCL);
        else writeFileSync(destination, bytes!, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      files.push(name);
    }
    const memoryId = createHash('sha256').update(JSON.stringify([job.provider, job.jobId])).digest('hex');
    const memory = join(assetsDir, memoryId + '.md');
    const summary = JSON.stringify({
      prompt: job.input.prompt, model: job.input.model, credits: job.widget.actual,
      files, selected: job.widget.selected, reason: job.reason,
    });
    const temporary = memory + '.' + randomUUID();
    writeFileSync(temporary, summary + '\n', { flag: 'wx' });
    renameSync(temporary, memory);
    await getProjectKnowledge().addPath(projectId, memory);
    job.widget.saved = true;
  }

  private schedule(job: CreativeJob): void {
    if ((!active(job) && !job.widget.archiving) || this.timers.has(job.widget.id)) return;
    const id = job.widget.id;
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.update(id, 'poll').catch(() => debug.log('creative.widgets', 'poll-failed', { id }));
    }, this.policy.pollMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  async update(id: string, operation: string, assetId?: string, reason?: string, approvedEstimate?: number): Promise<CreativeWidget | undefined> {
    const previous = this.pending.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const job = this.read(id);
      if (!job) return undefined;
      const widget = job.widget;
      const provider = this.provider(job.provider);
      if (operation === 'poll' && active(job)) {
        if (this.now() - (job.started ?? this.now()) >= this.policy.timeoutMs) widget.status = 'timeout';
        else {
          try { await this.apply(job, provider, await this.call(job, provider.poll, provider)); }
          catch {
            // A transient provider fault keeps the job resumable until its deadline.
            debug.log('creative.widgets', 'poll-retry', { id });
          }
        }
      } else if (operation === 'approve' && widget.status === 'approval' && approvedEstimate === widget.estimated) {
        widget.status = 'failed';
        // Persist the decision before making the chargeable call.
        this.write(job);
        try {
          const previousEstimate = widget.estimated;
          const { estimated, balance } = await this.quote(job, provider);
          widget.estimated = estimated;
          if (estimated > balance) this.insufficient(widget, provider);
          else if (previousEstimate !== undefined && estimated > previousEstimate) widget.status = 'approval';
          else await this.start(job, provider);
        } catch { debug.log('creative.widgets', 'approved-start-failed', { id }); }
      } else if (operation === 'cancel' && widget.status === 'approval') {
        widget.status = 'cancelled';
      } else if (operation === 'cancel' && active(job) && provider.cancel) {
        const result = await this.call(job, provider.cancel, provider);
        await this.apply(job, provider, result);
      } else if (widget.status === 'done') {
        const asset = widget.assets.find((entry) => entry.id === assetId);
        if (operation === 'save') await this.archive(job);
        if (operation === 'poll' && (widget.archiving || (job.projectId && !widget.saved))) await this.archive(job);
        if (operation === 'select' && widget.thumbnail && asset) {
          widget.selected = asset.id;
          job.reason = reason?.trim() || 'Selected as thumbnail';
          if (job.projectId) await this.harvest(job);
        }
        const action = creativeActions.find((name) => name === operation);
        if (action && provider.actions?.[action] && (asset || action === 'rerun' || action === 'regenerate')) {
          const child = await this.begin(job.provider, job.input, job.projectId, job, action, asset?.id);
          widget.children = [...(widget.children ?? []), child.id];
        }
      }
      this.schedule(job);
      return this.write(job);
    });
    this.pending.set(id, next);
    try { return await next; }
    finally { if (this.pending.get(id) === next) this.pending.delete(id); }
  }
}

let executor: CreativeWidgetExecutor | undefined;
export function getCreativeWidgetExecutor(): CreativeWidgetExecutor {
  if (!executor) {
    const policy = loadCreativePolicy();
    executor = new CreativeWidgetExecutor(policy, join(elanousStateRoot(), policy.jobDirectory));
  }
  return executor;
}

export function creativeProjectId(sessionId: string | undefined): string | undefined {
  return sessionId ? loadSession(sessionId)?.meta.projectId : undefined;
}
