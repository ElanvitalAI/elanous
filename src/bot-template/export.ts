import { readFile } from 'node:fs/promises';
import { buildTemplate, type TemplateInput, type Preview } from './core.js';

type BotInput = Omit<TemplateInput, 'knowledge'> & { knowledgeFiles: readonly string[] };
/** Read selected text files afresh each time, including when the user confirms. */
export async function previewBotTemplate(input: BotInput): Promise<Preview> {
  const knowledge = await Promise.all(input.knowledgeFiles.map(async path => {
    const bytes = await readFile(path);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }));
  return buildTemplate({ ...input, knowledge });
}
export async function makeBotTemplate(input: BotInput, reviewed: string): Promise<Preview | { ok: false; reason: 'changed'; preview: Preview }> {
  const preview = await previewBotTemplate(input);
  if (!preview.ok) return preview;
  if (preview.bytes !== reviewed) return { ok: false, reason: 'changed', preview };
  return preview;
}
