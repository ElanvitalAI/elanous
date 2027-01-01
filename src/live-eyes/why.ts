// LIVE-EYES-TALK — why a live talk ended or did not start. The page has a sentence for every one of them (apps/pwa/src/components/look/live-end-words.ts);
// types only, so that the page takes nothing of the server with it.
/** `guest-unavailable` = guests are here today · `guest-unknown` = the file that says so could not be relied on. */
export type GuestRefusal = 'guest-unavailable' | 'guest-unknown';
export type EndWhy = 'person' | 'day-limit' | 'credits-exhausted' | 'quiet' | 'page-gone' | 'not-watched' | 'service' | 'daemon-stopped' | GuestRefusal;
export type StartRefusal = 'no-key' | 'busy' | 'day-limit' | 'credits-exhausted' | 'key-refused' | 'not-allowed' | 'service-busy' | 'service-down' | GuestRefusal;
