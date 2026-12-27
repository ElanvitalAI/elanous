// DESKTOP-SHELL-1 scene 7 (내부 문서 `DESKTOP-APP` §5 1주) — keyboard, paste and mouse → PTY bytes.
//
// Keys go through libghostty's own key encoder (`ghostty_key_encoder_*`), synced from the terminal on
// every key, so cursor-key application mode (DECCKM), keypad mode and the kitty keyboard flags the
// running program asked for are honoured exactly as the native Ghostty app does. Plain text (including
// IME composition results) is sent as typed — the browser already resolved layout and composition.
// Mouse reports use the SGR (1006) or X10 format the program enabled.

import type { GhosttyTerminalCore } from './core';

/** The KeyboardEvent fields the encoder reads (a plain object satisfies it in tests). */
export interface KeyInput {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

/** KeyboardEvent.code → GhosttyKey member name, for codes whose name differs from the W3C one. */
const CODE_ALIASES: Readonly<Record<string, string>> = {
  Backquote: 'BACKQUOTE', Backslash: 'BACKSLASH', BracketLeft: 'BRACKET_LEFT', BracketRight: 'BRACKET_RIGHT',
  Comma: 'COMMA', Equal: 'EQUAL', Minus: 'MINUS', Period: 'PERIOD', Quote: 'QUOTE', Semicolon: 'SEMICOLON',
  Slash: 'SLASH', Enter: 'ENTER', Tab: 'TAB', Space: 'SPACE', Escape: 'ESCAPE', Delete: 'DELETE', Insert: 'INSERT',
  Home: 'HOME', End: 'END', PageUp: 'PAGE_UP', PageDown: 'PAGE_DOWN', ArrowUp: 'ARROW_UP', ArrowDown: 'ARROW_DOWN',
  ArrowLeft: 'ARROW_LEFT', ArrowRight: 'ARROW_RIGHT', NumpadEnter: 'NUMPAD_ENTER', NumpadAdd: 'NUMPAD_ADD',
  NumpadSubtract: 'NUMPAD_SUBTRACT', NumpadMultiply: 'NUMPAD_MULTIPLY', NumpadDivide: 'NUMPAD_DIVIDE',
  NumpadDecimal: 'NUMPAD_DECIMAL', NumpadEqual: 'NUMPAD_EQUAL',
};

/** W3C KeyboardEvent.code → GhosttyKey member name (null for codes the encoder has no key for). */
export function ghosttyKeyName(code: string): string | null {
  if (CODE_ALIASES[code]) return CODE_ALIASES[code]!;
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1]!;
  m = /^Digit([0-9])$/.exec(code);
  if (m) return `DIGIT_${m[1]}`;
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return `NUMPAD_${m[1]}`;
  m = /^F([0-9]{1,2})$/.exec(code);
  if (m) return `F${m[1]}`;
  return null;
}

// libghostty-vt key/event.h GhosttyMods bits.
const MOD_SHIFT = 1 << 0;
const MOD_CTRL = 1 << 1;
const MOD_ALT = 1 << 2;
const MOD_SUPER = 1 << 3;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One key encoder per terminal (its scratch memory lives in the WASM heap). */
export class GhosttyKeyEncoder {
  private readonly core: GhosttyTerminalCore;
  private encoderSlot = 0;
  private eventSlot = 0;
  private encoder = 0;
  private event = 0;
  private buffer = 0;
  private outLen = 0;
  private utf8 = 0;
  private disposed = false;

