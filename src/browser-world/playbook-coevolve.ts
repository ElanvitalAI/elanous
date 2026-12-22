import { readRecipe } from '../browser-shared/recipe.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { acquireLockSync } from '../storage/file-lock.js';
import { runPlaybookGraph } from './playbook-graph.js';
import { BROWSER_RUN_COMPLETE, StepLedger } from './receipts.js';
import type { WorldPolicy } from './policy.js';

export interface PlaybookStep {
  action: 'click' | 'type' | 'wait';
  selector: string;
  precondition?: string;
  /** A binding name resolved inside the browser actor. */
  input?: string;
}
export interface SitePlaybook { site: string; steps: PlaybookStep[] }
export interface PlaybookStepResult { ok: boolean; reason?: string }
export interface PlaybookFact {
  playbook: SitePlaybook;
  revision: number;
  runId: string;
  actorId: string;
  source: 'distilled' | 'person';
}
export interface PlaybookEvent {
  type: 'browser.playbook.learn' | 'browser.playbook.use' | 'browser.playbook.promoted' | 'browser.playbook.autopsy';
  actorId: string;
  site: string;
  runId?: string;
  revision?: number;
  stage?: string;
  reason?: string;
}
type Publish = (event: PlaybookEvent) => void;
interface PlaybookEffects {
  distill(prompt: string, trajectory: unknown): Promise<string>;
  replay(actorId: string, playbook: SitePlaybook): Promise<PlaybookStepResult[]>;
  review(actorId: string, playbook: SitePlaybook): Promise<SitePlaybook | null>;
  publish: Publish;
}

function siteKey(site: string): string {
  for (const scheme of ['https:', 'http:']) {
    const origin = scheme + '//' + site;
    if (URL.canParse(origin) && new URL(origin).origin === origin) return site;
  }
  throw new Error('Use the canonical site host from the browser URL.');
}

function validatePlaybook(raw: unknown, site: string): SitePlaybook {
  const book = raw as SitePlaybook | null;
  if (book?.site !== site || !Array.isArray(book.steps) || !book.steps.length) {
    throw new Error('The playbook must name the requested site and contain steps.');
  }
  const steps = book.steps.map(step => {
    if (!step || !['click', 'type', 'wait'].includes(step.action)
      || typeof step.selector !== 'string' || !step.selector.trim()
      || (step.precondition !== undefined && (typeof step.precondition !== 'string' || !step.precondition.trim()))
      || (step.action === 'type' ? typeof step.input !== 'string' || !/^[a-zA-Z][\w-]*$/.test(step.input) : step.input !== undefined)) {
      throw new Error('Each step needs a supported action, selector, and a named binding for type actions.');
    }
    const { action, selector, input, precondition } = step;
    return { action, selector, ...(input && { input }), ...(precondition && { precondition }) };
  });
  return { site, steps };
}

function parseCandidate(raw: string, site: string): SitePlaybook {
  let candidate: unknown;
  try { candidate = parse(raw, { maxAliasCount: 0 }); }
  catch { throw new Error('The distiller returned invalid playbook YAML.'); }
  return validatePlaybook(candidate, site);
}

/** Published actor events carry the run, promotion or failure. The site fact stores only replay-verified revisions. */
export class BrowserPlaybooks {
  private readonly ledger: StepLedger;
  constructor(private readonly configDir: string, private readonly policy: WorldPolicy) {
    this.ledger = new StepLedger(configDir, policy);
  }

  private path(site: string): string {
    if (!this.policy.playbooks) throw new Error('Browser playbook policy is unavailable.');
    const key = createHash('sha256').update(site).digest('hex');
    return join(this.configDir, this.policy.playbooks.dir, key + '.yaml');
  }

