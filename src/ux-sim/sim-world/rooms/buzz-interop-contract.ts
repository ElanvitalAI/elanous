export interface BuzzInvite {
  channelId: string;
  memberPubkey: string;
  ownerPubkey: string;
}

export interface BuzzMention {
  channelId: string;
  eventId: string;
  authorPubkey: string;
  mentionPubkeys: readonly string[];
  text: string;
}

export interface BuzzPublication {
  channelId: string;
  replyTo: string;
  authorPubkey: string;
  text: string;
}

export interface BuzzInteropReceipt {
  protocolVersion: number;
  sessionId: string;
  stopReason: string;
}
