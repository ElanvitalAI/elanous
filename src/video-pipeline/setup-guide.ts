export const WINDOWS_SETUP_SOURCES = [
  'docs/conductor/WINDOWS-LAB-SETUP-GUIDE.md',
  'scripts/windows-setup.ps1',
] as const;

export interface GuideScript {
  narration: string;
  clipPrompts: readonly string[];
  identityReview: 'original' | 'imitation' | 'uncertain';
}

export interface GuideVideoAdapters {
  script(sources: readonly string[]): Promise<GuideScript>;
  firecrawl(script: GuideScript): Promise<string>;
  recordBrowser(script: GuideScript): Promise<string>;
  recordPty(script: GuideScript): Promise<string>;
  quoteClip(prompt: string): Promise<number>;
  /** The provider adapter must enforce the quoted upper bound and deduplicate by run and clip index. */
  generateClip(prompt: string, maxCredits: number, clipIndex: number): Promise<string>;
  narrate(text: string): Promise<string>;
  assemble(input: { script: GuideScript; footage: readonly string[]; audio: string }): Promise<string>;
  /** Approve the exact rendered artifact only after reviewing it against the identity policy. */
  approve(card: { title: string; video: string; reservedCredits: number; identityPolicy: string }): Promise<'approved' | 'rejected' | 'pending'>;
  publish(input: { video: string; idempotencyKey: string }): Promise<{ publicationId: string }>;
}

export type GuideVideoResult =
  | { status: 'published'; publicationId: string }
  | { status: 'pending' | 'rejected'; video: string }
  | { status: 'blocked'; stage: string; reason: string };

const TITLE = 'Install and use the Windows setup kit';
export const GUIDE_IDENTITY_POLICY = 'Use original visuals and voices. Do not imitate real people or brands.';

export async function produceWindowsSetupGuide(
  adapters: GuideVideoAdapters,
  policy: { maxCredits: number; runId: string },
  observe: (stage: string) => void = () => {},
): Promise<GuideVideoResult> {
  let stage = 'policy';
  const enter = (next: string) => {
    stage = next;
    observe(next);
  };
  const blocked = (reason: string): GuideVideoResult => ({ status: 'blocked', stage, reason });
  const artifact = (value: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('Adapter returned an empty artifact reference.');
    return value;
  };

  try {
    if (!Number.isSafeInteger(policy.maxCredits) || policy.maxCredits < 0 || typeof policy.runId !== 'string' || !policy.runId.trim()) {
      return blocked('A nonnegative credit ceiling and a stable run ID are required.');
    }
    enter('script');
    const script = await adapters.script(WINDOWS_SETUP_SOURCES);
    if (script.identityReview !== 'original') return blocked('Use original visuals and voices before retrying.');
    if (typeof script.narration !== 'string' || !script.narration.trim() ||
        !Array.isArray(script.clipPrompts) || script.clipPrompts.some(p => typeof p !== 'string' || !p.trim())) {
      return blocked('The script must include narration and valid clip prompts.');
    }

    enter('credit-quote');
    const quotes: number[] = [];
    let reservedCredits = 0;
    for (const prompt of script.clipPrompts) {
      const quote = await adapters.quoteClip(prompt);
      if (!Number.isSafeInteger(quote) || quote < 0 || quote > policy.maxCredits - reservedCredits) {
        return blocked('Clip generation exceeds the credit ceiling or has no valid quote.');
      }
      reservedCredits += quote;
      quotes.push(quote);
    }

    enter('firecrawl');
    const source = artifact(await adapters.firecrawl(script));
    enter('browser-recording');
    const browser = artifact(await adapters.recordBrowser(script));
    enter('pty-recording');
    const terminal = artifact(await adapters.recordPty(script));
    const footage = [source, browser, terminal];
    enter('clip-generation');
    for (const [index, prompt] of script.clipPrompts.entries()) {
      footage.push(artifact(await adapters.generateClip(prompt, quotes[index]!, index)));
    }

    enter('tts');
    const audio = artifact(await adapters.narrate(script.narration));
    enter('assembly');
    const video = artifact(await adapters.assemble({ script, footage, audio }));
    enter('approval');
    const decision = await adapters.approve({ title: TITLE, video, reservedCredits, identityPolicy: GUIDE_IDENTITY_POLICY });
    if (decision === 'rejected' || decision === 'pending') return { status: decision, video };
    if (decision !== 'approved') return blocked('The approval card returned an invalid decision.');

    enter('publication');
    const { publicationId } = await adapters.publish({ video, idempotencyKey: policy.runId });
    return { status: 'published', publicationId: artifact(publicationId) };
  } catch (error) {
    return blocked(error instanceof Error ? error.message : String(error));
  }
}
