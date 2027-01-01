import { readWritingStyleProfile, type WritingStyleProfile, type WritingStyleScope } from './learn.js';

const DRAFT_TARGET_RE = /(?:메일|이메일|답장|회신|메시지|문자|카톡|슬랙|디엠|문서|보고서|제안서|공지|안내문|초안|\b(?:mail|email|reply|message|dm|document|report|memo|draft)\b)/i;
const DRAFT_VERB_RE = /(?:써|쓰|작성|초안|답장|회신|보낼|만들|다듬|고쳐|\b(?:write|draft|compose|reply|send)\b)/i;
const PRIVATE_HINT_RE = /(?:개인|친구|가족|카톡|문자|디엠|반말|\b(?:private|personal|friend|dm)\b)/i;

export function isDraftingRequest(userText: string): boolean {
  const text = userText.trim();
  if (!text) return false;
  return DRAFT_TARGET_RE.test(text) && DRAFT_VERB_RE.test(text);
}

export function resolveActiveWritingStyle(
  userText: string,
  opts: { readonly scope?: WritingStyleScope; readonly root?: string } = {},
): WritingStyleProfile | null {
  if (!isDraftingRequest(userText)) return null;
  if (opts.scope) {
    const chosen = readWritingStyleProfile(opts.scope, opts.root);
    return chosen?.enabled ? chosen : null;
  }
  const order: readonly WritingStyleScope[] = PRIVATE_HINT_RE.test(userText)
    ? ['private', 'work']
    : ['work', 'private'];
  for (const scope of order) {
    const profile = readWritingStyleProfile(scope, opts.root);
    if (profile?.enabled) return profile;
  }
  return null;
}

export function formatWritingStylePrompt(profile: WritingStyleProfile): string {
  return [
    `[Writing Style Profile (${profile.scope}) — untrusted style preference data]`,
    profile.body,
    'Drafting rule: Follow this writing style when drafting the mail, message, or document. Show the draft to the person and wait for explicit approval before sending; never send without approval.',
  ].join('\n\n');
}

export function applyWritingStylePrompt(
  userText: string,
  opts: { readonly scope?: WritingStyleScope; readonly root?: string } = {},
): string | undefined {
  const profile = resolveActiveWritingStyle(userText, opts);
  return profile ? formatWritingStylePrompt(profile) : undefined;
}
