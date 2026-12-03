#!/usr/bin/env bun
/**
 * Promo-video step of the event-prep Elan organ demo (경동기획 class · 2027-01-04).
 *
 * makePromo(): booth image(s) + RFP brief → 20–30 s Korean event promo MP4 (16:9, optional 9:16).
 *   storyboard + on-screen copy  ← brain (the Promo-video Elan's LLM, JSON)
 *   shots                        ← Higgsfield image-to-video (≤3 clips, ≲30 credits) · fallback Ken Burns stills (ffmpeg)
 *   typography + end card        ← HyperFrames (HTML → transparent MOV overlay) · fallback headless-Chrome cards
 *   music bed                    ← Epidemic Sound (search → MP3 → trim/fade/loudnorm)
 *
 * Node/bun builtins only, except the selftest brain (the Elanous brain layer · src/llm.ts, loaded lazily). External tools (higgsfield, ffmpeg, npx hyperframes, Chrome,
 * Epidemic API key) are probed; a missing tool emits a `need` event and the run degrades instead of throwing.
 * Secrets: the Epidemic key and signed download URLs are never logged or written to disk.
 *
 * CLI: bun promo.ts --selftest <outDir> [--dry-run] --image <png> [--extra <png>]... [--no-vertical] [--voiceover]
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

// ───────────────────────────── contract ─────────────────────────────
export interface PromoBrief { client: string; clientEn: string; event: string; eventEn: string; dates: string; venue: string; booth: string; keyMessage: string; subMessages: string[]; cta: string; tone?: string }
export interface PromoEvent { kind: 'progress' | 'artifact' | 'need' | 'credits'; note: string; path?: string; credits?: number }
export interface PromoInput {
  outDir: string;
  boothImage: string;
  extraImages?: string[];
  brief: PromoBrief;
  brain: (prompt: string) => Promise<string>;
  maxClips?: number;
  vertical?: boolean;
  voiceover?: boolean;
  dryRun?: boolean;
  emit?: (e: PromoEvent) => void;
}
export interface PromoResult { ok: boolean; mp4?: string; mp4Vertical?: string; poster?: string; clips: string[]; storyboard?: string; music?: { title: string; artist: string; id: string; file: string } | null; voiceover?: string | null; creditsUsed: number; needs: string[]; seconds: number }

// ───────────────────────────── knobs ─────────────────────────────
const W = 1920, H = 1080, FPS = 30;
const SCENE_SEC = 5;               // 5 scenes × 5 s = 25 s
const SCENES = 5;
const TOTAL = SCENE_SEC * SCENES;
const HF_MODELS = (process.env.PROMO_HF_MODELS || 'kling3_0_turbo,kling3_0').split(',').map((s) => s.trim()).filter(Boolean);
const HF_RES = process.env.PROMO_HF_RES || '720p';
const HF_MAX_PER_CLIP = 15;
const HF_BUDGET = Number(process.env.PROMO_HF_BUDGET || 30);
const HYPERFRAMES = process.env.PROMO_HYPERFRAMES_PKG || 'hyperframes@0.10.10';
const ES_URL = 'https://www.epidemicsound.com/a/mcp-service/mcp';

// ───────────────────────────── process helpers ─────────────────────────────
const HOME = homedir();
const PATH_EXTRA = [`${HOME}/.local/bin`, `${HOME}/.bun/bin`, '/opt/homebrew/bin', '/usr/local/bin'];
const CHILD_ENV: NodeJS.ProcessEnv = { ...process.env, PATH: [...PATH_EXTRA, process.env.PATH || ''].join(':') };

interface RunResult { code: number; out: string; err: string; timedOut: boolean }
function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((res) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(cmd, args, { ...(opts.cwd ? { cwd: opts.cwd } : {}), env: opts.env || CHILD_ENV, stdio: 'pipe' });
    } catch (e) {
      res({ code: 127, out: '', err: String(e), timedOut: false });
      return;
    }
    let out = '', err = '', timedOut = false;
    const t = opts.timeoutMs ? setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch { /* exact child pid only */ } }, opts.timeoutMs) : null;
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); if (err.length > 200_000) err = err.slice(-100_000); });
    child.on('error', (e: Error) => { if (t) clearTimeout(t); res({ code: 127, out, err: err + String(e), timedOut }); });
    child.on('close', (code: number | null) => { if (t) clearTimeout(t); res({ code: code ?? 1, out, err, timedOut }); });
    if (opts.input != null) child.stdin.write(opts.input);
    child.stdin.end();
  });
}
async function which(bin: string): Promise<string | null> {
  for (const d of [...PATH_EXTRA, ...(process.env.PATH || '').split(':')]) {
    if (d && existsSync(join(d, bin))) return join(d, bin);
  }
  return null;
}
const tail = (s: string, n = 400) => s.replace(/\s+/g, ' ').trim().slice(-n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Final encodes: VideoToolbox on macOS (fast, low CPU on a loaded host), libx264 elsewhere. */
const VT = process.platform === 'darwin' && process.env.PROMO_NO_VT !== '1';
function venc(mbps: number, soft = false): string[] {
  return VT && !soft ? ['-c:v', 'h264_videotoolbox', '-b:v', `${mbps}M`, '-maxrate', `${mbps * 1.5}M`, '-bufsize', `${mbps * 2}M`, '-profile:v', 'high']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19'];
}
async function ffmpeg(args: string[], timeoutMs = 180_000): Promise<RunResult> {
  return run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeoutMs });
}
async function probeDuration(file: string): Promise<number> {
  const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeoutMs: 20_000 });
  return Number(r.out.trim()) || 0;
}
async function download(url: string, dest: string): Promise<boolean> {
  try {
    const r = await fetch(url);
    if (!r.ok) return false;
    writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
    return statSync(dest).size > 0;
  } catch { return false; }
}

// ───────────────────────────── storyboard (brain) ─────────────────────────────
interface Storyboard {
  hook: string; hookSub: string; brandLine: string; key: string; keySub: string;
  subsTitle: string; subs: string[]; infoTitle: string; cta: string; ctaSub: string;
  palette: { primary: string; accent: string; ink: string };
  shots: { title: string; prompt: string; image: number }[];
  musicQuery: string;
  source: 'brain' | 'brief-fallback';
}

