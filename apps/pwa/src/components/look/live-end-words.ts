// LIVE-EYES-TALK — what the card says when a live talk ended or did not start. The Korean stands in lib/words/live-talk.ts.
import type { EndWhy, StartRefusal } from '../../../../../src/live-eyes/why';

const LOST = 'The connection was lost. You can still speak, and one picture goes along.';
/** Every reason has its own sentence; a refusal never says that the connection was lost. */
const ENDED: Readonly<Record<EndWhy | StartRefusal | 'no-microphone' | 'lost', string>> = {
  person: 'The talk has ended.', quiet: 'It ended because nobody spoke for a while.', 'day-limit': 'It ended because the limit of the day is reached.',
  'credits-exhausted': 'Your member credits have run out.',
  'no-microphone': 'The microphone could not be opened. Allow it in the settings of this computer.', 'key-refused': 'OpenAI did not accept the key. Check it in Settings.',
  'not-allowed': 'This key may not use live talk yet.', 'service-busy': 'OpenAI does not answer now. Try again in a while.', 'service-down': 'OpenAI does not answer now. Try again in a while.',
  busy: 'Another live talk is still open.', 'no-key': 'Talking live needs your own OpenAI key. Until then, speak and one picture goes along.',
  'guest-unavailable': 'Voice talk cannot be used while guests are here.', 'guest-unknown': 'The guest settings file could not be read.',
  lost: LOST, service: LOST, 'daemon-stopped': LOST, 'page-gone': LOST, 'not-watched': LOST,
};
export const endWords = (why: string): string => (Object.hasOwn(ENDED, why) ? ENDED[why as keyof typeof ENDED] : 'The talk could not go on. You can still speak, and one picture goes along.');
