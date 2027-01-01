// SHARE-INTO-CHAT-AND-ROOM — the picture and the word of each kind of shared thing.
import { AppWindow, FileText, Globe, Image as ImageIcon, MapPin, UserRound, CalendarDays, MessageSquare, Palette, TextQuote } from 'lucide-react';
import type { SharedKind } from '../../../../../src/share/shared-thing';

export const SHARED_ICON: Readonly<Record<SharedKind, typeof Globe>> = { picture: ImageIcon, file: FileText, text: TextQuote, page: Globe, place: MapPin, person: UserRound, date: CalendarDays, design: Palette, app: AppWindow, answer: MessageSquare };
export const SHARED_WORD: Readonly<Record<SharedKind, string>> = { picture: 'Picture', file: 'File', text: 'Words', page: 'Web page', place: 'Place', person: 'Person', date: 'Calendar entry', design: 'Design', app: 'App', answer: 'Answer' };
