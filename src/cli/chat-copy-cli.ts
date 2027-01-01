/** `eln chat-copy on | off | run | status`: the switch of the locked copy of own chats on this computer. */
import type { Command } from 'commander';

const WHY: Readonly<Record<string, string>> = {
  'not-open': 'The copy of chats is not open on the member server yet. Nothing was sent.',
  'signed-out': 'This computer is not signed in. Sign in first.',
  'no-vault': 'The vault is not turned on here. Turn it on first, it may be empty: the copy is locked with the keys of your vault.',
  'no-answer': 'The member server did not take the switch. Nothing was turned on or sent. Try again.',
  company: 'This computer holds the vault of a company. Chats of a company account get no copy.',
};

export function registerChatCopyCommands(program: Command): void {
  const copy = program.command('chat-copy').description('A locked copy of your own chats in your space, readable on your other devices while this computer is off (off until you turn it on)');
  const say = (line: string): void => { process.stdout.write(`${line}\n`); };
  const refused = (why: string): void => { say(WHY[why] ?? why); process.exitCode = 1; };
  copy.command('status').description('Whether the copy is on, and how many chats have one').option('--json').action(async (options: { json?: boolean }) => {
    const { chatCopyStatus } = await import('./chat-copy-run.js'), status = chatCopyStatus();
    say(options.json ? JSON.stringify(status) : status.leaving ? 'switched off · nothing is sent, and the copies still at the server are removed when the server answers: Elanous tries again by itself, or say off again' : status.on ? `on since ${status.since ?? '?'} · ${status.chats} chats · ${status.pieces} pieces` : status.offElsewhereAt ? `off · you turned it off on another computer (noticed here ${status.offElsewhereAt})` : 'off');
  });
  copy.command('on').description('Turn the copy on and send what is there').action(async () => {
    const { CHAT_COPY_SENTENCE, chatCopyOn } = await import('./chat-copy-run.js');
    say(CHAT_COPY_SENTENCE);
    const done = await chatCopyOn();
    if (typeof done === 'string') return refused(done);
    say(done.full !== undefined ? `on · your space is full: ${done.full} more bytes are needed, ${done.copied} chats were copied` : done.closed !== undefined ? `on · the server did not take it (${done.closed})` : `on · ${done.copied} chats copied`);
  });
  copy.command('run').description('Send what is new (the app does this on its own)').action(async () => {
    const { chatCopyRound } = await import('./chat-copy-run.js'), done = await chatCopyRound();
    if (typeof done === 'string') return refused(done);
    say(done.elsewhere ? 'off · you turned it off on another computer: this one sends nothing any more' : !done.on ? 'off' : `${done.copied} chats copied · ${done.newPieces} new pieces · ${done.removed} removed${done.full !== undefined ? ' · space full' : ''}`);
  });
  copy.command('off').description('Turn the copy off and delete every copy at the server').action(async () => {
    const { chatCopyOff, chatCopyStatus } = await import('./chat-copy-run.js'), done = await chatCopyOff(), kept = chatCopyStatus();
    if (typeof done === 'string' && kept.leaving) { // the «off» is kept although nobody is signed in
      say(`switched off here · nothing new is sent. Still to be removed at the server: ${kept.chats} chats (${kept.pieces} pieces) of this computer. Sign in, and they are removed when the server answers.`);
      process.exitCode = 1;
      return;
    }
    if (typeof done === 'string') return refused(done);
    say(done.off ? `off · ${done.removed} pieces deleted · the server lists none. Backups of the server may keep the locked bytes for some time.` : `not off yet: ${done.stillThere < 0 ? 'the server did not answer' : `${done.stillThere} pieces are still there`}. Nothing new is sent; the rest is removed when the server answers: Elanous tries again by itself, or say it again.`);
    if (!done.off) process.exitCode = 1;
  });
}
