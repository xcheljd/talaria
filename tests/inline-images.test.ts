/** Uploaded images travel as inline MIME parts; mail apps block data: URIs. */
import { describe, it, expect } from 'vitest';

import { createBCCBatchEML, createEMLFile } from '@/lib/emailUtils';

describe('uploaded images in the draft', () => {
  const PNG = 'iVBORw0KGgo=';
  const JPG = '/9j/4AAQSkZJRg==';
  const html = `<html><body><p>Hi</p><img src="data:image/png;base64,${PNG}" alt="a"><img alt="b" src="data:image/jpeg;base64,${JPG}"><img src="data:image/png;base64,${PNG}"><img src="https://a.example/r.png"></body></html>`;
  const pdf = { name: 'f.pdf', data: 'data:application/pdf;base64,JVBERi0=' };

  const decodeQP = (s: string) =>
    s
      .replace(/=\r\n/g, '')
      .replace(/=([0-9A-F]{2})/g, (_m, h) =>
        String.fromCharCode(parseInt(h, 16))
      );
  type Part = { type: string; headers: string; body: string; parts: Part[] };
  /** Small MIME reader: checks nesting the way a mail app would. */
  const read = (raw: string): Part => {
    const cut = raw.indexOf('\r\n\r\n');
    const headers = raw.slice(0, cut);
    const body = raw.slice(cut + 4);
    const type = /^Content-Type: ([^;\r\n]+)/im.exec(headers)![1];
    const boundary = /boundary="([^"]+)"/i.exec(headers)?.[1];
    if (!boundary) return { type, headers, body, parts: [] };
    expect(body).toContain(`--${boundary}--`);
    const parts = body
      .split(`--${boundary}--`)[0]
      .split(`--${boundary}\r\n`)
      .slice(1)
      .map(read);
    return { type, headers, body: '', parts };
  };
  const tree = (p: Part): string =>
    p.parts.length ? `${p.type}(${p.parts.map(tree).join(', ')})` : p.type;
  const all = (p: Part): Part[] => [p, ...p.parts.flatMap(all)];

  const check = (eml: string) => {
    const parts = all(read(eml));
    const htmlPart = parts.find((p) => p.type === 'text/html')!;
    const text = /base64/i.test(htmlPart.headers)
      ? atob(htmlPart.body.replace(/\s/g, ''))
      : decodeQP(htmlPart.body);
    expect(text).not.toContain('data:image');
    expect(text).toContain('https://a.example/r.png');
    const used = [...text.matchAll(/src="cid:([^"]+)"/g)].map((m) => m[1]);
    const images = parts.filter((p) => p.type.startsWith('image/'));
    const ids = images.map((p) => /^Content-ID: <(.+)>/im.exec(p.headers)![1]);
    // Same picture twice is sent once.
    expect(used).toEqual([ids[0], ids[1], ids[0]]);
    expect(images.map((p) => p.body.replace(/\s/g, ''))).toEqual([PNG, JPG]);
    images.forEach((p) =>
      expect(p.headers).toMatch(/Content-Disposition: inline/)
    );
  };

  it('travels inside a single draft, next to the HTML', async () => {
    const eml = await createEMLFile('', '', '', '', 'S', html);
    check(eml);
    expect(tree(read(eml))).toBe(
      'multipart/alternative(text/plain, multipart/related(text/html, image/png, image/jpeg))'
    );
  });

  it('sits beside PDF attachments', async () => {
    const eml = await createEMLFile('', '', '', '', 'S', html, [pdf]);
    check(eml);
    expect(tree(read(eml))).toBe(
      'multipart/mixed(multipart/alternative(text/plain, multipart/related(text/html, image/png, image/jpeg)), application/pdf)'
    );
  });

  it('travels inside bulk batches', () => {
    const { data } = createBCCBatchEML(
      'S',
      html,
      ['a@b.example'],
      [pdf],
      'eml'
    );
    const eml = new TextDecoder().decode(data);
    check(eml);
    expect(tree(read(eml))).toBe(
      'multipart/mixed(multipart/related(text/html, image/png, image/jpeg), application/pdf)'
    );
  });

  it('changes nothing for an email without uploaded images', async () => {
    const eml = await createEMLFile('', '', '', '', 'S', '<p>a</p>\n<p>b</p>');
    expect(tree(read(eml))).toBe(
      'multipart/alternative(text/plain, text/html)'
    );
    expect(eml.replace(/\r\n/g, '')).not.toContain('\n');
  });
});
