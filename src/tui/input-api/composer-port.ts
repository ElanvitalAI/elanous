// ELN-INPUT-API — the real composer behind the input API ports (내부 문서 `ELN-INPUT-API` §2 `attach`).
// 대표 12-02 17:0x «멀티 파일 참조나 paste 등등» — a machine's attachment is the same chip a person makes: an image path becomes
// the image token the paste path makes (`pasteImagePath` → «[Image #n]»), a file or folder the @ picker's file token
// (`acceptAtFile` → «[attached n: name]»), both recorded in the composer's token → path map so the turn attaches them.
import { basename } from 'node:path';
import { pasteImagePath } from '../../clipboard/image-path-paste.js';
import type { ContextRegistry } from '../../context.js';
import { createInlineEditorState, inlineEditorInsert, type InlineEditorState } from '../../input-core/inline-editor.js';
import { acceptAtFile } from '../input/at-picker.js';
import type { ElnInputPorts } from './api.js';

/** What entry.ts hands over: its own state, never a copy. */
export interface ElnInputComposerBinding {
  /** The composer's token → absolute path map (`atAttachmentTokens`). */
  readonly tokens: Map<string, string>;
  /** The clipboard image registry the paste path uses. */
  readonly registry: ContextRegistry;
  /** The @ picker's ordinal (`++atAttachmentOrdinal`). */
  readonly nextOrdinal: () => number;
  readonly editor: () => InlineEditorState;
  readonly setEditor: (next: InlineEditorState) => void;
  /** Redraws the attachment chip area when it is open. */
  readonly refreshAttachments: () => Promise<void>;
  /** The person's Enter, injected (false = not delivered). */
  readonly submit: () => boolean;
  readonly setStatus: (text: string) => void;
  readonly render: () => void;
  readonly lastPersonKeyAt: () => number;
  readonly turnRunning: () => boolean;
  /** An approval or ask panel is open. */
  readonly panelOpen: () => boolean;
}

export function composerPorts(binding: ElnInputComposerBinding): ElnInputPorts {
  const insert = (text: string): void => binding.setEditor(inlineEditorInsert(binding.editor(), text));
  return {
    async insertAttachment(path) {
      const image = await pasteImagePath(path, { registry: binding.registry });
      const token = image.kind === 'image'
        ? image.token
        : acceptAtFile('', { prefix: '', start: 0, end: 0 }, { label: basename(path), absPath: path, isDir: false }, binding.nextOrdinal()).token;
      binding.tokens.set(token, image.kind === 'image' ? image.attachment.sourcePath : path);
      insert(`${token} `);
      await binding.refreshAttachments();
      return token;
    },
    insertText: insert,
    getDraft: () => binding.editor().text,
    setDraft: (text) => binding.setEditor(createInlineEditorState(text)),
    submit: binding.submit,
    facts: () => {
      const text = binding.editor().text;
      return {
        lastPersonKeyAt: binding.lastPersonKeyAt(),
        turnRunning: binding.turnRunning(),
        panelOpen: binding.panelOpen(),
        attachments: [...binding.tokens.keys()].filter((token) => text.includes(token)).length,
      };
    },
    setStatus: binding.setStatus,
    render: binding.render,
  };
}
