// «In detail, in Design» of a chat card: a new board with the choices as drafts, then its page.
import type { DaemonClient } from '@/lib/daemon-client';
import type { Choices } from '@/lib/choices';
import { choicesToDrafts, type ChoiceLook } from '../../../../../src/design/choices-to-board';
import { PAGE_DESIGN } from '../../../../../src/design/page-kit/finish';
import { createDesignBoard, designStudioHref } from './design-boards-client';
import { studioDoor } from './studio-door';

const lookOf = ({ name, why, picture }: Choices['choices'][number]): ChoiceLook => {
  if (picture.kind === 'colors') return { name, why, colors: picture.colors };
  const look = picture.kind === 'page' ? PAGE_DESIGN.looks[picture.draft.theme] : undefined;
  return picture.kind === 'page' && look ? { name, why, page: { title: picture.draft.title, text: picture.draft.text, button: picture.draft.button, bg: look.bg, fg: look.fg, muted: look.muted, accent: look.accent, accentOn: look['accent-on'], surface: look.surface } } : { name, why };
};

/** The address of the new board. A board without its drafts is never left as if it had worked: the reason is thrown. */
export async function takeToDesign(client: DaemonClient, list: Choices, picked: readonly number[], fallback: string): Promise<string> {
  const steps = choicesToDrafts(list.choices.map(lookOf), picked);
  if (!steps.length) throw new Error('nothing to draw');
  const title = (list.about || list.question || fallback).slice(0, 80);
  const made = await createDesignBoard(client, { title, steps: [], frames: [] } as never);
  if (!made.ok) throw new Error(made.errors?.join('; ') ?? made.reason);
  await studioDoor(client, made.board.id).change(steps);
  return designStudioHref(made.board.id);
}
