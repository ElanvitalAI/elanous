import { scanPackInternalRefs } from '../market/pack-internal-refs.js';
import { BOT_TEMPLATE_PATTERNS } from './policy.js';

export interface TemplateInput {
  name: string;
  audience: string;
  bot: { persona: string; questions: readonly string[]; connections: readonly (string | { name: string })[]; automations: readonly string[] };
  knowledge: readonly string[];
  example: string;
}
export type TemplateHit = { file: string; line: number; marker: string; text: string };
export type Preview = { ok: true; bytes: string } | { ok: false; hits: TemplateHit[] };

/** Construct by allowlist, never by copying a bot, its connections, or unknown fields. */
export function buildTemplate(input: TemplateInput): Preview {
  const entries = [
    { path: 'name', text: input.name },
    { path: 'audience', text: input.audience },
    { path: 'persona', text: input.bot.persona },
    ...input.bot.questions.map((text, i) => ({ path: `questions/${i + 1}`, text })),
    ...input.bot.connections.map((c, i) => ({ path: `connections/${i + 1}`, text: typeof c === 'string' ? c : c.name })),
    ...input.bot.automations.map((text, i) => ({ path: `automations/${i + 1}`, text })),
    ...input.knowledge.map((text, i) => ({ path: `knowledge/${i + 1}`, text })),
    { path: 'example', text: input.example },
  ];
  const hits: TemplateHit[] = [];
  for (const entry of entries) {
    const lines = entry.text.split(/\r?\n/);
    for (const [i, text] of lines.entries()) {
      for (const rule of BOT_TEMPLATE_PATTERNS) if (rule.pattern.test(text)) hits.push({ file: entry.path, line: i + 1, marker: rule.marker, text });
    }
    for (const hit of scanPackInternalRefs([entry])) hits.push({ ...hit, text: lines[hit.line - 1]! });
  }
  if (hits.length) return { ok: false, hits };
  // These exact bytes are the review, download, and stored template.
  return { ok: true, bytes: JSON.stringify({ schema: 1, entries }, null, 2) + '\n' };
}
