/** Toolbar buttons follow the cursor, with no edit or parent re-render needed. */
import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

import { NewsletterToolbar } from '@/components/promotion/newsletter/NewsletterToolbar';
import { TooltipProvider } from '@/components/ui/tooltip';

describe('NewsletterToolbar', () => {
  it('lights up the formats at the cursor and clears them again', async () => {
    const editor = new Editor({
      extensions: [StarterKit],
      content: '<p>plain</p><p><strong>bold</strong></p><h2>Title</h2>',
    });
    render(
      <TooltipProvider>
        <NewsletterToolbar editor={editor} />
      </TooltipProvider>
    );
    const pressed = (name: string) =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed');
    const moveTo = (text: string) =>
      act(async () => {
        let pos = 0;
        editor.state.doc.descendants((node, at) => {
          if (node.text === text) pos = at + 2;
        });
        editor.commands.setTextSelection(pos);
        await Promise.resolve();
      });

    await moveTo('plain');
    expect(pressed('Bold')).toBe('false');
    await moveTo('bold');
    expect(pressed('Bold')).toBe('true');
    await moveTo('Title');
    expect(pressed('Heading 2')).toBe('true');
    expect(pressed('Bold')).toBe('false');
    editor.destroy();
  });
});
