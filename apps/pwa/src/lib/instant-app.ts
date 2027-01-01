// INSTANT-APPS — a small app a chat made, run in the same closed frame as any page an AI wrote (lib/made-page.ts): no address, no storage,
// no microphone of its own. What it may do more is this short list, asked of the page around it with a message and answered with words.
import { madePageDoc } from './made-page';

export interface InstantApp { slug: string; title: string; current: number; previous?: number; versions: { n: number; at: string; preview?: boolean }[]; allowed?: string[] }
export const INSTANT_APPS = '/v1/instant-apps';
/** A new version was kept: a view of the app that is open shows it at once. */
export const INSTANT_APP_CHANGED = 'elanous:instant-app-changed';

/** Runs before the app's own scripts. `elanous.listen` gives words (onPartial while they are spoken, onText for a finished sentence), never a sound.
 *  `sound: 'far'` hears people across a room, `'near'` only the voice next to the phone; left out, whoever speaks to the phone. */
const BRIDGE = `<script>addEventListener('error',function(e){parent.postMessage({elanous:'app-error',line:String(e.message||'Unknown error').slice(0,2000)},'*')});addEventListener('unhandledrejection',function(e){parent.postMessage({elanous:'app-error',line:String(e.reason||'Unknown rejection').slice(0,2000)},'*')});window.elanous=(function(){var n=0,wait={},hear=null;
function call(act,data){return new Promise(function(ok,no){var id=++n;wait[id]=[ok,no];parent.postMessage({elanous:'ask',id:id,act:act,data:data||{}},'*')})}
addEventListener('message',function(e){if(e.source!==parent||!e.data)return;var d=e.data;if(d.elanous==='heard'){if(hear){if(d.said.error){if(hear.onError)hear.onError(d.said.error)}else if(!d.said.partial)hear.onText(d.said);else if(hear.onPartial)hear.onPartial(d.said)}return}
if(d.elanous!=='answer'||!wait[d.id])return;var w=wait[d.id];delete wait[d.id];d.error?w[1](new Error(d.error)):w[0](d.value)});
return{listen:function(o){hear=typeof o==='function'?{onText:o}:o;return call('listen',{language:o&&o.language,sound:o&&o.sound})},stop:function(){return call('stop')},
translate:function(text,o){return call('translate',Object.assign({text:text},typeof o==='string'?{to:o}:o))},ask:function(text,how){return call('ask',{text:text,how:how}).then(function(a){return a.text})},
speak:function(text,language){return call('speak',{text:text,language:language})},keep:function(name,value){return call('keep',{name:name,value:value})},kept:function(name){return call('kept',{name:name})}}})();</script>`;

export function instantAppDoc(html: string): string {
  const doc = madePageDoc(html);
  // After the policy and before the page: both come first in the document.
  const at = doc.indexOf('<script>');
  return doc.slice(0, at) + BRIDGE + doc.slice(at);
}

