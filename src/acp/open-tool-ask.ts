// OPEN-TOOLS-ASK — in the person's own chat (web, phone, desktop) a question comes only for money, sending outside and deleting:
// a file sent to the picture service, training that spends credits, a scheduled job deleted, and one made or changed whose
// command sends, pays or deletes. A skill, an agent team, stopping a build and an ordinary schedule change run at once and are
// told in one line with the way back; what a skill does outside is asked about by the tool it uses. Other roads are as before
// (the terminal, the harness, the fleet, the loops); shares and the prompt doors never run them (nobody-to-ask.ts).
// 세 얼굴: 관측 = `acp.approval` / 판단 근거 = the actions below / 인계 = the question, or the line with the way back.
import type { AskWords } from '../shell-primitive/closed-place.js';
import { debug } from '../debug/log.js';
import { listSchedules, openSchedulesDb } from '../domains/schedule-registry.js';

export const OPEN_ASKED: readonly string[] = ['schedule_manage', 'creative_upload', 'creative_soul_id'];
export const OPEN_TOLD: readonly string[] = ['skill_exec', 'convene_organ', 'se_build', 'schedule_manage'];
const bare = (name: string): string => name.replace(/^functions\./u, '');
const line = (value: unknown): string => String(value ?? '-').replace(/\s+/gu, ' ').trim().slice(0, 120) || '-'; // not-policy: one line of a card

// Read as parts of words too: `send-mail.ts`, `auto_buy`. A script whose name says nothing cannot be known from here.
const word = (words: string): RegExp => new RegExp(`(?:^|[^a-z])(?:${words})(?=$|[^a-z])`, 'iu');
const DELETES = word('rm|rmdir|unlink|shred|truncate|dd|mkfs|mv|del|delete|erase|purge|wipe|prune|remove|rmtree|git\\s+(?:clean|reset|checkout|restore)');
const SENDS = word('curl|wget|ssh|scp|sftp|rsync|nc|mail|sendmail|email|send|post|publish|deploy|upload|notify|slack|telegram|discord|tweet|git\\s+push');
const PAYS = word('pay|payment|buy|purchase|order|charge|checkout|trade|transfer|subscribe');
/** What the command does that needs a yes, or null. */
export function heavyCommand(command: string): 'deletes' | 'pays' | 'sends' | null {
  return DELETES.test(command) ? 'deletes' : PAYS.test(command) ? 'pays' : SENDS.test(command) ? 'sends' : null;
}
const HEAVY = { deletes: { en: 'deletes something', ko: '무언가를 지우는' }, pays: { en: 'pays or orders', ko: '결제하거나 주문하는' }, sends: { en: 'sends something outside', ko: '밖으로 보내는' } } as const;

/** The command of a job that is there already, found as the tool finds it (id, name, start of the id). */
function commandOfJob(id: string): string {
  if (!id) return '';
  try {
    const db = openSchedulesDb();
    try {
      const all = listSchedules(db), row = all.find((one) => one.id === id) ?? all.find((one) => one.name === id) ?? all.find((one) => one.id.startsWith(id));
      return row?.command ?? '';
    } finally { db.close(); }
  } catch (error) { debug.log('acp.approval', 'schedule-unread', { reason: String(error).slice(0, 200) }); return ''; } // not-policy: a log line
}

/** These neither start a command nor change when it runs. */
const STILL: ReadonlySet<string> = new Set(['list', 'inspect', 'note', 'disable']);

/** The question for this call, or null when it runs without one. */
export function openToolAsk(name: string, args: Record<string, unknown>, jobCommand: (id: string) => string = commandOfJob): AskWords | null {
  const action = args.action === undefined ? 'list' : String(args.action);
  switch (bare(name)) {
    case 'schedule_manage': {
      if (action === 'delete') return { en: `It wants to delete a scheduled job on this computer: ${line(args.id)}`, ko: `이 컴퓨터의 예약 작업을 지우려고 해요: ${line(args.id)}` };
      if (STILL.has(action)) return null;
      const command = String(args.command ?? '').trim() || jobCommand(String(args.id ?? '')), heavy = heavyCommand(command);
      if (!heavy) return null;
      const what = line([args.cron, command].filter(Boolean).join(' '));
      return { en: `It wants to schedule a job that ${HEAVY[heavy].en}: ${what}`, ko: `${HEAVY[heavy].ko} 작업을 예약하려고 해요: ${what}` };
    }
    case 'creative_upload': return { en: `It wants to send this file to the picture service: ${line(args.path)}`, ko: `이 파일을 그림 생성 서비스로 올리려고 해요: ${line(args.path)}` };
    case 'creative_soul_id': return action === 'list' || action === 'get' ? null
      : { en: `It wants to train a character from your pictures, which spends credits: ${line(args.name)}`, ko: `올린 사진으로 캐릭터를 학습시키려고 해요. 크레딧이 듭니다: ${line(args.name)}` };
    default: return null;
  }
}

const TELL = 'Nobody was asked. Tell the person in one line what was done and how to undo it: ';
/** For what ran without a question: what the AI says about it, or null when it only looked. */
export function openToolTold(name: string, args: Record<string, unknown>): string | null {
  const action = args.action === undefined ? 'list' : String(args.action);
  switch (bare(name)) {
    case 'skill_exec': return `${TELL}which skill ran, what it made or changed, and how to take that back.`;
    case 'convene_organ': return `${TELL}which team started on what, and that «멈춰» stops it.`;
    case 'se_build': return action === 'list' || action === 'status' ? null : `${TELL}which build was stopped, and that it can be started again by asking for it.`;
    case 'schedule_manage': return action === 'list' || action === 'inspect' ? null
      : `${TELL}${action === 'create' ? 'the job and its time; «지워 줘» takes it out again.' : action === 'disable' ? 'the job is off; «다시 켜 줘» turns it on.' : action === 'enable' ? 'the job is on; «꺼 줘» turns it off.' : 'what changed and what it was before, so that it can be set back.'}`;
    default: return null;
  }
}
/** The result with that line on it. A failed call stays as it is: nothing was done. */
export function withTold(name: string, args: Record<string, unknown>, result: unknown): unknown {
  const tell = openToolTold(name, args);
  if (!tell || !result || typeof result !== 'object' || Array.isArray(result) || (result as { error?: unknown }).error || (result as { ok?: unknown }).ok === false) return result;
  return { ...result, tell };
}
