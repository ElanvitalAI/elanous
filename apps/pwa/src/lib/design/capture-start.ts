import type { CanvasOp } from '../../../../../src/design/canvas-ops';
import { DESIGN_IMAGE_MAX_BYTES } from '../../../../../src/design/design-model';
import { asScreen } from './as-screen';
import { createDesignBoard, getDesignBoard } from './design-boards-client';
import { randomId } from '../random-id';
import { pageProjectId } from './design-project';
import { studioDoor } from './studio-door';

type Client = Parameters<typeof createDesignBoard>[0];
export const isPicture = (file: Pick<File, 'type'>): boolean => /^image\/(?:png|jpeg|webp|gif)$/u.test(file.type);

/** A picture as the text the board's door takes. */
export const pictureText = (file: File): Promise<string> => new Promise((done, no) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result ?? ''));
  reader.onerror = () => no(new Error('That file is not a valid picture.'));
  reader.readAsDataURL(file);
});

/** A photographed window or page becomes a document whose first screen is that picture. What cannot be a picture makes no document. */
export async function startFromPicture(client: Client, file: File, title: string): Promise<{ readonly id: string; readonly title: string }> {
  if (!isPicture(file)) throw new Error('That is not a supported picture file.');
  if (file.size > DESIGN_IMAGE_MAX_BYTES) throw new Error('The picture is larger than 8 MB.');
  const text = await pictureText(file);
  const made = await createDesignBoard(client, { title, steps: [{ id: 'screen-1', title, kind: 'screen', frameId: 'frame-1', nextStepIds: [] }], frames: [{ id: 'frame-1', title, stepId: 'screen-1', device: 'web', width: 1440, height: 900, layers: [] }] });
  if (!made.ok) throw new Error(made.errors?.join('; ') ?? made.reason);
  const door = studioDoor(client, made.board.id, pageProjectId() ?? undefined), kept = await door.uploadAsset!(file.name || 'capture.png', text), { width, height } = asScreen(kept);
  const steps: CanvasOp[] = [{ op: 'set-frame', frame: 'frame-1', width, height }, { op: 'add-layer', frame: 'frame-1', layer: { id: 'capture', name: title, kind: 'image', imageSrc: kept.dataUrl, at: { x: 0, y: 0, w: width, h: height }, style: { fit: 'cover' } } }];
  await door.change(steps);
  return { id: made.board.id, title: made.board.title };
}

/** Add the capture to an existing board without replacing any of its layers. */
export async function addPictureToDesign(client: Client, id: string, file: File, title: string): Promise<{ readonly id: string; readonly title: string }> {
  if (!isPicture(file)) throw new Error('That is not a supported picture file.');
  if (file.size > DESIGN_IMAGE_MAX_BYTES) throw new Error('The picture is larger than 8 MB.');
  const found = await getDesignBoard(client, id);
  if (!found.ok || found.board.archivedAt || !found.board.frames[0]) throw new Error('That design is no longer available.');
  const frame = found.board.frames[0];
  const door = studioDoor(client, id, pageProjectId() ?? undefined);
  const kept = await door.uploadAsset!(file.name || 'capture.png', await pictureText(file));
  const { width, height } = asScreen(kept);
  await door.change([{ op: 'add-layer', frame: frame.id, layer: { id: `capture-${randomId()}`, name: title, kind: 'image', imageSrc: kept.dataUrl, at: { x: 0, y: 0, w: width, h: height }, style: { fit: 'cover' } } }]);
  return { id, title: found.board.title };
}
