export type BotHomeState = 'initial' | 'loading' | 'ready' | 'error';

export interface BotHomeBot {
  personaId: string;
  displayName: string;
  description?: string;
  preset?: string;
}

export interface BotHomeMemoryNote {
  id: string;
  text: string;
  source: string;
}

export interface BotStarter {
  id: string;
  label: string;
  description: string;
  preset: string;
  defaultName: string;
}

export const BOT_HOME_WORDS = Object.freeze({
  initial: 'Create your first bot. It takes 30 seconds.',
  loading: 'Loading your bots…',
  ready: 'Your bots',
  error: 'Could not load your bots.',
  stopped: 'All bots are stopped.',
  retry: 'Try again',
  create: 'Create bot',
  creating: 'Creating…',
  stopAll: 'Stop all bots',
  restartAll: 'Start all bots again',
  memory: 'Memory',
  removeNote: 'Remove note',
  noBots: 'No bots yet.',
} as const);

export const BOT_STARTERS: readonly BotStarter[] = Object.freeze([
  { id: 'assistant', label: 'Assistant', description: 'Keeps your schedule and mail in order', preset: 'secretary', defaultName: 'Assistant' },
  { id: 'writer', label: 'Writer', description: 'Turns notes into writing', preset: 'writer', defaultName: 'Writer' },
  { id: 'blank', label: 'Blank bot', description: 'Start from scratch', preset: 'blank', defaultName: 'New bot' },
]);

export interface BotHomeCreateClient {
  createPersona(body: { preset: string; name: string }): Promise<BotHomeBot>;
}

/** The state machine used by /bots and by SimKit. It owns the safety gates; the view only renders snapshots. */
export class BotHomeModel {
  private bots: BotHomeBot[] = [];
  private notes = new Map<string, BotHomeMemoryNote[]>();
  private conversationLog = new Map<string, string[]>();
  private selectedStarter: BotStarter | null = null;
  private state: BotHomeState = 'initial';
  private stopped = false;
  private turnCount = 0;

  snapshot(): Readonly<{ bots: readonly BotHomeBot[]; state: BotHomeState; selectedStarter: BotStarter | null; stopped: boolean; turnCount: number }> {
    return { bots: [...this.bots], state: this.state, selectedStarter: this.selectedStarter, stopped: this.stopped, turnCount: this.turnCount };
  }

  setLoading(): void { this.state = 'loading'; }
  setError(): void { this.state = 'error'; }
  setBots(bots: readonly BotHomeBot[]): void {
    this.bots = [...bots];
    this.state = bots.length === 0 ? 'initial' : 'ready';
  }
  chooseStarter(starter: BotStarter): void { this.selectedStarter = starter; }
  cancelStarter(): void { this.selectedStarter = null; }

  async createSelected(client: BotHomeCreateClient): Promise<BotHomeBot> {
    const starter = this.selectedStarter;
    if (!starter) throw new Error('Choose a starter first');
    this.state = 'loading';
    const bot = await client.createPersona({ preset: starter.preset, name: starter.defaultName });
    this.bots = [...this.bots, bot];
    this.selectedStarter = null;
    this.state = 'ready';
    return bot;
  }

  addMemory(botId: string, note: BotHomeMemoryNote): void {
    this.notes.set(botId, [...(this.notes.get(botId) ?? []), note]);
  }
  memory(botId: string): readonly BotHomeMemoryNote[] { return [...(this.notes.get(botId) ?? [])]; }
  removeMemory(botId: string, noteId: string): void {
    this.notes.set(botId, (this.notes.get(botId) ?? []).filter(note => note.id !== noteId));
  }
  nextTurnMemory(botId: string): readonly BotHomeMemoryNote[] { return this.memory(botId); }
  addConversation(botId: string, message: string): string {
    this.conversationLog.set(botId, [...(this.conversationLog.get(botId) ?? []), message]);
    return message;
  }
  conversations(botId: string): readonly string[] { return [...(this.conversationLog.get(botId) ?? [])]; }
  removeBot(botId: string): string {
    const bot = this.bots.find(entry => entry.personaId === botId);
    if (!bot) throw new Error('Bot not found');
    this.bots = this.bots.filter(entry => entry.personaId !== botId);
    this.notes.delete(botId);
    return `${bot.displayName} and its bot and its memory were removed. Conversations stay.`;
  }

  stopAll(): void { this.stopped = true; }
  startAll(): void { this.stopped = false; }
  runTurn(botId: string): boolean {
    if (!this.bots.some(bot => bot.personaId === botId) || this.stopped) return false;
    this.turnCount += 1;
    return true;
  }
}
