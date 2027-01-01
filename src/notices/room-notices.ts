// ONE-DOOR-FOR-NOTICES — which line of a room calls the owner: one that names them, a card that asks, or a bot's answer to what they said.
// Everything else (bots among themselves, steps on the way, other people talking) is seen when they look.
import type { RoomLedger, RoomMemberAddress, RoomMessage } from '../rooms/room-ledger.js';
import { noticeHappened } from './notice-door.js';

export const roomPlace = (id: string): string => `room:${id}`;

export function roomNotices(ledger: Pick<RoomLedger, 'onMessage'>, me: RoomMemberAddress): { dispose: () => void } {
  const mine = new Set<string>();
  const MINE_MAX = 500; // not-policy: a bound on memory
  return ledger.onMessage((message: RoomMessage, room) => {
    if (!room.members.has(me)) return;
    if (message.from === me) {
      mine.add(message.id);
      if (mine.size > MINE_MAX) mine.delete(mine.values().next().value!);
      return;
    }
    const agent = message.fromKind === 'agent';
    const toMe = message.to?.includes(me) === true || !!message.broadcast;
    const answersMe = agent && (toMe || (!!message.replyTo && mine.has(message.replyTo)) || (!!message.thread && mine.has(message.thread)) || !!room.dm);
    const kind = agent && message.card ? 'room_called' : answersMe ? 'room_done' : toMe || room.dm ? 'room_called' : null;
    if (kind) noticeHappened({ key: roomPlace(room.id), kind, place: roomPlace(room.id), url: `/app/rooms/?room=${encodeURIComponent(room.id)}`, name: room.title });
  });
}
