/**
 * What the user writes in the newsletter is what the customer receives.
 */
import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

import { ResizableImage } from '@/components/promotion/ResizableImage';
import { sanitizeRichHTML } from '@/lib/html-utils';
import { convertTipTapToInlineHTML } from '@/lib/promotion-email-html';

const parse = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html').body;
const convert = (html: string) => parse(convertTipTapToInlineHTML(html));

describe('newsletter content in the email', () => {
  it('shows typed angle brackets and ampersands as text', () => {
    const body = convert(
      '<p>type &lt;b&gt;x&lt;/b&gt; &amp;copy; a &lt; b</p>'
    );
    expect(body.textContent).toBe('type <b>x</b> &copy; a < b');
    expect(body.querySelector('p')!.children).toHaveLength(0);
  });

  it('shows HTML in a code block as text, readable on its background', () => {
    const body = convert('<pre><code>&lt;div&gt;hi&lt;/div&gt;</code></pre>');
    expect(body.querySelector('code')!.textContent).toBe('<div>hi</div>');
    expect(body.querySelector('pre')!.style.color).toBe('white');
  });

  it('does not let encoded markup past the sanitizer', () => {
    const clean = parse(
      sanitizeRichHTML('<p>&lt;img src="x" onerror="go()"&gt;</p>')
    );
    expect(clean.querySelector('img')).toBeNull();
  });

  it('links an image that has a click-through link', () => {
    const body = convert(
      '<img src="https://a.example/i.png" href="https://shop.example/sale?a=1&amp;b=2">'
    );
    const link = body.querySelector('a');
    expect(link?.getAttribute('href')).toBe(
      'https://shop.example/sale?a=1&b=2'
    );
    expect(link?.querySelector('img')).not.toBeNull();
  });

  it('drops an unsafe image link but keeps the image', () => {
    const body = convert(
      '<img src="https://a.example/i.png" href="javascript:go()">'
    );
    expect(body.querySelector('a')).toBeNull();
    expect(body.querySelector('img')).not.toBeNull();
  });

  it('keeps a description containing > in one piece', () => {
    const body = convert(
      '<p>Hi</p><img src="https://a.example/i.png" alt="Save > 50% <now>" width="300">'
    );
    const img = body.querySelector('img')!;
    expect(img.alt).toBe('Save > 50% <now>');
    expect(img.getAttribute('width')).toBe('300');
    expect(body.textContent).toBe('Hi');
  });

  it('keeps table header sections and writes no closing tag for void tags', () => {
    const html = convertTipTapToInlineHTML(
      '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td></tr></tbody></table><hr><img src="https://a.example/i.png">'
    );
    expect(html).toContain('<thead><tr><th style=');
    expect(html).not.toMatch(/<\/(img|hr|br)>/);
  });
});

describe('inserting images', () => {
  it('adds a second image after the first instead of replacing it', () => {
    const editor = new Editor({
      extensions: [StarterKit, ResizableImage],
      content: '<p>start</p>',
    });
    // The same call the toolbar's Insert image makes, twice in a row.
    const insert = (src: string) =>
      (
        editor.chain().focus() as unknown as {
          setImage: (attrs: { src: string }) => { run: () => boolean };
        }
      )
        .setImage({ src })
        .run();
    editor.commands.setTextSelection(6);
    insert('https://a.example/1.png');
    insert('https://a.example/2.png');
    const srcs = [...editor.getHTML().matchAll(/src="([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(srcs).toEqual([
      'https://a.example/1.png',
      'https://a.example/2.png',
    ]);
    editor.destroy();
  });
});
