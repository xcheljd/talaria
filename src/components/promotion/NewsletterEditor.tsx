/**
 * NewsletterEditor — TipTap rich text editor for the Newsletter card.
 *
 * Provides:
 * - Formatting toolbar: Bold, Italic, Underline, Text Color, Highlight,
 *   H2, H3, Bullet List, Link, Undo, Redo, Alignment
 * - Heading is its own field above the editor (format 2); H2/H3 in the body
 *   are ordinary subheadings
 * - Placement + look live in one "Style" popover so writing comes first
 * - Syncs editor content to Zustand store on every change
 */

import { SavedSetsMenu } from '@/components/promotion/SavedSetsMenu';
import { CardHeaderActions } from '@/components/promotion/card-header-actions';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { ResizableImage } from './ResizableImage';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import TextAlign from '@tiptap/extension-text-align';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import {
  ArrowUpFromLine,
  ArrowDownFromLine,
  Trash2,
  Newspaper,
  Search,
  X,
  ALargeSmall,
  SpellCheck,
  ClipboardPaste,
  AlignLeft,
  AlignCenter,
  Palette,
  LayoutTemplate,
  ChevronDown,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { sanitizeHTML } from '@/lib/html-utils';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ListEmptyState } from '@/components/promotion/ListEmptyState';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  NEWSLETTER_TEMPLATES,
  type NewsletterTemplate,
} from '@/lib/newsletter-templates';
import { useLoadedSets } from '@/lib/saved-sets-actions';
import { registerPendingEdit } from '@/lib/pending-edits';
import { toastWithUndo } from '@/lib/undo-toast';
import { Input } from '@/components/ui/input';
import { Field, FieldLabel } from '@/components/ui/field';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useShallow } from 'zustand/react/shallow';

import { type NewsletterPosition } from '@/stores/promotion-store';
import { useNewsletterStore } from '@/stores/newsletter-store';

import {
  FontSize,
  SanitizePasteExtension,
  DragHandleExtension,
  DropImageExtension,
  lowlight,
} from './newsletter/extensions';
import { NewsletterStylePanel } from './newsletter/NewsletterStylePanel';
import { NewsletterToolbar } from './newsletter/NewsletterToolbar';
import { NewsletterBubbleMenu } from './newsletter/NewsletterBubbleMenu';
import { NewsletterTableMenu } from './newsletter/NewsletterTableMenu';
import { NewsletterHealth } from './newsletter/NewsletterHealth';

// ===== Main Component =====

