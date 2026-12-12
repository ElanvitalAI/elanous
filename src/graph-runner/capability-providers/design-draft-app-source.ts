// DESIGN-DRAFT-TO-APP-SOURCE-BUILD — the build supplier of the app-publish-preview preset (plugins/app-publish-preview).
//
// S: the preset's build node hands `{ appSlug, draft, memberId }`; the generated-app source writer (absorb-app-source)
//    takes `{ appId, suggestion, draft: { manifestYaml, html }, memberId }`.
// C: only test/scene adapters bridged the two, so on a real run the picked design draft never became an app source.
// Q: how does a picked design draft (the elanous-design organ's pick ⊕ the applyToCode receipt ⊕ the applied CSS) become a
//    static one-page app the real writer accepts — and refuse honestly when it cannot?
// A: one converter (`designDraftToAppSource`) and one provider that runs it, then the real writer. The preset declares
//    this registry in plugin.json `graphProviders` (YAML is the canon · no new node kind · runGraph only).
//
// 세 얼굴: 관측 = the build node outcome/error (graph run ledger) / 판단 근거 = the draft fields and the app manifest
//          validator (slug rules · reserved names) / 수복과 인계 = an empty draft, a missing stylesheet, an applyToCode
//          receipt missing or not applied, unsafe CSS or an unsafe slug → build `failed` (no preview, no link, nobody asked).
import { stringify } from 'yaml';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
} from '../capabilities.js';
import { createAbsorbAppSourceInvoke } from './absorb-app-source.js';
import { createAppPublishTransport, registerAppPublishProvider, type AppPublishTransport } from './app-publish.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT, type NotifyCapabilitySend } from './notify.js';
import { nexusRootDir } from '../../nexus/paths.js';
import { readTuiMemberSession } from '../../tui/member-session-contract.js';
import { join, resolve } from 'node:path';

const CONTRACT = 'app-publish.source@1';
/** The writer's slug rule (absorb-app-source) — the converter never renames: preview/promote read the same `$input.appSlug`. */
const SAFE_SLUG = /^[a-z][a-z0-9-]{0,62}$/;

type Row = Record<string, unknown>;
const record = (value: unknown): Row | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;

/** The picked design draft the preset builds from. */
export interface DesignDraft {
  /** The project stylesheet after applyToCode wrote the picked tokens (the page's only style). */
  readonly css: string;
  /** The picked alternative's label (A/B …) — shown on the page, carried as provenance. */
  readonly label?: string;
  /** Page title; defaults to a neutral one. */
  readonly title?: string;
  /** The applyToCode receipt (required): it must say `applied`. */
  readonly applied: { readonly status: string; readonly id?: string; readonly changedLines?: readonly number[] };
}

export type DesignDraftConversion =
  | { ok: true; appId: string; suggestion: { owner: string; appId: string }; draft: { manifestYaml: string; html: string } }
  | { ok: false; error: string };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