function storyboardPrompt(b: PromoBrief, nImages: number, nShots: number): string {
  return [
    'You are the Promo-video Elan of an exhibition/event agency. Write the storyboard and Korean on-screen copy',
    `for a ${TOTAL}-second 16:9 event promo video that the agency will deliver to its exhibitor client.`,
    'Structure (5 scenes × 5 s): S1 opening hook → S2 exhibitor brand + key message → S3 sub-messages → S4 date/venue/booth → S5 CTA end card with brand.',
    'S1–S3 play over AI-generated camera moves of the booth concept image(s); S4 over a slow push on a still; S5 is a brand end card.',
    '',
    'BRIEF (fictional client):',
    JSON.stringify(b, null, 1),
    '',
    'Rules:',
    '- Korean copy must be short, punchy, premium (on-screen text, not narration). Max lengths (Korean chars incl. spaces):',
    '  hook ≤ 16, hookSub ≤ 26, brandLine ≤ 22, key = the RFP key message verbatim (may drop the « » quotes), keySub ≤ 26,',
    '  subsTitle ≤ 14, subs = exactly 2 items each ≤ 22 (based on the brief subMessages), infoTitle ≤ 14, cta ≤ 22, ctaSub ≤ 26.',
    '- Do not invent facts (no prices, no prizes beyond the brief). No real brands.',
    '- palette: 3 hex colors matching the tone: primary (dark, used as end-card panel), accent (bright highlight), ink (text, light).',
    `- shots: exactly ${nShots} items, one per AI clip (S1..S${nShots}). Each: title (Korean, ≤ 12), image (0-based index into ${nImages} start image(s)),`,
    '  prompt (English, ≤ 45 words, image-to-video motion prompt: one smooth camera move — slow dolly-in / orbit / crane / parallax —',
    '  keep the booth design exactly as in the image, subtle natural visitor motion, warm premium lighting, no text, no logos, no morphing). Vary the camera moves.',
    '- musicQuery: 3–6 English words for a licensed instrumental music search (e.g. "uplifting corporate technology bright").',
    '',
    'Return ONLY one JSON object, no prose, no code fence:',
    '{"hook":"","hookSub":"","brandLine":"","key":"","keySub":"","subsTitle":"","subs":["",""],"infoTitle":"","cta":"","ctaSub":"",',
    ' "palette":{"primary":"#","accent":"#","ink":"#"},"shots":[{"title":"","image":0,"prompt":""}],"musicQuery":""}',
  ].join('\n');
}

function parseJsonObject(s: string): any | null {
  const a = s.indexOf('{'), z = s.lastIndexOf('}');
  if (a < 0 || z <= a) return null;
  try { return JSON.parse(s.slice(a, z + 1)); } catch { return null; }
}
const hex = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim() : d);
const fit = (v: unknown, max: number, d: string) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s && [...s].length <= max ? s : d;
};

function fallbackShots(n: number, nImages: number): Storyboard['shots'] {
  const moves = [
    'Slow cinematic dolly-in toward the booth, gentle parallax, visitors walking softly in the background, warm premium lighting, keep the booth design unchanged, no text, no logos.',
    'Smooth slow orbit to the right around the island booth, soft light flares from the LED wall, natural visitor motion, keep the booth design unchanged, no text, no logos.',
    'Slow crane-down from the canopy to the living-room vignette, shallow depth of field, ambient lights gently glowing, keep the booth design unchanged, no text, no logos.',
  ];
  return Array.from({ length: n }, (_, i) => ({ title: `컷 ${i + 1}`, image: i % Math.max(1, nImages), prompt: moves[i % moves.length] }));
}

