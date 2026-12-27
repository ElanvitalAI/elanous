import { botTurnStop } from './turn-stop.js';
import { readBotsStopped, writeBotsStopped } from './stop-config.js';
import { awaitGlobalPersonaLoad, getGlobalPersonaRegistry } from '../persona/global-registry.js';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { stopBotAutomations } from '../domains/chat-clock.js';

/** Persist the halt before aborting turns. If a scheduler cannot be stopped, bots
 * stay stopped and the caller receives an error rather than a false success. */
export async function stopAllBots(): Promise<void> {
  writeBotsStopped(true);
  botTurnStop.stop();
  await awaitGlobalPersonaLoad();
  const ids = getGlobalPersonaRegistry().list().flatMap(persona => persona.bot?.automations ?? []);
  if (!ids.length) return;
  const db = openSchedulesDb();
  try { stopBotAutomations(db, ids); } finally { db.close(); }
}

/** Only a person-authorized control may call this; disabled automations remain off. */
export function startBots(): void {
  writeBotsStopped(false);
  botTurnStop.start();
}

export function botsStopped(): boolean { return readBotsStopped() || botTurnStop.isStopped(); }
