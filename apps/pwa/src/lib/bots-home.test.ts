import { describe, expect, test } from 'bun:test';
import { BOT_HOME_WORDS, BOT_STARTERS, BotHomeModel } from './bots-home';

describe('bot home', () => {
  test('names the four design states with the exact English words', () => {
    expect(BOT_HOME_WORDS.initial).toBe('Create your first bot. It takes 30 seconds.');
    expect(BOT_HOME_WORDS.loading).toBe('Loading your bots…');
    expect(BOT_HOME_WORDS.ready).toBe('Your bots');
    expect(BOT_HOME_WORDS.error).toBe('Could not load your bots.');
  });

  test('two presses on a starter create a bot and add it to the list', async () => {
    const model = new BotHomeModel();
    let calls = 0;
    model.chooseStarter(BOT_STARTERS[0]!); // first press: open the creation sheet
    expect(model.snapshot().selectedStarter?.id).toBe('assistant');
    await model.createSelected({
      createPersona: async body => { calls += 1; return { personaId: 'assistant-1', displayName: body.name, description: 'Keeps your schedule and mail in order' }; },
    }); // second press: create
    expect(calls).toBe(1);
    expect(model.snapshot().bots.map(bot => bot.personaId)).toEqual(['assistant-1']);
    expect(model.snapshot().selectedStarter).toBeNull();
  });

  test('removed memory is excluded from the next turn', () => {
    const model = new BotHomeModel();
    model.setBots([{ personaId: 'writer-1', displayName: 'Writer' }]);
    model.addMemory('writer-1', { id: 'keep', text: 'keep this', source: 'chat' });
    model.addMemory('writer-1', { id: 'remove', text: 'remove this', source: 'chat' });
    model.removeMemory('writer-1', 'remove');
    expect(model.nextTurnMemory('writer-1').map(note => note.id)).toEqual(['keep']);
  });

  test('stop all prevents turns until a person starts them again', () => {
    const model = new BotHomeModel();
    model.setBots([{ personaId: 'assistant-1', displayName: 'Assistant' }]);
    model.stopAll();
    expect(model.runTurn('assistant-1')).toBe(false);
    expect(model.snapshot().turnCount).toBe(0);
    model.startAll();
    expect(model.runTurn('assistant-1')).toBe(true);
    expect(model.snapshot().turnCount).toBe(1);
  });
});