  constructor(core: GhosttyTerminalCore) {
    this.core = core;
    const rt = core.runtime;
    try {
      this.encoderSlot = rt.allocOpaque();
      this.check(rt.call('ghostty_key_encoder_new', 0, this.encoderSlot));
      this.encoder = rt.view().getUint32(this.encoderSlot, true);
      this.eventSlot = rt.allocOpaque();
      this.check(rt.call('ghostty_key_event_new', 0, this.eventSlot));
      this.event = rt.view().getUint32(this.eventSlot, true);
      this.buffer = rt.alloc(128);
      this.outLen = rt.alloc(8);
      this.utf8 = rt.alloc(32);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /**
   * Bytes for a key press, or null when the key is text the caller sends as typed (or no key at all).
   * Backspace is DEL (0x7f) like xterm/Ghostty defaults; Ctrl+Backspace is BS (0x08).
   */
  encode(input: KeyInput): string | null {
    if (this.disposed) return null;
    if (input.key === 'Backspace' || input.code === 'Backspace') return input.ctrlKey ? '\x08' : input.altKey ? '\x1b\x7f' : '\x7f';
    const printable = [...input.key].length === 1;
    // Unmodified (or shift-only) printable text is sent by the input/composition path, not here.
    if (printable && !input.ctrlKey && !input.altKey && !input.metaKey) return null;
    const name = ghosttyKeyName(input.code);
    if (!name) return printable && input.ctrlKey ? ctrlFallback(input.key) : null;
    const rt = this.core.runtime;
    let key: number;
    try { key = rt.enumValue('GhosttyKey', name); } catch { return null; }
    const mods = (input.shiftKey ? MOD_SHIFT : 0) | (input.ctrlKey ? MOD_CTRL : 0) | (input.altKey ? MOD_ALT : 0) | (input.metaKey ? MOD_SUPER : 0);
    rt.call('ghostty_key_encoder_set_from_terminal', this.encoder, this.core.handle);
    rt.call('ghostty_key_event_set_action', this.event, rt.enumValue('GhosttyKeyAction', 'PRESS'));
    rt.call('ghostty_key_event_set_key', this.event, key);
    rt.call('ghostty_key_event_set_mods', this.event, mods);
    rt.call('ghostty_key_event_set_consumed_mods', this.event, 0);
    const text = printable ? encoder.encode(input.key).subarray(0, 32) : new Uint8Array(0);
    rt.bytes(this.utf8, 32).fill(0);
    rt.bytes(this.utf8, text.length).set(text);
    rt.call('ghostty_key_event_set_utf8', this.event, this.utf8, text.length);
    rt.call('ghostty_key_event_set_unshifted_codepoint', this.event, printable ? input.key.toLowerCase().codePointAt(0)! : 0);
    rt.view().setUint32(this.outLen, 0, true);
    const result = rt.call('ghostty_key_encoder_encode', this.encoder, this.event, this.buffer, 128, this.outLen);
    const length = Number(result) === rt.enumValue('GhosttyResult', 'SUCCESS') ? rt.view().getUint32(this.outLen, true) : 0;
    if (length > 0) return decoder.decode(rt.bytes(this.buffer, Math.min(length, 128)));
    return printable && input.ctrlKey ? ctrlFallback(input.key) : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const rt = this.core.runtime;
    if (this.event) rt.call('ghostty_key_event_free', this.event);
    if (this.encoder) rt.call('ghostty_key_encoder_free', this.encoder);
    rt.freeOpaque(this.eventSlot);
    rt.freeOpaque(this.encoderSlot);
    rt.free(this.buffer, 128);
    rt.free(this.outLen, 8);
    rt.free(this.utf8, 32);
  }

  private check(result: number | bigint): void {
    if (Number(result) !== this.core.runtime.enumValue('GhosttyResult', 'SUCCESS')) throw new Error(`libghostty-vt key encoder failed with result ${String(result)}`);
  }
}

function ctrlFallback(key: string): string | null {
  const c = key.toLowerCase().charCodeAt(0);
  if (c >= 97 && c <= 122) return String.fromCharCode(c - 96);
  return null;
}

/** The KeyboardEvent fields the IME routing reads. */
export interface ImeKeyInput {
  readonly key: string;
  readonly keyCode: number;
  readonly isComposing: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

/** Keys that are never composition input: they end a composition and then act as themselves. */
const IME_PASS_KEYS = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'HangulMode', 'HanjaMode', 'Hangul', 'Hanja', 'KanaMode', 'Process']);
const MODIFIER_CODES = new Set([16, 17, 18, 20, 21, 25, 91, 92, 93, 224]);

/**
 * What a keydown means for the IME (Korean 2-set and every other composition IME):
 *   'ime'             — the IME owns it (keyCode 229, a modifier, Backspace/jamo while composing): send nothing
 *   'commit-then-key' — a real key while composing (Firefox order, keydown before compositionend): send the
 *                       composed text now, then the key; the later compositionend must not resend it
 *   'key'             — an ordinary key for the key encoder. Safari fires compositionend first and then the
 *                       key that ended it with keyCode 229 and isComposing=false; Enter, Tab, Esc and the
 *                       navigation keys there are real keys (Enter/arrow after 「한」 must not be lost).
 */
export function imeKeyDisposition(e: ImeKeyInput, composing: boolean): 'ime' | 'commit-then-key' | 'key' {
  // macOS 2-Set can report the first jamo as an ordinary keydown rather than 229.
  // Even with Alt held, the IME owns Hangul text; Ctrl and Command remain shortcuts.
  if (!e.ctrlKey && !e.metaKey && /^[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]$/.test(e.key)) return 'ime';
  if (composing || e.isComposing) {
    if (e.keyCode === 229 || MODIFIER_CODES.has(e.keyCode) || MODIFIER_KEYS.has(e.key)) return 'ime';
    if (!composing) return 'ime';
    if (IME_PASS_KEYS.has(e.key) || (e.ctrlKey && !e.metaKey && e.key.length === 1)) return 'commit-then-key';
    return 'ime';
  }
  if (e.keyCode === 229) return IME_PASS_KEYS.has(e.key) ? 'key' : 'ime';
  return 'key';
}

/**
 * What the shell must receive when the typed field went from `before` to `after`: one DEL per character that went away,
 * then the new ones. An iPad's on-screen Korean keyboard sends no composition events — it rewrites the letter before the
 * cursor (ㅎ → 하 → 한), so only the difference says what was typed.
 */
export function typedDelta(before: string, after: string): string {
  // macOS and iPadOS turn two spaces into «. » in any field that keeps its text. In a shell two spaces are two spaces.
  if (before.endsWith(' ') && after === `${before.slice(0, -1)}. `) return ' ';
  if (before.endsWith('  ') && after === `${before.slice(0, -2)}. `) return '';
  const a = [...before], b = [...after];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same += 1;
  return '\x7f'.repeat(a.length - same) + b.slice(same).join('');
}

/** Terminal columns one character takes: 2 for Hangul (syllables and jamo), CJK, full-width forms and emoji. */
export function cellWidthOf(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1;
}

/** Paste bytes: CR line endings, wrapped in ESC[200~ … ESC[201~ when the program enabled bracketed paste. */
export function encodePaste(text: string, bracketed: boolean): string {
  const body = text.replace(/\r\n?/g, '\r').replace(/\n/g, '\r');
  if (!bracketed) return body;
  // A paste must not be able to end the bracket early.
  return `\x1b[200~${body.replace(/\x1b\[201~/g, '')}\x1b[201~`;
}

export type MouseReportKind = 'press' | 'release' | 'motion' | 'wheel-up' | 'wheel-down';

/**
 * One mouse report. `button` 0 left · 1 middle · 2 right; `col`/`row` are 0-based cells.
 * SGR (1006) when enabled, otherwise the legacy X10 byte form (coordinates capped at 223).
 */
export function encodeMouse(kind: MouseReportKind, button: number, col: number, row: number, mods: { shift?: boolean; alt?: boolean; ctrl?: boolean }, sgr: boolean): string {
  let code = kind === 'wheel-up' ? 64 : kind === 'wheel-down' ? 65 : button & 3;
  if (kind === 'motion') code += 32;
  if (mods.shift) code += 4;
  if (mods.alt) code += 8;
  if (mods.ctrl) code += 16;
  const x = col + 1;
  const y = row + 1;
  if (sgr) return `\x1b[<${code};${x};${y}${kind === 'release' ? 'm' : 'M'}`;
  const legacy = kind === 'release' ? 3 + (code & ~3) : code;
  const ch = (n: number) => String.fromCharCode(Math.min(n, 223) + 32);
  return `\x1b[M${ch(legacy)}${ch(x)}${ch(y)}`;
}

/** Keep the native field available for IME rewrites through a short typing pause. */
export const IME_RETAIN_MS = 1000;

/** iPadOS rewrites two spaces in two steps: «a » → «a.», then «a. ». The first step alone says nothing yet: wait for the
 *  second, which `typedDelta` reads as the second space. */
export const halfOfAStop = (inputType: string, before: string, after: string): boolean =>
  inputType === 'insertReplacementText' && before.endsWith(' ') && after === `${before.slice(0, -1)}.`;

/** Safari writes the second of two spaces as a no-break space (U+00A0). To a shell that is a letter, not a space. */
export const plainSpaces = (typed: string): string => typed.replace(/\u00a0/g, ' ');