function normalizeStoryboard(raw: any, b: PromoBrief, nImages: number, nShots: number): Storyboard {
  const key = b.keyMessage.replace(/[«»"“”]/g, '').trim();
  const subs0 = b.subMessages.map((s) => s.replace(/[«»"“”]/g, '').trim());
  const r = raw || {};
  const subs = Array.isArray(r.subs) ? r.subs : [];
  const shotsRaw: any[] = Array.isArray(r.shots) ? r.shots : [];
  const fb = fallbackShots(nShots, nImages);
  const shots = fb.map((d, i) => {
    const s = shotsRaw[i] || {};
    const p = typeof s.prompt === 'string' && s.prompt.trim().length > 20 ? s.prompt.trim().slice(0, 500) : d.prompt;
    const img = Number.isInteger(s.image) && s.image >= 0 && s.image < nImages ? s.image : d.image;
    return { title: fit(s.title, 16, d.title), image: img, prompt: p };
  });
  return {
    hook: fit(r.hook, 18, b.event),
    hookSub: fit(r.hookSub, 28, `${b.dates} · ${b.venue}`),
    brandLine: fit(r.brandLine, 24, `${b.client}가 제안하는`),
    key: fit((r.key || '').replace?.(/[«»"“”]/g, ''), 24, key),
    keySub: fit(r.keySub, 28, ''),
    subsTitle: fit(r.subsTitle, 16, '부스에서 만나요'),
    subs: [fit(subs[0], 24, subs0[0] || ''), fit(subs[1], 24, subs0[1] || '')].filter(Boolean),
    infoTitle: fit(r.infoTitle, 16, b.event),
    cta: fit(r.cta, 24, b.cta),
    ctaSub: fit(r.ctaSub, 28, ''),
    palette: { primary: hex(r.palette?.primary, '#1F2A24'), accent: hex(r.palette?.accent, '#9CC9A3'), ink: hex(r.palette?.ink, '#FFFFFF') },
    shots,
    musicQuery: fit(r.musicQuery, 60, 'uplifting corporate technology bright'),
    source: raw ? 'brain' : 'brief-fallback',
  };
}

// ───────────────────────────── shots ─────────────────────────────
const KB_MOVES = [
  // [zoom expr, x expr, y expr]
  ["min(1+0.0009*on,1.14)", 'iw/2-(iw/zoom/2)', 'ih/2-(ih/zoom/2)'],
  ['1.12', '(iw-iw/zoom)*on/150', 'ih/2-(ih/zoom/2)'],
  ["max(1.14-0.0009*on,1)", 'iw/2-(iw/zoom/2)', '(ih-ih/zoom)*0.35'],
  ['1.10', '(iw-iw/zoom)*(1-on/150)', '(ih-ih/zoom)*0.6'],
];
async function kenBurns(img: string, out: string, move: number, opts: { blurDark?: boolean } = {}): Promise<boolean> {
  const [z, x, y] = KB_MOVES[move % KB_MOVES.length];
  const frames = SCENE_SEC * FPS;
  const post = opts.blurDark ? ',gblur=sigma=28,eq=brightness=-0.12:saturation=0.85' : '';
  const r = await ffmpeg([
    '-loop', '1', '-i', img,
    '-vf', `scale=3840:2160:force_original_aspect_ratio=increase,crop=3840:2160,zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${W}x${H}:fps=${FPS}${post},setsar=1,format=yuv420p`,
    '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', String(FPS), out,
  ]);
  return r.code === 0 && existsSync(out);
}
async function normalizeClip(src: string, out: string): Promise<boolean> {
  const r = await ffmpeg([
    '-i', src, '-t', String(SCENE_SEC),
    '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},fps=${FPS},setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=1`,
    '-t', String(SCENE_SEC), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', out,
  ]);
  return r.code === 0 && existsSync(out) && (await probeDuration(out)) >= SCENE_SEC - 0.1;
}

interface HfState { ok: boolean; model?: string; cost?: number; credits?: number; why?: string }
async function higgsfieldReady(): Promise<HfState> {
  if (!(await which('higgsfield'))) return { ok: false, why: 'higgsfield: CLI not installed' };
  const st = await run('higgsfield', ['account', 'status'], { timeoutMs: 30_000 });
  if (st.code !== 0 || /expired|not authenticated|login/i.test(st.out + st.err)) return { ok: false, why: 'higgsfield: not authenticated (run `higgsfield auth login`)' };
  const credits = Number((st.out.match(/([\d.]+)\s*credits/i) || [])[1] || NaN);
  for (const model of HF_MODELS) {
    const c = await run('higgsfield', ['generate', 'cost', model, '--prompt', 'camera dolly in', '--duration', '5', '--resolution', HF_RES], { timeoutMs: 30_000 });
    const cost = Number((c.out.match(/([\d.]+)\s*credits?/i) || [])[1] || NaN);
    if (c.code === 0 && Number.isFinite(cost) && cost <= HF_MAX_PER_CLIP) {
      if (Number.isFinite(credits) && credits < cost) return { ok: false, why: `higgsfield: not enough credits (${credits} < ${cost})` };
      return { ok: true, model, cost, credits };
    }
  }
  return { ok: false, why: `higgsfield: no model ≤ ${HF_MAX_PER_CLIP} credits/clip among ${HF_MODELS.join(',')}` };
}

function findUrl(o: any): string | null {
  if (!o) return null;
  if (Array.isArray(o)) { for (const x of o) { const u = findUrl(x); if (u) return u; } return null; }
  if (typeof o === 'object') {
    if (typeof o.result_url === 'string' && /^https?:/.test(o.result_url)) return o.result_url;
    for (const k of ['results', 'result', 'outputs', 'output', 'video', 'raw']) { const u = findUrl(o[k]); if (u) return u; }
    if (typeof o.url === 'string' && /\.(mp4|mov|webm)(\?|$)/.test(o.url)) return o.url;
  }
  return null;
}
async function higgsfieldClip(model: string, img: string, prompt: string, dest: string): Promise<{ ok: boolean; why?: string; charged: boolean }> {
  const r = await run('higgsfield', [
    'generate', 'create', model, '--prompt', prompt, '--start-image', img, '--duration', '5',
    '--resolution', HF_RES, '--aspect_ratio', '16:9', '--wait', '--wait-timeout', '7m', '--json',
  ], { timeoutMs: 8 * 60_000 });
  const txt = r.out.trim();
  let parsed: any = null;
  const a = Math.min(...['[', '{'].map((c) => { const i = txt.indexOf(c); return i < 0 ? Infinity : i; }));
  if (Number.isFinite(a)) { try { parsed = JSON.parse(txt.slice(a)); } catch { parsed = null; } }
  const job = Array.isArray(parsed) ? parsed[0] : parsed;
  const charged = !!job?.id; // a created job is billed even if it later fails
  const status = String(job?.status || '');
  const url = findUrl(parsed);
  if (r.code !== 0 || !url || (status && status !== 'completed')) return { ok: false, charged, why: `higgsfield ${model}: ${status || 'failed'} ${tail(r.err || r.out, 200)}` };
  return (await download(url, dest)) ? { ok: true, charged } : { ok: false, charged, why: 'higgsfield: result download failed' };
}

// ───────────────────────────── Epidemic Sound (MCP over HTTP) ─────────────────────────────
async function epidemicKey(): Promise<string> {
  if (process.env.EPIDEMIC_SOUND_API_KEY) return process.env.EPIDEMIC_SOUND_API_KEY;
  const f = join(HOME, '.config/api-key-setup/api-keys.zsh');
  if (!existsSync(f)) return '';
  const sh = (await which('zsh')) ? 'zsh' : 'bash';
  // The key stays in this process's memory; never printed or written.
  const r = await run(sh, ['-c', `source "${f}" >/dev/null 2>&1; printf %s "\${EPIDEMIC_SOUND_API_KEY:-}"`], { timeoutMs: 15_000 });
  return r.out.trim();
}
class Epidemic {
  private sid: string | null = null;
  constructor(private key: string) {}
  private async post(body: unknown): Promise<{ text: string; sid: string | null }> {
    const h: Record<string, string> = { authorization: `Bearer ${this.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (this.sid) h['mcp-session-id'] = this.sid;
    const r = await fetch(ES_URL, { method: 'POST', headers: h, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
    const text = await r.text();
    if (!r.ok && r.status !== 202) throw new Error(`epidemic HTTP ${r.status}`);
    return { text, sid: r.headers.get('mcp-session-id') };
  }
  private *frames(text: string): Generator<any> {
    for (let line of text.split(/\r?\n/)) {
      line = line.trim();
      if (line.startsWith('data:')) line = line.slice(5).trim();
      if (!line || !'{['.includes(line[0])) continue;
      try { yield JSON.parse(line); } catch { /* skip non-JSON frames (empty first SSE frame) */ }
    }
  }
  async init() {
    const r = await this.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kd-promo', version: '1' } } });
    this.sid = r.sid;
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }
  async call(tool: string, args: unknown): Promise<any> {
    if (!this.sid) await this.init();
    const { text } = await this.post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
    for (const f of this.frames(text)) {
      if (f.error) throw new Error(`epidemic ${tool}: ${JSON.stringify(f.error).slice(0, 200)}`);
      const res = f.result || {};
      if (res.isError) throw new Error(`epidemic ${tool}: ${JSON.stringify(res.content || '').slice(0, 200)}`);
      for (const c of res.content || []) if (c.type === 'text') { try { return JSON.parse(c.text); } catch { return c.text; } }
      return res;
    }
    throw new Error(`epidemic ${tool}: empty response`);
  }
}
const unwrap = (o: any) => (o && typeof o === 'object' && 'data' in o ? o.data : o);

async function fetchMusic(es: Epidemic, query: string, outDir: string, seconds: number): Promise<{ title: string; artist: string; id: string; file: string; bpm: number } | null> {
  const queries = [query, 'uplifting corporate technology', 'bright corporate pop'];
  for (const term of queries) {
    const res = unwrap(await es.call('SearchRecordings', {
      query: { term }, filter: { duration: { min: Math.round((seconds + 5) * 1000), max: 240_000 }, vocals: false, bpm: { min: 98, max: 132 } },
      sort: { by: 'RELEVANCE', order: 'DESCENDING' }, first: 8,
    }));
    const nodes: any[] = res?.recordings?.nodes || res?.nodes || [];
    for (const n of nodes) {
      const rec = n.recording || n;
      if (!rec?.id) continue;
      const dl = unwrap(await es.call('DownloadRecording', { id: rec.id, options: { fileType: 'MP3', stemType: 'FULL' } }));
      const url = dl?.recording?.download?.assetUrl || dl?.assetUrl || dl?.downloadRecording?.assetUrl || findDeep(dl, 'assetUrl');
      if (!url) continue;
      const file = join(outDir, `music-${rec.id.slice(0, 8)}.mp3`);
      if (!(await download(url, file))) continue; // signed URL is used once and dropped
      const artist = (rec.credits || []).find((c: any) => c.role === 'MAIN_ARTIST')?.artist?.name || rec.credits?.[0]?.artist?.name || 'Epidemic Sound';
      return { title: rec.title, artist, id: rec.id, file, bpm: rec.bpm || 0 };
    }
  }
  return null;
}
function findDeep(o: any, k: string): any {
  if (!o || typeof o !== 'object') return undefined;
  if (k in o) return o[k];
  for (const v of Object.values(o)) { const r = findDeep(v, k); if (r !== undefined) return r; }
  return undefined;
}

async function koreanVoiceover(es: Epidemic, text: string, dest: string): Promise<{ file: string | null; why?: string }> {
  const lv = unwrap(await es.call('ListVoices', { offset: 0, limit: 100 }));
  const voices: any[] = findDeep(lv, 'nodes') || findDeep(lv, 'items') || [];
  const v = voices.find((x) => /^ko/i.test(x.languageCode || '') || (x.languages || []).some((l: string) => /^ko|korean/i.test(l)));
  if (!v) return { file: null, why: 'voiceover: no Korean voice in Epidemic GenerateVoiceover (ListVoices) — skipped' };
  const g = unwrap(await es.call('GenerateVoiceover', { input: { voiceId: v.id, text, languageCode: 'ko', speed: 0 } }));
  const id = findDeep(g, 'id');
  if (!id) return { file: null, why: 'voiceover: generation did not return an id' };
  for (let i = 0; i < 30; i++) {
    const p = unwrap(await es.call('PollVoiceoverGenerationStatus', { id }));
    const s = findDeep(p, 'status');
    if (s === 'DONE') break;
    if (s === 'FAILED') return { file: null, why: `voiceover: failed ${findDeep(p, 'failedReason') || ''}` };
    await sleep(2000);
  }
  const d = unwrap(await es.call('DownloadVoiceover', { input: { id } }));
  const url = findDeep(d, 'assetUrl');
  if (!url || !(await download(url, dest))) return { file: null, why: 'voiceover: download failed' };
  return { file: dest };
}

// ───────────────────────────── typography ─────────────────────────────
interface Fonts { boldFile?: string; regFile?: string; family: string }
function findKoreanFonts(): Fonts {
  const cand = (names: string[]) => names.map((n) => [join(HOME, 'Library/Fonts', n), join('/Library/Fonts', n), join('/usr/share/fonts/opentype/noto', n), join('/usr/share/fonts/truetype/noto', n)]).flat().find((p) => existsSync(p));
  const boldFile = cand(['NotoSansKR-Bold.otf', 'NotoSansCJKkr-Bold.otf', 'NotoSansKR-Bold.ttf', 'NotoSansCJK-Bold.ttc', 'Pretendard-Bold.otf']);
  const regFile = cand(['NotoSansKR-Medium.otf', 'NotoSansCJKkr-Medium.otf', 'NotoSansKR-Regular.otf', 'NotoSansCJKkr-Regular.otf', 'Pretendard-Medium.otf']) || boldFile;
  return { boldFile, regFile, family: 'KRDisplay' };
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface SceneSpec { id: string; start: number; dur: number; html: string; exit: boolean }
function scenes(sb: Storyboard, b: PromoBrief): SceneSpec[] {
  const s = (i: number) => i * SCENE_SEC;
  return [
    { id: 's1', start: s(0) + 0.3, dur: SCENE_SEC - 0.35, exit: true, html: `
      <div class="lower">
        <div class="eyebrow a">${esc(b.eventEn)}</div>
        <div class="title xl a">${esc(sb.hook)}</div>
        <div class="sub a">${esc(sb.hookSub)}</div>
      </div>` },
    { id: 's2', start: s(1) + 0.2, dur: SCENE_SEC - 0.25, exit: true, html: `
      <div class="lower">
        <div class="eyebrow a">${esc(sb.brandLine)}</div>
        <div class="title xl a"><span class="q">“</span>${esc(sb.key)}<span class="q">”</span></div>
        ${sb.keySub ? `<div class="sub a">${esc(sb.keySub)}</div>` : ''}
      </div>` },
    { id: 's3', start: s(2) + 0.2, dur: SCENE_SEC - 0.25, exit: true, html: `
      <div class="lower">
        <div class="eyebrow a">${esc(sb.subsTitle)}</div>
        ${sb.subs.map((x, i) => `<div class="item a"><span class="num">0${i + 1}</span>${esc(x)}</div>`).join('')}
      </div>` },
    { id: 's4', start: s(3) + 0.2, dur: SCENE_SEC - 0.25, exit: true, html: `
      <div class="info">
        <div class="eyebrow a">${esc(sb.infoTitle)}</div>
        <div class="title l a">${esc(b.dates)}</div>
        <div class="sub a">${esc(b.venue)}</div>
        <div class="badge a">BOOTH <b>${esc(b.booth)}</b></div>
      </div>` },
    { id: 's5', start: s(4), dur: SCENE_SEC, exit: false, html: `
      <div class="panel a0"></div>
      <div class="end">
        <div class="mark a">${esc(b.clientEn)}</div>
        <div class="client a">${esc(b.client)}</div>
        <div class="rule a"></div>
        <div class="title l a">${esc(sb.cta)}</div>
        ${sb.ctaSub ? `<div class="sub a">${esc(sb.ctaSub)}</div>` : ''}
        <div class="meta a">${esc(b.event)} · ${esc(b.dates)} · ${esc(b.venue)} ${esc(b.booth)}</div>
      </div>` },
  ];
}

function css(sb: Storyboard, fonts: Fonts, fontBase: string): string {
  const face = (file: string | undefined, w: number) => file
    ? `@font-face{font-family:'${fonts.family}';src:url('${fontBase}${basename(file)}');font-weight:${w};}`
    : `@font-face{font-family:'${fonts.family}';src:local('Apple SD Gothic Neo'),local('AppleSDGothicNeo-Bold'),local('Noto Sans KR');font-weight:${w};}`;
  const { primary, accent, ink } = sb.palette;
  return `${face(fonts.regFile, 500)}${face(fonts.boldFile, 800)}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{width:${W}px;height:${H}px;overflow:hidden;background:transparent}
  .scene{position:absolute;inset:0;font-family:'${fonts.family}',sans-serif;color:${ink};}
  .grad{position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.62) 0%,rgba(0,0,0,.28) 45%,rgba(0,0,0,0) 70%),linear-gradient(0deg,rgba(0,0,0,.45) 0%,rgba(0,0,0,0) 45%)}
  .lower{position:absolute;left:150px;bottom:150px;width:1300px}
  .info{position:absolute;left:150px;bottom:150px;width:1300px}
  .eyebrow{font-weight:800;font-size:30px;letter-spacing:.08em;color:${accent};margin-bottom:22px;text-transform:uppercase}
  .title{font-weight:800;line-height:1.12;letter-spacing:-.02em;text-shadow:0 4px 30px rgba(0,0,0,.35)}
  .xl{font-size:104px}.l{font-size:80px}
  .q{color:${accent}}
  .sub{font-weight:500;font-size:40px;margin-top:24px;opacity:.94}
  .item{font-weight:800;font-size:62px;line-height:1.25;margin-top:14px;display:flex;align-items:baseline;gap:28px}
  .num{font-size:34px;color:${accent};letter-spacing:.06em}
  .badge{display:inline-block;margin-top:34px;padding:16px 34px;border-radius:999px;background:${accent};color:${primary};font-weight:800;font-size:40px;letter-spacing:.06em}
  .badge b{font-weight:800;margin-left:10px}
  .panel{position:absolute;inset:0;background:radial-gradient(120% 90% at 50% 40%,${primary}cc 0%,${primary}f2 70%)}
  .end{position:absolute;left:0;right:0;top:0;bottom:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
  .mark{font-weight:800;font-size:92px;letter-spacing:.02em}
  .client{font-weight:500;font-size:36px;margin-top:10px;opacity:.85;letter-spacing:.2em}
  .rule{width:120px;height:6px;border-radius:3px;background:${accent};margin:46px 0 40px}
  .end .title{font-size:72px}
  .meta{font-weight:500;font-size:30px;margin-top:40px;opacity:.85}
  .bug{position:absolute;left:150px;top:96px;font-weight:800;font-size:30px;letter-spacing:.08em}
  .bug2{position:absolute;right:150px;top:96px;font-weight:500;font-size:26px;letter-spacing:.06em;opacity:.9}
  `;
}

function hyperframesIndex(sb: Storyboard, b: PromoBrief, fonts: Fonts): string {
  const sc = scenes(sb, b);
  const tweens: string[] = [];
  for (const s of sc) {
    tweens.push(`tl.fromTo('#${s.id} .a',{opacity:0,y:46},{opacity:1,y:0,duration:0.7,ease:'power3.out',stagger:0.14},${(s.start + 0.05).toFixed(2)});`);
    if (s.id === 's5') tweens.push(`tl.fromTo('#s5 .a0',{opacity:0},{opacity:1,duration:0.6,ease:'power2.out'},${s.start.toFixed(2)});`);
    if (s.exit) tweens.push(`tl.to('#${s.id} .a',{opacity:0,y:-18,duration:0.3,ease:'power2.in',stagger:0.04},${(s.start + s.dur - 0.42).toFixed(2)});`);
  }
  tweens.push(`tl.fromTo('#grad .g',{opacity:0},{opacity:1,duration:0.6},0);`);
  tweens.push(`tl.fromTo('#bug .b',{opacity:0},{opacity:1,duration:0.6},0.2);`);
  tweens.push(`tl.to('#bug .b',{opacity:0,duration:0.4},${(4 * SCENE_SEC - 0.5).toFixed(2)});`);
  const bugEnd = 4 * SCENE_SEC;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>${css(sb, fonts, 'assets/fonts/')}
#root{position:absolute;inset:0;background:transparent}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${TOTAL}" data-width="${W}" data-height="${H}">
  <div id="grad" class="clip scene" data-start="0" data-duration="${bugEnd}" data-track-index="0" data-layout-ignore><div class="grad g"></div></div>
  <div id="bug" class="clip scene" data-start="0" data-duration="${bugEnd}" data-track-index="1"><div class="bug b">${esc(b.clientEn)}</div><div class="bug2 b">${esc(b.eventEn)}</div></div>
${sc.map((s, i) => `  <div id="${s.id}" class="clip scene" data-start="${s.start.toFixed(2)}" data-duration="${s.dur.toFixed(2)}" data-track-index="${i + 2}" data-layout-allow-overlap>${s.html}</div>`).join('\n')}
</div>
<script>
const tl = gsap.timeline({ paused: true });
${tweens.join('\n')}
window.__timelines["main"] = tl;
tl.seek(0);
</script>
</body>
</html>`;
}

/** Fallback card for headless Chrome: one scene at its end state, transparent background. */
function staticCard(sb: Storyboard, b: PromoBrief, fonts: Fonts, s: SceneSpec, fontBase: string, withGrad: boolean): string {
  return `<!doctype html><html lang="ko"><head><meta charset="UTF-8"><style>${css(sb, fonts, fontBase)}</style></head><body>
${withGrad ? '<div class="scene"><div class="grad"></div></div>' : ''}
${s.id !== 's5' ? `<div class="scene"><div class="bug">${esc(b.clientEn)}</div><div class="bug2">${esc(b.eventEn)}</div></div>` : ''}
<div class="scene">${s.html}</div></body></html>`;
}

async function chromeBin(): Promise<string | null> {
  for (const p of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  return null;
}

// ───────────────────────────── main ─────────────────────────────
export async function makePromo(input: PromoInput): Promise<PromoResult> {
  const t0 = Date.now();
  const outDir = resolve(input.outDir);
  const work = join(outDir, 'work');
  mkdirSync(work, { recursive: true });
  const needs: string[] = [];
  const emit = (e: PromoEvent) => { try { input.emit?.(e); } catch { /* observer errors never break the run */ } };
  const need = (n: string) => { needs.push(n); emit({ kind: 'need', note: n }); };
  const progress = (note: string) => emit({ kind: 'progress', note: `[${((Date.now() - t0) / 1000).toFixed(0)}s] ${note}` });
  const result: PromoResult = { ok: false, clips: [], music: null, voiceover: null, creditsUsed: 0, needs, seconds: 0 };
  const b = input.brief;
  const images = [input.boothImage, ...(input.extraImages || [])].map((p) => resolve(p)).filter((p) => {
    if (existsSync(p)) return true;
    need(`image missing: ${p}`);
    return false;
  });
  const done = () => { result.seconds = Math.round((Date.now() - t0) / 100) / 10; return result; };
  if (!(await which('ffmpeg')) || !(await which('ffprobe'))) { need('ffmpeg/ffprobe: not installed — cannot build any MP4'); return done(); }
  if (!images.length) { need('no usable booth image'); return done(); }
  const maxClips = Math.max(0, Math.min(3, input.maxClips ?? 3));
  const dry = !!input.dryRun;

  // 1. storyboard (brain) — in parallel with the Higgsfield + Epidemic readiness probes
  progress('storyboard: asking the Promo-video Elan');
  const hfP: Promise<HfState> = dry ? Promise.resolve({ ok: false, why: 'dry-run' }) : higgsfieldReady();
  const esKeyP = dry ? Promise.resolve('') : epidemicKey();
  let raw: any = null;
  try {
    const txt = await Promise.race([input.brain(storyboardPrompt(b, images.length, Math.max(1, maxClips))), sleep(Number(process.env.KD_PROMO_BRAIN_SEC ?? 240) * 1000).then(() => { throw new Error(`timeout ${process.env.KD_PROMO_BRAIN_SEC ?? 240}s`); })]);
    raw = parseJsonObject(String(txt));
    if (!raw) need('brain: storyboard was not valid JSON — copy taken from the brief');
  } catch (e) { need(`brain: ${String((e as Error).message || e).slice(0, 120)} — copy taken from the brief`); }
  const sb = normalizeStoryboard(raw, b, images.length, Math.max(1, maxClips));
  const sbPath = join(outDir, 'storyboard.json');
  writeFileSync(sbPath, JSON.stringify({ brief: b, durationSec: TOTAL, scenes: scenes(sb, b).map((s) => ({ id: s.id, start: s.start, dur: s.dur })), storyboard: sb }, null, 2));
  result.storyboard = sbPath;
  emit({ kind: 'artifact', note: `storyboard (${sb.source})`, path: sbPath });

  // 2. three parallel lanes: shots · music(+vo) · typography
  const shotsLane = (async (): Promise<string[]> => {
    const hf = await hfP;
    if (!dry && !hf.ok) need(hf.why || 'higgsfield: unavailable');
    const n = hf.ok ? Math.min(maxClips, Math.floor(HF_BUDGET / (hf.cost || 99))) : 0;
    const segs: string[] = [];
    const clipSlots: string[] = [];
    if (hf.ok) progress(`shots: ${n} × ${hf.model} (${hf.cost} credits each)`);
    const jobs = sb.shots.slice(0, 3).map(async (shot, i) => {
      const seg = join(work, `seg${i + 1}.mp4`);
      if (i < n && hf.ok) {
        const rawClip = join(outDir, `clip${i + 1}-${hf.model}.mp4`);
        const r = await higgsfieldClip(hf.model!, images[shot.image] || images[0], shot.prompt, rawClip);
        if (r.charged) { result.creditsUsed += hf.cost!; emit({ kind: 'credits', note: `higgsfield ${hf.model} clip ${i + 1}`, credits: hf.cost }); }
        if (r.ok && (await normalizeClip(rawClip, seg))) {
          clipSlots[i] = rawClip;
          emit({ kind: 'artifact', note: `clip ${i + 1}: ${shot.title}`, path: rawClip });
          return seg;
        }
        need(r.why || `clip ${i + 1}: normalize failed — Ken Burns still used`);
      }
      if (await kenBurns(images[shot.image] || images[0], seg, i)) return seg;
      need(`shot ${i + 1}: Ken Burns failed`);
      return '';
    });
    segs.push(...(await Promise.all(jobs)));
    result.clips = clipSlots.filter(Boolean);
    // scene 4: slow push on the 2nd image (or the booth) · scene 5: blurred dark end-card ground
    const s4 = join(work, 'seg4.mp4'), s5 = join(work, 'seg5.mp4');
    const [k4, k5] = await Promise.all([kenBurns(images[1] || images[0], s4, 3), kenBurns(images[0], s5, 0, { blurDark: true })]);
    segs.push(k4 ? s4 : '', k5 ? s5 : '');
    progress('shots: done');
    return segs;
  })();

  const audioLane = (async (): Promise<string | null> => {
    if (dry) { need('music: dry-run — silent bed'); return null; }
    const key = await esKeyP;
    if (!key) { need('epidemic-sound: EPIDEMIC_SOUND_API_KEY not found — silent bed'); return null; }
    const es = new Epidemic(key);
    let bed: string | null = null;
    try {
      progress(`music: searching «${sb.musicQuery}»`);
      const m = await fetchMusic(es, sb.musicQuery, outDir, TOTAL);
      if (!m) need('music: no Epidemic track found/downloaded — silent bed');
      else {
        result.music = { title: m.title, artist: m.artist, id: m.id, file: m.file };
        emit({ kind: 'artifact', note: `music: ${m.title} — ${m.artist} (${m.bpm} BPM)`, path: m.file });
        bed = join(work, 'music-bed.m4a');
        const r = await ffmpeg(['-i', m.file, '-t', String(TOTAL), '-af', `afade=t=in:d=0.25,afade=t=out:st=${TOTAL - 2.5}:d=2.5,loudnorm=I=-16:TP=-1.5:LRA=11`, '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', bed]);
        if (r.code !== 0) { need(`music: trim failed ${tail(r.err, 120)}`); bed = null; }
      }
    } catch (e) { need(`music: ${String((e as Error).message).slice(0, 140)} — silent bed`); }
    if (input.voiceover) {
      try {
        const v = await koreanVoiceover(es, [sb.hook, sb.key, ...sb.subs, sb.cta].join('. '), join(outDir, 'voiceover.mp3'));
        if (v.file) { result.voiceover = v.file; emit({ kind: 'artifact', note: 'voiceover (ko)', path: v.file }); } else need(v.why || 'voiceover: skipped');
      } catch (e) { need(`voiceover: ${String((e as Error).message).slice(0, 140)}`); }
    }
    return bed;
  })();

  const fonts = findKoreanFonts();
  if (!fonts.boldFile) need('font: no Noto Sans KR file found — using system Apple SD Gothic Neo by name');
  const typoLane = (async (): Promise<{ kind: 'mov'; file: string } | { kind: 'cards'; files: { file: string; start: number; dur: number; exit: boolean }[] } | null> => {
    // 2a. HyperFrames → transparent ProRes 4444 overlay
    const proj = join(work, 'hf');
    rmSync(proj, { recursive: true, force: true });
    mkdirSync(join(proj, 'assets/fonts'), { recursive: true });
    for (const f of [fonts.boldFile, fonts.regFile]) if (f) copyFileSync(f, join(proj, 'assets/fonts', basename(f)));
    writeFileSync(join(proj, 'index.html'), hyperframesIndex(sb, b, fonts));
    writeFileSync(join(proj, 'hyperframes.json'), JSON.stringify({ paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' }, media: { autoProxy: true } }, null, 2));
    writeFileSync(join(proj, 'meta.json'), JSON.stringify({ id: 'kd-promo-typo', name: 'kd-promo-typo' }));
    if (await which('npx')) {
      progress('typography: HyperFrames render (transparent overlay)');
      const mov = join(work, 'typo.mov');
      const r = await run('npx', ['-y', HYPERFRAMES, 'render', proj, '--format', 'mov', '--output', mov, '--quality', 'draft', '--workers', process.env.PROMO_HF_WORKERS || '4', '--quiet'], { cwd: proj, timeoutMs: 6 * 60_000, env: { ...CHILD_ENV, HYPERFRAMES_SKIP_SKILLS: '1', HF_TELEMETRY: 'off' } });
      if (r.code === 0 && existsSync(mov) && (await probeDuration(mov)) >= TOTAL - 0.5) { progress('typography: HyperFrames done'); return { kind: 'mov', file: mov }; }
      need(`hyperframes: render failed (${r.timedOut ? 'timeout' : `rc=${r.code}`}) ${tail(r.err || r.out, 160)} — Chrome card fallback`);
    } else need('hyperframes: npx not installed — Chrome card fallback');
    // 2b. fallback: headless Chrome stills of each scene, faded in/out by ffmpeg
    const chrome = await chromeBin();
    if (!chrome) { need('typography: no HyperFrames and no Chrome — video has no on-screen copy'); return null; }
    const fontDir = join(work, 'cards');
    mkdirSync(fontDir, { recursive: true });
    for (const f of [fonts.boldFile, fonts.regFile]) if (f) copyFileSync(f, join(fontDir, basename(f)));
    const files: { file: string; start: number; dur: number; exit: boolean }[] = [];
    for (const s of scenes(sb, b)) {
      const html = join(fontDir, `${s.id}.html`), png = join(fontDir, `${s.id}.png`);
      writeFileSync(html, staticCard(sb, b, fonts, s, '', s.id !== 's5'));
      const r = await run(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${W},${H}`, '--default-background-color=00000000', `--screenshot=${png}`, `file://${html}`], { timeoutMs: 60_000 });
      if (r.code === 0 && existsSync(png)) files.push({ file: png, start: s.start, dur: s.dur, exit: s.exit });
    }
    if (!files.length) { need('typography: Chrome card fallback failed — no on-screen copy'); return null; }
    need('typography: HyperFrames fallback → static Chrome cards with ffmpeg fades');
    return { kind: 'cards', files };
  })();

  const [segs, bed, typo] = await Promise.all([shotsLane, audioLane, typoLane]);

  // 3. background reel (5 × 5 s)
  progress('compose: background reel');
  const okSegs = segs.filter(Boolean);
  if (okSegs.length !== SCENES) need(`compose: only ${okSegs.length}/${SCENES} background segments`);
  if (!okSegs.length) return done();
  const list = join(work, 'concat.txt');
  writeFileSync(list, okSegs.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
  const bg = join(work, 'bg.mp4');
  let r = await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', bg]);
  if (r.code !== 0) { need(`compose: concat failed ${tail(r.err, 160)}`); return done(); }

  // 4. composite typography + audio
  const voPath = result.voiceover;
  const mp4 = join(outDir, 'promo-16x9.mp4');
  const args: string[] = ['-i', bg];
  let vf = '';
  let idx = 1;
  if (typo?.kind === 'mov') { args.push('-i', typo.file); vf = `[0:v][1:v]overlay=0:0:format=auto,format=yuv420p[v]`; idx = 2; }
  else if (typo?.kind === 'cards') {
    const chains: string[] = [];
    let last = '0:v';
    typo.files.forEach((c, i) => {
      args.push('-loop', '1', '-t', String(TOTAL), '-framerate', String(FPS), '-i', c.file);
      const n = i + 1;
      const fades = `fade=t=in:st=${c.start.toFixed(2)}:d=0.5:alpha=1${c.exit ? `,fade=t=out:st=${(c.start + c.dur - 0.4).toFixed(2)}:d=0.35:alpha=1` : ''}`;
      chains.push(`[${n}:v]format=rgba,${fades}[c${n}]`, `[${last}][c${n}]overlay=0:0:shortest=1[o${n}]`);
      last = `o${n}`;
    });
    vf = `${chains.join(';')};[${last}]format=yuv420p[v]`;
    idx = typo.files.length + 1;
  } else vf = '[0:v]format=yuv420p[v]';
  let aMap: string;
  if (bed && voPath) {
    args.push('-i', bed, '-i', voPath);
    vf += `;[${idx + 1}:a]adelay=500|500,volume=1.6[vo];[${idx}:a][vo]sidechaincompress=threshold=0.05:ratio=6[duck];[duck][vo]amix=inputs=2:duration=first:normalize=0[a]`;
    aMap = '[a]';
  } else if (bed) { args.push('-i', bed); aMap = `${idx}:a`; }
  else { args.push('-f', 'lavfi', '-t', String(TOTAL), '-i', 'anullsrc=r=48000:cl=stereo'); aMap = `${idx}:a`; }
  progress('compose: overlay + audio mux');
  r = await ffmpeg([...args, '-filter_complex', vf, '-map', '[v]', '-map', aMap, '-t', String(TOTAL), '-r', String(FPS),
    ...venc(14), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', mp4], 300_000);
  if (r.code !== 0 && VT) { // hardware encoder refused → software
    r = await ffmpeg([...args, '-filter_complex', vf, '-map', '[v]', '-map', aMap, '-t', String(TOTAL), '-r', String(FPS),
      ...venc(14, true), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', mp4], 300_000);
  }
  if (typo?.kind === 'mov' && r.code === 0) rmSync(typo.file, { force: true }); // ~600 MB ProRes intermediate
  if (r.code !== 0 || !existsSync(mp4)) {
    need(`compose: final mux failed ${tail(r.err, 200)}`);
    // last resort: background reel alone (still an MP4)
    r = await ffmpeg(['-i', bg, '-c', 'copy', '-movflags', '+faststart', mp4]);
    if (r.code !== 0) return done();
  }
  result.mp4 = mp4;
  result.ok = true;
  emit({ kind: 'artifact', note: `promo 16:9 (${(await probeDuration(mp4)).toFixed(1)} s)`, path: mp4 });

  // 5. poster + vertical cut (re-layout of the same master, no extra generation)
  const poster = join(outDir, 'poster.png');
  r = await ffmpeg(['-ss', String(SCENE_SEC + 2.6), '-i', mp4, '-frames:v', '1', poster]);
  if (r.code === 0) { result.poster = poster; emit({ kind: 'artifact', note: 'poster', path: poster }); }
  if (input.vertical !== false) {
    progress('vertical: 9:16 social cut');
    const v = join(outDir, 'promo-9x16.mp4');
    // blurred fill comes from the text-free background reel, the sharp centre band from the finished master
    r = await ffmpeg(['-i', mp4, '-i', bg, '-filter_complex',
      `[1:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=40,eq=brightness=-0.1[g];[0:v]scale=1080:-2:flags=lanczos[f];[g][f]overlay=0:(H-h)/2:shortest=1,format=yuv420p[v]`,
      '-map', '[v]', '-map', '0:a?', ...venc(10), '-c:a', 'copy', '-movflags', '+faststart', v], 300_000);
    if (r.code === 0) { result.mp4Vertical = v; emit({ kind: 'artifact', note: 'promo 9:16', path: v }); } else need(`vertical: failed ${tail(r.err, 120)}`);
  }
  progress('done');
  return done();
}

// ───────────────────────────── CLI selftest ─────────────────────────────
export const SAMPLE_BRIEF: PromoBrief = {
  client: '누리온 홈테크', clientEn: 'NURION HomeTech',
  event: '2027 스마트홈 리빙페어', eventEn: 'Smart Home Living Fair 2027',
  dates: '2027.03.17(수) – 03.20(토)', venue: '가람컨벤션센터 제2전시홀', booth: 'C-12',
  keyMessage: '집이 먼저 알아채는 살림',
  subMessages: ['AI 공기·조명·에너지 케어를 한 번에', '부스에서 직접 체험하는 하루 루틴'],
  cta: '사전등록하고 웰컴 키트 받으세요', tone: 'bright, warm, premium home-tech',
};

/** The selftest Elan's brain = the Elanous brain layer (src/llm.ts streamLLM → ACP-native subscriptions: `claude:<model>` over
 *  Claude Code ACP, then `agy:<model>` over Antigravity ACP) — never a prompt-mode CLI (ratchet llm-cli-direct · #42357).
 *  A route that is blocked (subscription limit) or answers nothing moves to the next one; all blocked = an error. */
export const PROMO_BRAINS: readonly string[] = [process.env.KD_CLAUDE_MODEL ?? 'claude:claude-sonnet-5', process.env.KD_GEMINI_MODEL ?? 'agy:gemini-4-neon-high'];
type StreamLLM = (messages: Array<{ role: 'user'; content: string }>, onChunk: (delta: string, full: string) => void, opts: { model: string; usageSite: string }) => Promise<string>;
export async function elanousBrain(prompt: string, deps: { streamLLM?: StreamLLM; models?: readonly string[] } = {}): Promise<string> {
  const stream = deps.streamLLM ?? ((await import('../../src/llm.js')).streamLLM as unknown as StreamLLM);
  const tried: string[] = [];
  for (const model of deps.models ?? PROMO_BRAINS) {
    try {
      const text = await stream([{ role: 'user', content: prompt }], () => {}, { model, usageSite: 'kd-event-prep:promo-selftest' });
      if (!text.trim() || text.includes('[LLM PROVIDER BLOCKED]')) throw new Error(text.trim() ? 'provider blocked' : 'empty answer');
      return text;
    } catch (e) { tried.push(`${model}: ${String((e as Error).message || e).slice(0, 120)}`); }
  }
  throw new Error(`no brain answered (${tried.join(' · ')})`);
}

if (import.meta.main) {
  const a = process.argv.slice(2);
  const get = (k: string) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const outDir = get('--selftest');
  const image = get('--image');
  if (!outDir || !image) {
    console.error('usage: bun promo.ts --selftest <outDir> [--dry-run] --image <png> [--extra <png>]... [--no-vertical] [--voiceover] [--max-clips N]');
    process.exit(2);
  }
  const extras = a.flatMap((x, i) => (x === '--extra' && a[i + 1] ? [a[i + 1]] : []));
  const res = await makePromo({
    outDir, boothImage: image, extraImages: extras, brief: SAMPLE_BRIEF, brain: (p: string) => elanousBrain(p),
    dryRun: a.includes('--dry-run'), vertical: !a.includes('--no-vertical'), voiceover: a.includes('--voiceover'),
    maxClips: get('--max-clips') ? Number(get('--max-clips')) : undefined,
    emit: (e) => console.error(`[promo] ${e.kind}: ${e.note}${e.path ? ` → ${e.path}` : ''}${e.credits != null ? ` (${e.credits} cr)` : ''}`),
  });
  writeFileSync(join(resolve(outDir), 'result.json'), JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
