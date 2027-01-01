'use client';

// CHAT-EDITS-A-PICTURE — the new picture in the talk: whole, pressed it fills the window, with «save» and who made it. Its bytes come with
// the key of this page, so a phone, another computer's browser and a chat opened again show the same.
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MadePicture } from '../../../../../../src/works/made-picture';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { chatFileName, chatPicture, saveChatFile, wholeMadePicture } from '@/lib/chat-file';
import { useWords } from '@/lib/screen-words';
import { ImageGallery } from './ImageGallery';

export function MadePictureCard({ picture }: { picture: MadePicture }) {
  const t = useWords(), { client, sessionId } = useDaemon(), name = chatFileName(picture.place);
  const [src, setSrc] = useState<string | null | undefined>();
  useEffect(() => {
    let here = true;
    if (sessionId) void chatPicture(client, sessionId, picture.place, 'screen').then((got) => { if (here) setSrc(got); });
    return () => { here = false; };
  }, [client, sessionId, picture.place]);
  const [saving, setSaving] = useState<'busy' | 'failed' | null>(null);
  const save = async (): Promise<void> => {
    setSaving('busy');
    const whole = sessionId ? await wholeMadePicture(client, sessionId, picture.place) : null;
    if (whole) await saveChatFile(name, whole);
    setSaving(whole ? null : 'failed');
  };
  if (!src) return (
    <div data-elanous-made-picture={src === null ? 'missing' : 'opening'} role="status" className="flex max-w-sm items-center justify-center rounded-lg border border-border bg-muted/30 p-4 text-sm text-muted-foreground"
      style={src === null ? undefined : { aspectRatio: `${picture.width} / ${picture.height}` }}>
      {src === null ? t('The new picture could not be opened here. It is on the computer: {name}', { name }) : t('Opening the new picture…')}
    </div>
  );
  return (
    <div data-elanous-made-picture="shown">
      <ImageGallery images={[{ src, mediaType: src.slice(5, src.indexOf(';')), alt: name }]} />
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Button type="button" variant="outline" className="h-9 gap-1.5 px-3 text-sm" data-el="chat.made-picture.save" disabled={saving === 'busy'} onClick={() => void save()}><Download aria-hidden className="h-4 w-4" />{t('Save picture')}</Button>
        <span>{t('Made by {name} · the first picture is unchanged', { name: picture.by })}</span>
        {saving === 'failed' && <span role="alert">{t('That did not work. Try again in a moment.')}</span>}
      </div>
    </div>
  );
}