  private history(site: string): PlaybookFact[] {
    let yaml: string;
    try { yaml = readFileSync(this.path(site), 'utf8'); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const entry = parse(yaml, { maxAliasCount: 0 });
    if (entry?.site !== site || !Array.isArray(entry.revisions) || !entry.revisions.length) {
      throw new Error('Invalid browser playbook ledger entry.');
    }
    return entry.revisions.map((fact: PlaybookFact, index: number) => {
      if (fact?.revision !== index + 1 || typeof fact.runId !== 'string' || typeof fact.actorId !== 'string'
        || (fact.source !== 'distilled' && fact.source !== 'person')) {
        throw new Error('Invalid browser playbook revision.');
      }
      const recipe = readRecipe(fact.playbook, 'web');
      return { ...fact, playbook: { schema: recipe.schema, kind: recipe.kind, ...validatePlaybook(recipe, site) } };
    });
  }

  read(request: { actorId: string; site: string }, publish: Publish): PlaybookFact | null {
    const site = siteKey(request.site);
    const fact = this.history(site).at(-1) ?? null;
    if (fact) publish({ type: 'browser.playbook.use', actorId: request.actorId, site, revision: fact.revision });
    return fact;
  }

  async learn(request: { actorId: string; runId: string; site: string }, effects: PlaybookEffects) {
    const policy = this.policy.playbooks;
    if (!policy) throw new Error('Browser playbook policy is unavailable.');
    const { actorId, runId } = request;
    if (!actorId.trim() || !runId.trim()) throw new Error('Learning requires a completed actor run id.');
    const site = siteKey(request.site);
    const eventContext = { actorId, site, runId };
    const previous = this.history(site);
    effects.publish({ type: 'browser.playbook.learn', ...eventContext });
    return runPlaybookGraph(this.configDir, policy, {
      read: () => {
        if (previous.some(fact => fact.actorId === actorId && fact.runId === runId)) {
          throw new Error('This actor run already produced a revision.');
        }
        const receipts = this.ledger.list({ run: runId }).filter(step => step.actorId === actorId);
        const [marker] = receipts;
        if (marker?.action !== BROWSER_RUN_COMPLETE || marker.status !== 'ok' || marker.tool || marker.card
          || !URL.canParse(marker.url) || new URL(marker.url).host !== site) {
          throw new Error('The actor run has no completion marker for this site after its final step.');
        }
        if (receipts.some(step => step.status !== 'ok')) {
          throw new Error('The actor run contains an unsuccessful step.');
        }
        const steps = receipts.reverse().flatMap(step => {
          if (step.tool || step.card) return [];
          try {
            const url = new URL(step.url);
            if (!['https:', 'http:'].includes(url.protocol) || url.host !== site) return [];
          } catch { return []; }
          if (step.kind === 'act' && ['click', 'type', 'wait'].includes(step.action)) {
            return step.input ? [{ action: step.action, selector: step.input }] : [];
          }
          return ['snapshot', 'scroll'].includes(step.action) ? [{ action: step.action }] : [];
        });
        if (!steps.some(step => 'selector' in step)) throw new Error('The run has no successful browser steps for this site.');
        return { site, steps };
      },
      distill: effects.distill,
      candidate: yaml => parseCandidate(yaml, site),
      verify: book => effects.replay(actorId, validatePlaybook(book, site)),
      review: async book => {
        const reviewed = await effects.review(actorId, validatePlaybook(book, site));
        return reviewed === null ? null : validatePlaybook(reviewed, site);
      },
      promote: (playbook, correction) => {
        const path = this.path(site);
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const release = acquireLockSync(path + '.lock', { breakDeadHolder: true });
        const temporary = path + '.' + randomUUID() + '.tmp';
        const revision = previous.length + 1;
        try {
          if (this.history(site).length !== previous.length) {
            throw new Error('A newer revision has been promoted. Review the run against the new revision.');
          }
          const persisted = { ...playbook, schema: 'recipe@1', kind: 'web' };
          const fact: PlaybookFact = { playbook: persisted, revision, runId, actorId, source: correction ? 'person' : 'distilled' };
          const yaml = stringify({ site, revisions: [...previous, fact] }, { aliasDuplicateObjects: false });
          writeFileSync(temporary, yaml, { mode: 0o600, flag: 'wx' });
          renameSync(temporary, path);
        } finally {
          release();
          rmSync(temporary, { force: true });
        }
        effects.publish({ type: 'browser.playbook.promoted', ...eventContext, revision });
      },
      autopsy: (stage, reason) => effects.publish({ type: 'browser.playbook.autopsy', ...eventContext, stage, reason }),
    });
  }
}