/** Picked design draft → the generated-app source writer's input. Pure: no file, no network. */
export function designDraftToAppSource(input: { appSlug: unknown; draft: unknown; memberId: unknown }): DesignDraftConversion {
  const { appSlug, memberId } = input;
  const draft = record(input.draft);
  if (typeof memberId !== 'string' || !memberId) return { ok: false, error: 'design draft: member required' };
  if (typeof appSlug !== 'string' || !SAFE_SLUG.test(appSlug) || appSlug.includes('--') || appSlug.endsWith('-'))
    return { ok: false, error: 'design draft: unsafe app slug' };
  if (!draft || Object.keys(draft).length === 0) return { ok: false, error: 'design draft: empty draft' };
  const { css, label, title, applied } = draft;
  if (typeof css !== 'string' || !css.trim()) return { ok: false, error: 'design draft: stylesheet missing' };
  // Size is the writer's cap (absorb-app-source · the whole page). The stylesheet lands inside <style>: anything that could close it or open markup is refused, not rewritten.
  if (/[<>]|@import|expression\s*\(|javascript:/i.test(css)) return { ok: false, error: 'design draft: unsafe stylesheet' };
  // The pick must have reached the code: no applyToCode receipt, or one that did not apply, builds nothing.
  if (record(applied)?.status !== 'applied')
    return { ok: false, error: 'design draft: the picked draft was not applied to code' };
  if (label !== undefined && (typeof label !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(label)))
    return { ok: false, error: 'design draft: invalid label' };
  if (title !== undefined && (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title)))
    return { ok: false, error: 'design draft: invalid title' };
  const pageTitle = typeof title === 'string' ? title.trim() : 'Design draft';
  const manifest = { apiVersion: 'elanous.app/v0', slug: appSlug, title: pageTitle,
    frontend: { kind: 'static-export', out: 'out' },
    roles: { public: { via: 'public-read' }, owner: { via: 'nexus-session' } } };
  const labelAttr = typeof label === 'string' ? ` data-draft="${escapeHtml(label)}"` : '';
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escapeHtml(pageTitle)}</title>`
    + `<style>${css}</style></head><body${labelAttr}><h1 class="event-title">${escapeHtml(pageTitle)}</h1></body></html>`;
  return { ok: true, appId: appSlug, suggestion: { owner: memberId, appId: appSlug }, draft: { manifestYaml: stringify(manifest), html } };
}

/** `app-publish.source@1` for the preset: convert the picked draft, then the real generated-app writer materialises it. */
export function registerDesignDraftAppSourceProvider(registry: GraphCapabilityRegistry,
  artifactRoot = nexusRootDir()): GraphCapabilityRegistry {
  const write = createAbsorbAppSourceInvoke(artifactRoot);
  const withContract = registerGraphCapabilityContract(registry, {
    id: CONTRACT,
    input: { type: 'object', required: ['appSlug', 'draft', 'memberId'], properties: {
      appSlug: { type: 'string' }, draft: { type: 'object' }, memberId: { type: 'string' } } },
    output: { type: 'object', required: ['artifact'], properties: { artifact: { type: 'object' } } },
  });
  return registerGraphCapabilityProviderDeclaration(withContract, {
    id: 'design-draft-app-source', provides: [CONTRACT], tier: 'free',
    invoke: context => {
      const request = record(context.nodeInput ?? context.input) ?? {};
      const source = designDraftToAppSource({ appSlug: request.appSlug, draft: request.draft, memberId: request.memberId });
      if (!source.ok) return { ok: false, outcome: 'failed', error: source.error };
      return write({ ...context, nodeInput: { memberId: request.memberId, appId: source.appId,
        suggestion: source.suggestion, draft: source.draft } });
    },
  });
}

/** The preset's registry: build (this converter + the real writer) · app-publish (Nexus member transport) · notify. */
export function createAppPublishPreviewRegistry(options: { artifactRoot?: string; transport?: AppPublishTransport;
  send?: NotifyCapabilitySend; now?: () => number } = {}): GraphCapabilityRegistry {
  let registry = registerDesignDraftAppSourceProvider(emptyGraphCapabilityRegistry(), options.artifactRoot ?? nexusRootDir());
  registry = registerGraphCapabilityContract(registry, NOTIFY_CHANNEL_CONTRACT);
  registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'notify-channel', provides: [NOTIFY_CHANNEL_CONTRACT.id],
    tier: 'byok', invoke: createNotifyCapabilityProvider(options.send) });
  return registerAppPublishProvider(registry, options.transport ?? createAppPublishTransport(),
    options.now ? { now: options.now } : {});
}

/** plugin.json `graphProviders` factory (withGraphRoot): a graph test root owns its Nexus artifacts and member session. */
export function createAppPublishPreviewGraphRootRegistry(graphRoot?: string): GraphCapabilityRegistry {
  if (!graphRoot) return createAppPublishPreviewRegistry();
  return createAppPublishPreviewRegistry({ artifactRoot: resolve(graphRoot, 'nexus'),
    transport: createAppPublishTransport(() => readTuiMemberSession(join(resolve(graphRoot), 'member-session.json'))) });
}
