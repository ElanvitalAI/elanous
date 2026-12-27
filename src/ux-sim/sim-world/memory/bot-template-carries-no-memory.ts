import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewBotTemplate, makeBotTemplate } from '../../../bot-template/export.js';
import { saveBotNote, forgetBotMemory } from '../../../bot-memory/recall.js';
import { buildTemplate } from '../../../bot-template/core.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext) {
  try {
    const root = join(ctx.universeRoot, `bot-template-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const knowledge = join(root, 'knowledge.txt');
    writeFileSync(knowledge, 'Public reference');
    await saveBotNote(root, 'a', { id: 'note', text: 'private-note-value', source: 'chat' });
    await saveBotNote(root, 'a', { id: 'calendar', text: 'private-calendar-value', source: 'connection:calendar' });
    const bot = { persona: 'Helpful assistant', questions: ['What should I do?'], connections: [{ name: 'calendar', value: 'private-calendar-value' }], automations: ['Daily summary'], notes: 'private-note-value', conversations: ['private-conversation-value'] };
    const botFile = join(root, 'bot.json');
    writeFileSync(botFile, JSON.stringify(bot));
    const input = { name: 'Helper', audience: 'Everyone', bot: JSON.parse(readFileSync(botFile, 'utf8')) as typeof bot, knowledgeFiles: [knowledge], example: 'An invented example' };
    const preview = await previewBotTemplate(input);
    if (!preview.ok) throw new Error('safe preview blocked');
    const screen = buildTemplate({ ...input, knowledge: [readFileSync(knowledge, 'utf8')] });
    if (!screen.ok || screen.bytes !== preview.bytes) throw new Error('screen and pack differ');
    const made = await makeBotTemplate(input, screen.bytes);
    if (!made.ok || made.bytes !== preview.bytes) throw new Error('preview and pack differ');
    for (const secret of ['private-calendar-value', 'private-note-value', 'private-conversation-value']) if (made.bytes.includes(secret)) throw new Error('private data in pack');
    writeFileSync(join(root, 'template.json'), made.bytes);
    await forgetBotMemory(root, 'a');
    rmSync(botFile);
    rmSync(join(root, 'bots', 'a'), { recursive: true, force: true });
    rmSync(knowledge);
    if (readFileSync(join(root, 'template.json'), 'utf8') !== preview.bytes) throw new Error('template did not survive bot deletion');
    writeFileSync(knowledge, 'Changed public reference');
    const changed = await makeBotTemplate(input, preview.bytes);
    if (changed.ok || !('reason' in changed) || changed.reason !== 'changed') throw new Error('changed knowledge was not re-previewed');
    const unsafe = await previewBotTemplate({ ...input, example: 'api_key = sk-123456789012345678901234' });
    if (unsafe.ok || !unsafe.hits.some(hit => hit.line === 1 && hit.text.includes('api_key'))) throw new Error('secret not pointed out');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'bot template contract', diff: String(error) }; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BOT-TEMPLATE-CARRIES-NO-MEMORY', title: 'A bot template carries no private memory', run }];
