import { forShared, readActions, type ActionFolders } from './list.js';
import { runAction, type ActionHands, type Done, type Lang } from './run.js';

/** Only a whole, unambiguous action title is a press; surrounding prose is not. */
export async function saidAction(text: string, hands: ActionHands, folders?: ActionFolders): Promise<Done | null> {
  const sentence = text.trim();
  if (!sentence) return null;
  const matches = readActions(folders).actions.filter(action => !forShared(action) && (action.title.ko === sentence || action.title.en === sentence));
  if (matches.length !== 1) return null;
  const action = matches[0]!;
  const lang: Lang = action.title.en === sentence ? 'en' : 'ko';
  return runAction({ action: action.id }, hands, { lang, folders });
}
