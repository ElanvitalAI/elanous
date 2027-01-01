// The instant apps of this computer, with its own AI and voice behind them.
import { join } from 'node:path';
import type { LLMMessage } from '../llm.js';
import type { LLMProviderName } from '../user-config/types.js';
import { ttsThatWorks } from '../voice/voice-that-works.js';
import { instantAppsPolicy, type AbilityDeps } from './abilities.js';
import { createHearings, type Hearings } from './hearing.js';
import { handleInstantApps, type AppLinks } from './routes.js';
import { appLinkGrade, endDesignLink, listDesignLinks, makeDesignLink } from '../nexus/api/design-link.js';
import { APP_LINK_PATH } from '../nexus/api/app-link.js';
import { createInstantAppStore } from './store.js';

let voice: ReturnType<typeof ttsThatWorks> | undefined;

let hearings: Hearings | undefined;

function liveAbilities(): AbilityDeps {
  return {
    policy: instantAppsPolicy(),
    async answer(messages, { provider, timeoutMs }) {
      const { streamLLM } = await import('../llm.js');
      const { lookupLlmTierSpec } = await import('../model-tier/llm-tier-map.js');
      const small = provider ? { model: lookupLlmTierSpec(provider as LLMProviderName, 'budget').model } : {};
      return streamLLM(messages as LLMMessage[], () => {}, { ...small, maxTokens: 1500, signal: AbortSignal.timeout(timeoutMs) }); // not-policy: a spoken sentence and its translation
    },
    async speak(text, language) {
      voice ??= ttsThatWorks(async () => (await import('../voice/voice-tts-singleton.js')).initDaemonTtsProvider());
      const sound = await voice(text, language);
      return sound && { pcm: sound.pcm, sampleRate: sound.format.sampleRate, channels: sound.format.channels };
    },
  };
}

const links: AppLinks = {
  list: () => listDesignLinks().flatMap((one) => (one.app ? [{ id: one.id, app: one.app, expiresAt: one.expiresAt }] : [])),
  end: (id) => endDesignLink(id),
  async make(app, req) {
    if (appLinkGrade(app) !== 'link') return null;
    const host = new URL(req.url).hostname;
    const base = host.endsWith('.ts.net') ? `https://${new URL(req.url).host}` : await (await import('../cli/design-cli.js')).tailnetBase();
    if (!base) return null;
    const { qrPng } = await import('../kit/compute-grant/qr.js');
    const made = makeDesignLink({ folder: '', app });
    const url = `${base}${APP_LINK_PATH}${made.key}`;
    return { id: made.id, url, qr: `data:image/png;base64,${Buffer.from(qrPng(url)).toString('base64')}`, expiresAt: made.expiresAt };
  },
};

export async function liveInstantApps(req: Request, instanceRoot: string): Promise<Response> {
  const deps = liveAbilities();
  hearings ??= createHearings(async (opts) => {
    if (!process.env.ELEVENLABS_API_KEY?.trim()) return null;
    const { ElevenLabsScribeRealtimeProvider } = await import('../voice/streaming-stt/streaming-stt-providers/elevenlabs-scribe-realtime.js');
    return new ElevenLabsScribeRealtimeProvider({ id: 'elevenlabs-scribe-realtime' }).openSession(opts);
  }, deps.policy.hearing);
  const store = createInstantAppStore(join(instanceRoot, 'instant-apps'), deps.policy);
  const response = await handleInstantApps(req, store, deps, hearings, links);
  const url = new URL(req.url);
  const match = /^\/v1\/instant-apps\/([a-zA-Z0-9_-]+)$/.exec(url.pathname);
  if (req.method === 'GET' && response.ok && match) {
    const version = url.searchParams.get('v');
    const app = store.read(match[1]!);
    const number = version === null ? app?.current : Number(version);
    const page = number === undefined ? null : store.page(match[1]!, number);
    if (page && number !== undefined) {
      const { capturePagePictures } = await import('../app-card/page-picture.js');
      await capturePagePictures(instanceRoot, match[1]!, number, page).catch(() => {});
    }
  }
  return response;
}
