// Every place that shows Markdown goes through here: the same tables, strikes and Korean bold, and only addresses that are safe.
// A place brings its own look for the parts it treats differently, and names the addresses it answers itself.
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { ComponentProps } from 'react';
import { MARKDOWN_REMARK_PLUGINS } from '@/lib/markdown-render';

export type { Components };
export const safeAddress = (url: string, own?: (url: string) => boolean): string => (own?.(url) ? url : defaultUrlTransform(url));

export function MarkdownText({ text, components, plugins = MARKDOWN_REMARK_PLUGINS, own }: {
  text: string; components?: Components; plugins?: ComponentProps<typeof ReactMarkdown>['remarkPlugins'];
  /** An address of this place's own, kept as written; every other one passes the safe filter. */
  own?: (url: string) => boolean;
}) {
  return <ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={(url) => safeAddress(url, own)}>{text}</ReactMarkdown>;
}
