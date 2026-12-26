/**
 * The formatting at the cursor, for the newsletter toolbars. TipTap doesn't
 * re-render React on its own when the cursor moves, so reading
 * `editor.isActive()` during render goes stale; this subscribes to the editor
 * and re-renders only when one of these values changes.
 */

import { useEditorState, type Editor } from '@tiptap/react';

const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;

function readFormatState(editor: Editor | null) {
  const is = (name: string, attrs?: Record<string, unknown>) =>
    editor?.isActive(name, attrs) ?? false;
  return {
    bold: is('bold'),
    italic: is('italic'),
    underline: is('underline'),
    strike: is('strike'),
    heading2: is('heading', { level: 2 }),
    heading3: is('heading', { level: 3 }),
    bulletList: is('bulletList'),
    orderedList: is('orderedList'),
    blockquote: is('blockquote'),
    codeBlock: is('codeBlock'),
    link: is('link'),
    image: is('image'),
    table: is('table'),
    align:
      ALIGNMENTS.find((a) => editor?.isActive({ textAlign: a }) ?? false) ??
      null,
    /** e.g. "18px"; null at the default size. */
    fontSize:
      (editor?.getAttributes('textStyle').fontSize as string | undefined) ??
      null,
    canUndo: editor?.can().undo?.() ?? false,
    canRedo: editor?.can().redo?.() ?? false,
  };
}

export function useFormatState(editor: Editor | null) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => readFormatState(e),
  });
  return state ?? readFormatState(null);
}
