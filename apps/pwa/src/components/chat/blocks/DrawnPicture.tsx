'use client';

// SKYDIVE-DRAWS-IN-AN-APP — the finished picture of a drawing made in another program, with «Attach» into the message box.
import { Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { attachDrawing } from '@/lib/draw/open-drawing';
import { askWhereTo } from '@/lib/share-into';
import { useWords } from '@/lib/screen-words';
import { ToScreen } from '../ToScreen';

const NAME = 'keynote-drawing.png', START = 'data:image/png;base64,';

export function DrawnPicture({ picture, alt }: { readonly picture: { readonly src: string; readonly note: string }; readonly alt: string }) {
  const t = useWords();
  if (!picture.src.startsWith(START)) return null;
  const attach = () => {
    const file = new File([Uint8Array.from(atob(picture.src.slice(START.length)), (letter) => letter.charCodeAt(0))], NAME, { type: 'image/png' });
    if (!attachDrawing(file)) askWhereTo({ items: [{ kind: 'picture', title: NAME, file }] });
  };
  return (
    <div data-el="draw.app.result" className="mt-2">
      <img data-el="draw.app.picture" src={picture.src} alt={alt} className="max-h-80 w-full rounded-md border border-border bg-background object-contain" />
      <div className="mt-2 flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t(picture.note)}</p>
        <Button type="button" size="sm" data-el="draw.app.attach" className="max-sm:h-11" onClick={attach}><Paperclip aria-hidden className="size-4" />{t('Attach')}</Button>
      </div>
      <ToScreen src={picture.src} className="mt-2" />
    </div>
  );
}
