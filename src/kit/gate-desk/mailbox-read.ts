import { defaultMsgStorePath, openMsgStore, type Message } from '../../msg/msg-store.js';
import { withOldAddresses } from '../mail-door/addresses.js';
import { launchKey, submit } from './index.js';
import { liveDeskStore, loadJobKinds } from './live.js';

function pregateParams(mail: Message): { pr: string; head: string } | null {
  const refs = mail.refs ?? [];
  const pr = refs.find(ref => /^pr:/iu.test(ref))?.slice('pr:'.length)
    ?? mail.body.match(/(?:\bPR\s*[:#]?\s*|\/pull\/|#)([1-9]\d*)\b/iu)?.[1];
  const head = refs.find(ref => /^head:/iu.test(ref))?.slice('head:'.length)
    ?? mail.body.match(/\bhead\s*[:=]?\s*([a-f0-9]+)\b/iu)?.[1];
  // The remote pregate measures an exact Git SHA-1, never whatever head the PR happens to have later.
  if (!pr || !/^[1-9]\d*$/u.test(pr) || !head || !/^[a-f0-9]{40}$/iu.test(head)) return null;
  return { pr, head: head.toLowerCase() };
}

/** The inbox receipt is written only after its outcome. A retry reuses both the job key and any prior reply. */
export function readDeskMailbox(stateRoot: string, address: string, nowMs: number) {
  const mail = openMsgStore(defaultMsgStorePath(stateRoot));
  try {
    const addresses = withOldAddresses([address]);
    const marks = addresses.map(() => '?').join(',');
    const pending = mail.db.query<{ id: number; recipient: string }, string[]>(`
      SELECT m.id, CASE WHEN m.recipient = 'ALL' THEN ? ELSE m.recipient END AS recipient
      FROM msg_messages m
      LEFT JOIN msg_message_acks a ON a.message_id = m.id
        AND a.recipient = CASE WHEN m.recipient = 'ALL' THEN ? ELSE m.recipient END
      WHERE (m.recipient IN (${marks}) OR (m.recipient = 'ALL' AND m.sender NOT IN (${marks})))
        AND a.message_id IS NULL
      ORDER BY m.id
    `).all(address, address, ...addresses, ...addresses);
    const desk = liveDeskStore(stateRoot);
    const kinds = loadJobKinds();
    const pregate = kinds.kinds.get('pregate-light');
    const alreadyAcked = mail.db.query('SELECT 1 FROM msg_message_acks WHERE message_id = ? AND recipient = ?');
    const alreadyReplied = mail.db.query('SELECT 1 FROM msg_messages WHERE reply_to = ? AND sender = ?');
    const report = { seen: 0, queued: 0, replied: 0, failed: [] as Array<{ id: number; error: string }> };
    for (const { id, recipient } of pending) {
      try {
        if (alreadyAcked.get(id, recipient)) continue;
        const message = mail.getMessage(id);
        if (!message) continue;
        const request = message.to !== 'ALL' && !addresses.includes(message.from)
          && (message.kind === 'request' || message.intent === 'request')
          && !['info', 'bulletin', 'reply'].includes(message.kind ?? '')
          && !(message.expiresAt && Date.parse(message.expiresAt) <= nowMs);
        if (request && !alreadyReplied.get(id, address)) {
          const topic = [message.body, ...(message.refs ?? [])].join(' ');
          let answer = '게이트 요청 유형을 확인할 수 없습니다. pregate 요청에는 PR 번호와 전체 head SHA를 넣어 주세요.';
          if (/\bpregate\b/iu.test(topic)) {
            const params = pregateParams(message);
            if (params && pregate?.wired) {
              const existing = desk.read(launchKey(pregate, params));
              const job = existing ?? submit(desk, kinds, { kind: pregate.id, by: message.from, params }, nowMs).job;
              if (!existing) report.queued++;
              answer = `PR #${params.pr} pregate · ${job.key} · ${job.status}`;
            } else {
              answer = 'pregate 접수에는 PR 번호와 전체 head SHA가 필요합니다. 두 값을 넣어 다시 보내 주세요.';
            }
          } else if (/\bscale(?:-up|-down)?\b/iu.test(topic)) {
            answer = '용량 조정은 틱에서 큐 수요를 기준으로 평가하며, 생성된 조정 요청은 GUARDIAN이 처리합니다.';
          }
          mail.appendWithProvenance({ from: address, to: message.from, kind: 'reply', intent: 'info', replyTo: id, body: answer },
            `gate-desk-mailbox:${address}:${id}`);
          report.replied++;
        }
        mail.recordReceipt({ messageId: id, recipient, state: 'seen', source: 'loop-agent' });
        report.seen++;
      } catch (error) {
        // Keep unread mail retryable and let the other messages and the scale planner proceed.
        report.failed.push({ id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return report;
  } finally {
    mail.close();
  }
}