export interface InstantAppBlock { slug: string; title: string; html: string }
/** A finished ```html-app block. Its address name is in the page: <meta name="elanous-app" content="translator">. */
export function instantAppOf(text: string): InstantAppBlock | null {
  if (!/<\/html\s*>\s*$/i.test(text)) return null;
  const slug = /<meta\s[^>]*name=["']elanous-app["'][^>]*content=["']([a-z0-9][a-z0-9-]{0,47})["']/i.exec(text)?.[1]?.toLowerCase();
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.replace(/\s+/g, ' ').trim();
  return slug ? { slug, title: title || slug, html: text } : null;
}

const FRAME_HZ = 16_000;
export interface SpeechCutterOptions { quietMs?: number; leastMs?: number; mostMs?: number }
/** Cuts a running microphone into sentences by the pauses between them, so words come while the person still talks. */
export function speechCutter(onPiece: (pcm: Uint8Array) => void, { quietMs = 550, leastMs = 280, mostMs = 9_000 }: SpeechCutterOptions = {}) { // not-policy: the length of a pause between two sentences
  let floor = 0.008, voiced = 0, quiet = 0, held = 0;
  let before: Uint8Array | null = null;
  let parts: Uint8Array[] = [];
  const flush = (): void => {
    if (voiced >= leastMs) {
      const all = new Uint8Array(parts.reduce((sum, one) => sum + one.byteLength, 0));
      let at = 0;
      for (const one of parts) { all.set(one, at); at += one.byteLength; }
      onPiece(all);
    }
    parts = []; voiced = 0; quiet = 0; held = 0;
  };
  return {
    push(frame: Uint8Array): void {
      const pcm = new Int16Array(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength));
      const ms = (pcm.length / FRAME_HZ) * 1000;
      let sum = 0;
      for (const one of pcm) sum += (one / 32768) ** 2;
      const loud = Math.sqrt(sum / Math.max(1, pcm.length));
      const speaking = loud > Math.max(0.012, floor * 3);
      if (!speaking) floor = floor * 0.95 + loud * 0.05;
      if (!parts.length && !speaking) { before = frame.slice(); return; }
      if (!parts.length && before) parts.push(before);
      parts.push(frame.slice());
      held += ms;
      if (speaking) { voiced += ms; quiet = 0; } else quiet += ms;
      if (quiet >= quietMs || held >= mostMs) flush();
    },
    end: flush,
  };
}

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;
export interface Heard { text: string; partial?: true; language?: string; error?: string }

/** Sends the microphone to this computer while people talk and reads the words as they come; null = this computer cannot, send whole sentences. */
export async function liveHearing(fetchResponse: Fetch, slug: string, language: string | undefined, tell: (said: Heard) => void): Promise<{ push(pcm: Uint8Array): void; stop(): void } | null> {
  const path = `${INSTANT_APPS}/${slug}/hear`;
  const res = await fetchResponse(`${path}${language ? `?language=${encodeURIComponent(language)}` : ''}`, { method: 'POST' });
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const text = new TextDecoder();
  let id: string | null = null, ended = false, sending = false, half = '';
  let waiting: Uint8Array[] = [];
  const send = async (): Promise<void> => {
    if (sending || ended || !id) return;
    sending = true;
    try {
      while (!ended && waiting.reduce((sum, one) => sum + one.byteLength, 0) >= SEND_BYTES) {
        // A slow line catches up in one piece; what is older than its size is left out, late words help nobody.
        const pieces = waiting.slice(-MOST_FRAMES);
        waiting = [];
        const all = new Uint8Array(pieces.reduce((sum, one) => sum + one.byteLength, 0));
        let at = 0;
        for (const one of pieces) { all.set(one, at); at += one.byteLength; }
        const got = await fetchResponse(`${path}?id=${id}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: all as BodyInit });
        if (got.status === 410) ended = true;
      }
    } catch { /* one piece lost on a weak line; the next one goes on */ } finally { sending = false; }
  };
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        half += text.decode(value, { stream: true });
        const lines = half.split('\n');
        half = lines.pop() ?? '';
        for (const line of lines) {
          const said = JSON.parse(line) as { id?: string; partial?: string; text?: string; language?: string; error?: string };
          if (said.id) id = said.id;
          else if (said.partial) tell({ text: said.partial, partial: true });
          else if (said.text) tell({ text: said.text, ...(said.language ? { language: said.language } : {}) });
          else if (said.error) tell({ text: '', error: said.error });
        }
      }
    } catch { /* the line broke: said below */ }
    if (!ended) tell({ text: '', error: 'ended' });
    ended = true;
  })();
  return {
    push(pcm) { waiting.push(pcm); void send(); },
    stop() {
      ended = true;
      if (id) void fetchResponse(`${path}?id=${id}&stop=1`, { method: 'POST' }).catch(() => {});
      void reader.cancel().catch(() => {});
    },
  };
}
const SEND_BYTES = 6_400; // not-policy: a fifth of a second of 16 kHz sound
const MOST_FRAMES = 400; // not-policy: eight seconds
