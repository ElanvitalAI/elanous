import { firstScreenCellWidth, firstScreenGuidanceLines } from '../../tui-client/first-screen-guidance.js';
import { elnLogoLines, type ElnLogoInput } from '../brand/eln-logo.js';

export interface NextFirstScreenInput {
  readonly width: number;
  readonly availableRows: number;
  readonly hasMessages: boolean;
  readonly hasActivity: boolean;
  readonly hasNotices: boolean;
  readonly hasDraft: boolean;
  readonly busy: boolean;
  /** The person's language; English when not said. */
  readonly locale?: 'ko' | 'en';
  /** ELN-ANSI-LOGO — the session-start logo above the guidance (absent once the person has pressed a key). */
  readonly logo?: Omit<ElnLogoInput, 'width' | 'availableRows'>;
}

/** Keep concise actionable guidance in the empty next TUI without recording it in chat history. */
export function nextFirstScreenLines(input: NextFirstScreenInput): string[] {
  if (input.hasMessages || input.hasActivity || input.hasNotices || input.hasDraft || input.busy) return [];
  if (input.availableRows <= 0) return [];
  // /run-skill is classic-only; select actions before width truncation.
  const fullGuidance = firstScreenGuidanceLines(input.locale ?? 'en', Number.MAX_SAFE_INTEGER, { includeSkills: false });
  const compact = input.availableRows < fullGuidance.length || fullGuidance.some((line) => firstScreenCellWidth(line) > input.width);
  const guidance = (compact
    ? firstScreenGuidanceLines(input.locale ?? 'en', input.width, { includeSkills: false, compact: true })
    : fullGuidance).slice(0, input.availableRows);
  if (!input.logo) return guidance;
  // The guidance keeps its rows; the logo takes what is left over one blank separator row (full → mark → one line).
  const logoRows = input.availableRows - guidance.length - (guidance.length > 0 ? 1 : 0);
  const logo = elnLogoLines({ ...input.logo, width: input.width, availableRows: logoRows });
  if (logo.length === 0) return guidance;
  return guidance.length > 0 ? [...logo, '', ...guidance] : logo;
}