export function NewsletterEditor() {
  // Newsletter domain fields now live in their own store (plan 022); the
  // palette stays on the main store (emailPalette is the palette domain).
  const store = useNewsletterStore(
    useShallow((s) => ({
      newsletterBody: s.newsletterBody,
      newsletterHeading: s.newsletterHeading,
      newsletterPosition: s.newsletterPosition,
      newsletterStyle: s.newsletterStyle,
      newsletterVisible: s.newsletterVisible,
      setNewsletterBody: s.setNewsletterBody,
      setNewsletterHeading: s.setNewsletterHeading,
      setNewsletterPosition: s.setNewsletterPosition,
      setNewsletterStyle: s.setNewsletterStyle,
      setNewsletterVisible: s.setNewsletterVisible,
      clearNewsletter: s.clearNewsletter,
    }))
  );
  // Debounce timer for editor updates (#25)
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Typed content the debounce hasn't sent to the store yet (null = none)
  const pendingBodyRef = useRef<string | null>(null);
  // Last body this editor sent to, or saw in, the store
  const sentBodyRef = useRef(store.newsletterBody);

  // Ref to skip store-triggered syncs when the editor itself caused the change (#23)
  const isEditorUpdateRef = useRef(false);

  const editor = useEditor({
    immediatelyRender: false,
    editorProps: {
      attributes: {
        'aria-label': 'Newsletter content',
        'aria-multiline': 'true',
      },
    },
    extensions: [
      SanitizePasteExtension,
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: {
          openOnClick: false,
          autolink: false,
          HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
        },
        codeBlock: false,
      }),
      TextStyle,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      Placeholder.configure({
        placeholder: 'Start typing your newsletter content...',
      }),
      ResizableImage,
      Table.configure({ resizable: true }),
      TableRow,
      TableCell,
      TableHeader,
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      CodeBlockLowlight.configure({ lowlight }),
      DropImageExtension,
      DragHandleExtension,
    ],
    content: store.newsletterBody || '',
    onUpdate: ({ editor }) => {
      const html = editor.getHTML();
      // Don't update store with empty paragraph
      const isEmpty =
        html === '<p></p>' || html === '<p><br></p>' || html === '';
      const body = isEmpty ? '' : html;

      // Mark that this update came from the editor (#23)
      isEditorUpdateRef.current = true;

      // Debounce store updates during rapid typing (#25)
      if (updateTimerRef.current) {
        clearTimeout(updateTimerRef.current);
      }
      pendingBodyRef.current = body;
      updateTimerRef.current = setTimeout(() => {
        pendingBodyRef.current = null;
        sentBodyRef.current = body;
        store.setNewsletterBody(body);

        // Reset the editor-originated flag after the store update propagates
        setTimeout(() => {
          isEditorUpdateRef.current = false;
        }, 50);
      }, 150);
    },
  });

  // Send held-back typing to the store when the card closes, or when the page
  // saves on its way out.
  const { setNewsletterBody } = store;
  useEffect(() => {
    const flush = () => {
      if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
      const body = pendingBodyRef.current;
      if (body === null) return;
      pendingBodyRef.current = null;
      sentBodyRef.current = body;
      isEditorUpdateRef.current = false;
      setNewsletterBody(body);
    };
    const unregister = registerPendingEdit(flush);
    return () => {
      flush();
      unregister();
    };
  }, [setNewsletterBody]);

  // Content replaced from outside (Undo, import, Start Over, a loaded set)
  // wins over held-back typing, which would otherwise overwrite it.
  useEffect(() => {
    if (store.newsletterBody === sentBodyRef.current) return;
    sentBodyRef.current = store.newsletterBody;
    if (pendingBodyRef.current === null) return;
    if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
    pendingBodyRef.current = null;
    isEditorUpdateRef.current = false;
  }, [store.newsletterBody]);

  // Sync editor when store changes from external source (import, Start Over) (#23)
  useEffect(() => {
    if (!editor) return;

    // Skip sync if the editor itself caused the store update
    if (isEditorUpdateRef.current) return;

    const currentEditorHTML = editor.getHTML();
    const storeBody = store.newsletterBody || '<p></p>';

    // Only update if content actually differs (avoid infinite loops)
    if (currentEditorHTML !== storeBody) {
      editor.commands.setContent(storeBody);
    }
  }, [store.newsletterBody, editor]);

  // ===== Position Toggle =====
  const handlePositionChange = useCallback(
    (position: NewsletterPosition) => {
      store.setNewsletterPosition(position);
    },
    [store]
  );

  // ===== Right-click "Paste as plain text" =====
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handlePastePlainText = useCallback(async () => {
    const menu = contextMenu;
    setContextMenu(null);
    if (!editor || !menu) return;

    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Clipboard read can be blocked (permissions / unsupported context).
      return;
    }
    if (!text) return;

    // Drop the caret where the user right-clicked, when layout info is
    // available (it isn't in some environments — guard rather than fail).
    let chain = editor.chain().focus();
    try {
      const coords = editor.view.posAtCoords({ left: menu.x, top: menu.y });
      if (coords) chain = chain.setTextSelection(coords.pos);
    } catch {
      /* no layout — fall back to the current selection */
    }

    // Insert with all formatting stripped: blank lines become paragraphs,
    // single newlines a <br>, and any markup in the clipboard is escaped to
    // literal text.
    const html = text
      .split(/\r?\n\r?\n+/)
      .map((para) => `<p>${sanitizeHTML(para).replace(/\r?\n/g, '<br>')}</p>`)
      .join('');
    chain.insertContent(html).run();
  }, [editor, contextMenu]);

  // Dismiss the context menu on any outside interaction.
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  // ===== Find & Replace (#6) =====
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [findCount, setFindCount] = useState(0);
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findWholeWord, setFindWholeWord] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);

  /** Build regex from current find options */
  const buildFindRegex = useCallback(
    (flags: string) => {
      let pattern = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (findWholeWord) pattern = `\\b${pattern}\\b`;
      const regexFlags = findCaseSensitive ? flags.replace('i', '') : flags;
      return new RegExp(pattern, regexFlags);
    },
    [findText, findCaseSensitive, findWholeWord]
  );

  const performFind = useCallback(() => {
    if (!editor || !findText) {
      setFindCount(0);
      return;
    }

    const { state } = editor;
    const { doc } = state;
    let count = 0;
    const regex = buildFindRegex('gi');

    doc.descendants((node) => {
      if (node.isText && node.text) {
        const matches = node.text.match(regex);
        if (matches) count += matches.length;
      }
    });

    setFindCount(count);
  }, [editor, findText, buildFindRegex]);

  const performReplace = useCallback(() => {
    if (!editor || !findText) return;

    const { state } = editor;
    const { tr } = state;
    const regex = buildFindRegex('i');

    let found = false;
    state.doc.descendants((node, pos) => {
      if (found) return false;
      if (node.isText && node.text) {
        const match = node.text.match(regex);
        if (match && match.index !== undefined) {
          const from = pos + match.index;
          const to = from + match[0].length;
          tr.replaceWith(
            from,
            to,
            state.schema.text(match[0].replace(regex, replaceText))
          );
          found = true;
          return false;
        }
      }
    });

    if (found) {
      editor.view.dispatch(tr);
    }
    performFind();
  }, [editor, findText, replaceText, performFind, buildFindRegex]);

  const performReplaceAll = useCallback(() => {
    if (!editor || !findText) return;

    const { state } = editor;
    const { tr } = state;
    const regex = buildFindRegex('gi');

    let offset = 0;
    state.doc.descendants((node, pos) => {
      if (node.isText && node.text) {
        const text = node.text;
        const matches = [...text.matchAll(regex)];
        if (matches.length > 0) {
          const newText = text.replace(regex, replaceText);
          const adjustedPos = pos + offset;
          tr.replaceWith(
            adjustedPos,
            adjustedPos + node.nodeSize,
            state.schema.text(newText)
          );
          offset += newText.length - text.length;
        }
      }
    });

    editor.view.dispatch(tr);
    performFind();
  }, [editor, findText, replaceText, performFind, buildFindRegex]);

  // ===== Word/Character Count & Read Time =====

  // ===== Clear: remove the newsletter from the email (Undo in the toast) =====
  const handleClearNewsletter = useCallback(() => {
    const before = {
      heading: store.newsletterHeading,
      // Undo must bring back typing the debounce is still holding, too.
      body: pendingBodyRef.current ?? store.newsletterBody,
      position: store.newsletterPosition,
      style: { ...store.newsletterStyle },
    };
    store.clearNewsletter();
    store.setNewsletterVisible(false);
    editor?.commands.setContent('');
    toastWithUndo('Newsletter removed from the email', () => {
      store.setNewsletterHeading(before.heading);
      store.setNewsletterBody(before.body);
      store.setNewsletterPosition(before.position);
      store.setNewsletterStyle(before.style);
      store.setNewsletterVisible(true);
    });
  }, [editor, store]);

  // Fill the newsletter from a built-in template and put it in the email.
  // Brackets mark the parts to replace, so select the first one for typing.
  const startFromTemplate = (t: NewsletterTemplate) => {
    store.setNewsletterHeading(t.heading);
    store.setNewsletterBody(t.body);
    store.setNewsletterVisible(true);
    useLoadedSets.getState().unlink('newsletter');
  };

  // No newsletter in this email yet: start one, use a template, or load a
  // saved one.
  if (!store.newsletterVisible) {
    return (
      <ListEmptyState
        icon={Newspaper}
        title="No newsletter in this email"
        description="Add a short story, update, or announcement alongside the promotion."
        addLabel="Start a newsletter"
        onAdd={() => store.setNewsletterVisible(true)}
        extraActions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="newsletter-template-btn"
                >
                  <LayoutTemplate aria-hidden="true" />
                  Start from a template
                  <ChevronDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" className="w-72">
                {NEWSLETTER_TEMPLATES.map((t) => (
                  <DropdownMenuItem
                    key={t.id}
                    className="flex-col items-start gap-0.5"
                    onSelect={() => startFromTemplate(t)}
                    data-testid={`newsletter-template-${t.id}`}
                  >
                    <span className="font-medium">{t.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {t.blurb}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <SavedSetsMenu
              section="newsletter"
              noun="newsletter"
              appearance="empty"
            />
          </>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Header actions match the list cards: Clear all, then Sets. */}
      <CardHeaderActions>
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground hover:text-destructive-text"
          onClick={handleClearNewsletter}
          data-testid="newsletter-clear-btn"
        >
          <Trash2 aria-hidden="true" />
          Clear all
        </Button>
        <SavedSetsMenu section="newsletter" noun="newsletter" />
      </CardHeaderActions>

      {/* Heading (its own field) + Style popover, then straight to writing */}
      <div className="flex items-end gap-2">
        <Field className="min-w-0 flex-1 gap-2">
          <FieldLabel htmlFor="newsletter-heading" className="text-xs">
            Heading
          </FieldLabel>
          <Input
            id="newsletter-heading"
            value={store.newsletterHeading}
            maxLength={120}
            placeholder="e.g., Holiday shipping"
            onChange={(e) => store.setNewsletterHeading(e.target.value)}
            data-testid="newsletter-heading-input"
          />
        </Field>
        <ButtonGroup aria-label="Heading alignment">
          {(['left', 'center'] as const).map((a) => (
            <Button
              key={a}
              variant="outline"
              size="icon"
              aria-label={`Align heading ${a}`}
              aria-pressed={store.newsletterStyle.headingAlign === a}
              className={cn(
                store.newsletterStyle.headingAlign === a &&
                  'bg-primary/10 text-primary-text border-primary/30 hover:bg-primary/10'
              )}
              onClick={() => store.setNewsletterStyle({ headingAlign: a })}
            >
              {a === 'left' ? <AlignLeft /> : <AlignCenter />}
            </Button>
          ))}
        </ButtonGroup>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              data-testid="newsletter-style-btn"
              aria-label={`Style: ${store.newsletterPosition === 'top' ? 'above' : 'below'} promotions`}
            >
              <Palette aria-hidden="true" />
              Style
              <ChevronDown aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[340px] p-0">
            {/* Where the newsletter sits */}
            <div className="flex flex-col gap-2 border-b px-3 py-3">
              <span className="text-xs font-medium text-muted-foreground">
                Position in email
              </span>
              <ButtonGroup className="w-full">
                {(
                  [
                    ['top', 'Above %', ArrowUpFromLine],
                    ['bottom', 'Below %', ArrowDownFromLine],
                  ] as const
                ).map(([value, label, Icon]) => (
                  <Button
                    key={value}
                    variant="outline"
                    size="sm"
                    className={cn(
                      'flex-1 text-xs',
                      store.newsletterPosition === value &&
                        'bg-primary/10 text-primary-text border-primary/30 hover:bg-primary/10'
                    )}
                    onClick={() => handlePositionChange(value)}
                    data-active={
                      store.newsletterPosition === value || undefined
                    }
                    aria-pressed={store.newsletterPosition === value}
                    aria-label={`Position: ${label}`}
                  >
                    <Icon className="size-3" />
                    {label}
                  </Button>
                ))}
              </ButtonGroup>
            </div>
            <NewsletterStylePanel />
          </PopoverContent>
        </Popover>
      </div>

      {/* Formatting Toolbar */}
      <NewsletterToolbar editor={editor} />

      {/* Word-style mini toolbar that floats over the current text selection */}
      <NewsletterBubbleMenu editor={editor} />
      <NewsletterTableMenu editor={editor} />

      {/* Editor Content Area */}
      <div
        className="rounded-md border bg-transparent dark:bg-input/30 min-h-[200px] overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <EditorContent
          editor={editor}
          className={cn(
            'newsletter-editor max-w-none px-3 py-2 min-h-[200px] focus:outline-none [&>.tiptap]:min-h-[200px] [&>.tiptap]:outline-none',
            // Body H2/H3 are subheadings now; nothing aligned from the store.
            undefined
          )}
        />
      </div>

      {/* Right-click context menu (rendered outside the overflow-hidden editor
       * wrapper so it isn't clipped). */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[170px] overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onMouseDown={(e) => e.stopPropagation()}
          role="menu"
          data-testid="newsletter-context-menu"
        >
          <Button
            variant="ghost"
            static
            type="button"
            role="menuitem"
            className="h-auto w-full justify-start rounded-sm px-2 py-1.5 text-left text-sm font-normal"
            onClick={handlePastePlainText}
          >
            <ClipboardPaste className="size-3.5" />
            Paste as plain text
          </Button>
        </div>
      )}

      {/* Find & Replace Bar (#6) */}
      {findReplaceOpen && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2"
          data-testid="find-replace-bar"
        >
          <div className="flex items-center gap-1 flex-1 min-w-[200px]">
            <Input
              ref={findInputRef}
              value={findText}
              onChange={(e) => {
                setFindText(e.target.value);
              }}
              placeholder="Find..."
              className="h-7 text-xs"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  performFind();
                }
              }}
              data-testid="find-input"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    'size-6 shrink-0',
                    findCaseSensitive && 'bg-accent text-accent-foreground'
                  )}
                  onClick={() => setFindCaseSensitive(!findCaseSensitive)}
                  aria-label="Match case"
                  aria-pressed={findCaseSensitive}
                  data-testid="find-case-sensitive"
                >
                  <ALargeSmall className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Match case</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    'size-6 shrink-0',
                    findWholeWord && 'bg-accent text-accent-foreground'
                  )}
                  onClick={() => setFindWholeWord(!findWholeWord)}
                  aria-label="Whole word"
                  aria-pressed={findWholeWord}
                  data-testid="find-whole-word"
                >
                  <SpellCheck className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Whole word</TooltipContent>
            </Tooltip>
            {findCount > 0 && (
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                {findCount} found
              </span>
            )}
          </div>
          <Input
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            placeholder="Replace..."
            className="h-7 text-xs w-32"
            data-testid="replace-input"
          />
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={performReplace}
            disabled={!findText}
            data-testid="replace-btn"
          >
            Replace
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={performReplaceAll}
            disabled={!findText}
            data-testid="replace-all-btn"
          >
            All
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => {
              setFindReplaceOpen(false);
              setFindText('');
              setReplaceText('');
              setFindCount(0);
            }}
            aria-label="Close find & replace"
            data-testid="find-replace-close"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      )}

      {/* Length + live warnings, and Find */}
      <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
        <NewsletterHealth editor={editor} />
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs text-muted-foreground"
            onClick={() => {
              setFindReplaceOpen(!findReplaceOpen);
              if (!findReplaceOpen) {
                setTimeout(() => findInputRef.current?.focus(), 50);
              }
            }}
            aria-label="Find & replace"
            data-testid="find-replace-toggle"
          >
            <Search className="size-3" />
            Find
          </Button>
        </div>
      </div>
    </div>
  );
}
