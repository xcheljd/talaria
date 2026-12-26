/**
 * Shared email / MIME utilities.
 * Migrated from src/js/shared/emailUtils.js
 */

/** PDF attachment shape */
export interface PDFAttachment {
  name: string;
  data?: string; // data URL (data:application/pdf;base64,...)
}

/** BCC batch EML result */
export interface BCCBatchEMLResult {
  format: string;
  data: Uint8Array;
  filename: string;
}

/** Elements that start a new paragraph in the plain-text part. */
const PARAGRAPH_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
]);
/** Elements that only start a new line, so lists and tables stay compact. */
const LINE_TAGS = new Set(['br', 'li', 'tr']);
const SKIPPED_TAGS = new Set(['style', 'script', 'title', 'head']);

// Extract plain text from HTML for the text/plain part of EML. The input is
// usually the whole email document, so the head and stylesheet are left out.
export function extractPlainText(htmlBody: string): string {
  const doc = new DOMParser().parseFromString(htmlBody, 'text/html');
  let plainText = '';

  // Breaks never stack: ask for a line end or a blank line, add what's missing.
  const breakTo = (ending: string) => {
    plainText = plainText.replace(/ +$/, '');
    if (!plainText || plainText.endsWith(ending)) return;
    plainText += plainText.endsWith('\r\n') ? '\r\n' : ending;
  };

  const processNode = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      // Source indentation and line breaks aren't content in HTML.
      const text = (node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
      const atStart = !plainText || /[ \n]$/.test(plainText);
      plainText += atStart ? text.replace(/^ /, '') : text;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toLowerCase();
    if (SKIPPED_TAGS.has(tag)) return;

    const isParagraph = PARAGRAPH_TAGS.has(tag);
    if (isParagraph) breakTo('\r\n\r\n');
    else if (LINE_TAGS.has(tag)) breakTo('\r\n');

    node.childNodes.forEach(processNode);

    if (isParagraph) breakTo('\r\n\r\n');
    else if (tag === 'li' || tag === 'tr') breakTo('\r\n');
    else if ((tag === 'td' || tag === 'th') && !/\s$/.test(plainText))
      plainText += ' ';
  };
  processNode(doc.body);

  return plainText.trim() + '\r\n';
}

// RFC 2045 §6.7 caps encoded lines at 76 chars; we wrap at 75 so the
// soft-break "=" fits within the limit.
const QP_MAX_LINE = 75;

/** Encode a trailing space/tab so it survives transport (RFC 2045 rule 3). */
function escapeTrailingWhitespace(line: string): string {
  const last = line.slice(-1);
  if (last === ' ') return line.slice(0, -1) + '=20';
  if (last === '\t') return line.slice(0, -1) + '=09';
  return line;
}

// Quoted-printable encoder with UTF-8 support.
// Inserts soft line breaks ("=\r\n") so no encoded line exceeds 76 chars —
// the promotion HTML is effectively one huge line, and strict MTAs/clients
// wrap-and-corrupt over-long lines.
export function encodeQuotedPrintable(str: string): string {
  const utf8Bytes = new TextEncoder().encode(str);

  let result = '';
  let line = '';
  for (let i = 0; i < utf8Bytes.length; i++) {
    const byte = utf8Bytes[i];

    // Hard line breaks pass through and reset the line-length counter.
    if (byte === 10 || byte === 13) {
      result += escapeTrailingWhitespace(line) + String.fromCharCode(byte);
      line = '';
      continue;
    }

    let token: string;
    if (byte === 61) {
      token = '=3D';
    } else if (byte === 9) {
      token = '\t';
    } else if (byte < 32 || byte > 126) {
      token = '=' + byte.toString(16).toUpperCase().padStart(2, '0');
    } else {
      token = String.fromCharCode(byte);
    }

    if (line.length + token.length > QP_MAX_LINE) {
      result += line + '=\r\n';
      line = '';
    }
    line += token;
  }
  return result + line;
}

// Encode subject for non-ASCII characters (RFC 2047 - Encoded-words)
export function encodeSubject(subject: string): string {
  let isAscii = true;
  for (let i = 0; i < subject.length; i++) {
    if (subject.charCodeAt(i) > 127) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) {
    return subject;
  }

  // RFC 2047 §2 limits each encoded-word to 75 chars. The "=?UTF-8?B?...?="
  // wrapper is 12 chars, leaving 63 for base64, i.e. 45 input bytes per word.
  // Chunk on code-point boundaries and fold with CRLF + space.
  const MAX_BYTES_PER_WORD = 45;
  const encoder = new TextEncoder();
  const words: string[] = [];
  let chunkBytes: number[] = [];

  const flushChunk = () => {
    if (chunkBytes.length === 0) return;
    const binary = chunkBytes.map((b) => String.fromCodePoint(b)).join('');
    words.push(`=?UTF-8?B?${btoa(binary)}?=`);
    chunkBytes = [];
  };

  for (const char of subject) {
    const charBytes = encoder.encode(char);
    if (chunkBytes.length + charBytes.length > MAX_BYTES_PER_WORD) {
      flushChunk();
    }
    chunkBytes.push(...charBytes);
  }
  flushChunk();

  return words.join('\r\n ');
}

// Convert string to UTF-8 Base64 encoding (RFC 2045)
export function utf8ToBase64(str: string): string {
  const utf8Bytes = new TextEncoder().encode(str);
  const binaryString = Array.from(utf8Bytes, (byte) =>
    String.fromCodePoint(byte)
  ).join('');
  return btoa(binaryString);
}

/**
 * Make an unstructured header value (e.g. Subject) safe to interpolate into a
 * MIME header: collapse any CR/LF runs to a single space so a crafted value
 * cannot inject additional headers or split the header block. RFC 2047 encoding
 * (encodeSubject) does NOT cover this for ASCII subjects, which it returns
 * verbatim — so callers must sanitize before encoding.
 */
export function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

/**
 * Make a filename safe for interpolation into a quoted MIME header
 * parameter: strips CR/LF (header injection) and replaces double quotes
 * (which would terminate the quoted-string early).
 */
function sanitizeHeaderFilename(filename: string): string {
  return filename.replace(/[\r\n]+/g, ' ').replace(/"/g, "'");
}

// Encode filename for non-ASCII characters (RFC 2231)
export function encodeFilename(filename: string): string {
  const safe = sanitizeHeaderFilename(filename);
  let isAscii = true;
  for (let i = 0; i < safe.length; i++) {
    if (safe.charCodeAt(i) > 127) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) {
    return `filename="${safe}"`;
  }

  const encodedFilename = encodeURIComponent(safe);
  return `filename*=UTF-8''${encodedFilename}`;
}

// Basic email format validation
export function isValidEmail(email: string): boolean {
  const re =
    /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
  return re.test(String(email).toLowerCase());
}

/**
 * Split pasted recipient text into lowercase address tokens, duplicates kept.
 * Reads plain lists as well as what Outlook and other mail apps copy:
 * `John Smith <john@example.com>; "Doe, Jane" <jane@example.com>`.
 *
 * A display name is dropped, but anything beside it that looks like an address
 * (has an "@" or an inner dot) is kept, so a typo still shows up as invalid.
 */
export function tokenizeEmailList(list: string): string[] {
  const tokens: string[] = [];
  const split = (text: string) =>
    text
      .split(/[\s,;]+/)
      .map((t) =>
        t
          .toLowerCase()
          .replace(/^mailto:/, '')
          .trim()
      )
      .filter(Boolean);

  for (const segment of list.split(/[;\r\n]+/)) {
    let end = 0;
    for (const match of segment.matchAll(/<\s*([^<>\s]+)\s*>/g)) {
      const address = match[1].toLowerCase().replace(/^mailto:/, '');
      const before = segment.slice(end, match.index).replace(/"[^"]*"\s*$/, '');
      for (const token of split(before)) {
        const bare = token.replace(/^['"]+|['"]+$/g, '');
        if (bare !== address && /@|\.\w/.test(bare)) tokens.push(bare);
      }
      tokens.push(address);
      end = match.index + match[0].length;
    }
    tokens.push(...split(segment.slice(end)));
  }
  return tokens;
}

// Parse and normalize an email list string
export function parseEmailList(list: string): string[] {
  return [...new Set(tokenizeEmailList(list))];
}

// Default fallback used when no subject line is selected and no promo title is set
const DEFAULT_PROMO_SUBJECT = 'Promotion';

// Resolve the subject for a promotion email: prefer the selected subject line,
// then fall back to the promo title, then the generic default.
export function resolvePromoSubject(
  selectedSubjectLine: string | null | undefined,
  promoTitle: string | null | undefined
): string {
  return (
    selectedSubjectLine?.trim() || promoTitle?.trim() || DEFAULT_PROMO_SUBJECT
  );
}

/** Wrap base64 at 76 characters per line (RFC 2045). */
function wrapBase64(data: string): string {
  return (data.match(/.{1,76}/g) || []).join('\r\n');
}

interface InlineImage {
  cid: string;
  type: string;
  filename: string;
  base64: string;
}

/**
 * Pull embedded `data:` images out of the HTML and point it at `cid:` parts
 * instead. Outlook and Gmail don't show data: images; inline parts are what
 * they expect. The same picture used twice is sent once.
 */
function extractInlineImages(html: string): {
  html: string;
  images: InlineImage[];
} {
  const images = new Map<string, InlineImage>();
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).substring(2, 11)}`;
  const rewritten = html.replace(
    /(<img\b[^>]*?\ssrc=")data:(image\/[\w.+-]+);base64,([^"]+)"/gi,
    (_match, before: string, type: string, base64: string) => {
      const key = `${type},${base64}`;
      let image = images.get(key);
      if (!image) {
        const n = images.size + 1;
        const extension = type
          .replace(/^image\//i, '')
          .replace(/^jpeg$/i, 'jpg')
          .replace(/\+.*$/, '');
        image = {
          cid: `image${n}.${suffix}@talaria.local`,
          type,
          filename: `image${n}.${extension}`,
          base64,
        };
        images.set(key, image);
      }
      return `${before}cid:${image.cid}"`;
    }
  );
  return { html: rewritten, images: [...images.values()] };
}

/**
 * The HTML body as a MIME entity (headers + content), without the surrounding
 * boundary. With uploaded images it becomes a multipart/related group holding
 * the HTML and one inline part per image.
 */
function buildHtmlEntity(
  htmlBody: string,
  encoding: 'quoted-printable' | 'base64'
): string {
  const { html, images } = extractInlineImages(htmlBody);
  const normalized = html.replace(/\r?\n/g, '\r\n');
  const content =
    encoding === 'base64'
      ? wrapBase64(utf8ToBase64(normalized))
      : encodeQuotedPrintable(normalized);
  const htmlPart =
    `Content-Type: text/html; charset="utf-8"\r\n` +
    `Content-Transfer-Encoding: ${encoding}\r\n\r\n` +
    `${content}\r\n\r\n`;
  if (images.length === 0) return htmlPart;

  const boundary = `_000_REL_${Date.now().toString(16)}_${Math.random().toString(36).substring(2, 11)}_`;
  const imageParts = images.map(
    (image) =>
      `--${boundary}\r\n` +
      `Content-Type: ${image.type}; name="${image.filename}"\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `Content-ID: <${image.cid}>\r\n` +
      `Content-Disposition: inline; filename="${image.filename}"\r\n\r\n` +
      `${wrapBase64(image.base64)}\r\n\r\n`
  );
  return (
    `Content-Type: multipart/related; type="text/html"; boundary="${boundary}"\r\n\r\n` +
    `--${boundary}\r\n${htmlPart}${imageParts.join('')}--${boundary}--\r\n\r\n`
  );
}

// Core EML file generator for single-message with HTML + text parts and optional attachments
export async function createEMLFile(
  _fromName: string,
  _fromEmail: string,
  _to: string,
  _bcc: string,
  subject: string,
  htmlBody: string,
  attachments: PDFAttachment[] = []
): Promise<string> {
  // Generate boundary using Outlook-style format
  const timestamp = Date.now().toString(16);
  const boundary = `_000_DM6PR11MB2683${timestamp}DM6PR11MB2683namp_`;
  const altBoundary = `_000_ALT_${timestamp}_ALT_`;

  const hasAttachments = attachments && attachments.length > 0;

  let eml = `Subject: ${encodeSubject(sanitizeHeaderText(subject))}\r\n`;
  eml += `Content-Language: en-US\r\n`;
  eml += `MIME-Version: 1.0\r\n`;
  eml += `X-Unsent: 1\r\n`; // Mark as draft

  if (hasAttachments) {
    eml += `X-MS-Has-Attach: yes\r\n`;
    eml += `Content-Type: multipart/mixed; boundary="${boundary}"\r\n`;
    eml += `\r\n`;
    eml += `This is a multi-part message in MIME format.\r\n\r\n`;

    eml += `--${boundary}\r\n`;
    eml += `Content-Type: multipart/alternative; boundary="${altBoundary}"\r\n\r\n`;

    // Plain text part
    eml += `--${altBoundary}\r\n`;
    eml += `Content-Type: text/plain; charset="utf-8"\r\n`;
    eml += `Content-Transfer-Encoding: quoted-printable\r\n\r\n`;
    const plainTextContent = extractPlainText(htmlBody);
    eml += `${encodeQuotedPrintable(plainTextContent)}\r\n\r\n`;

    // HTML part
    eml += `--${altBoundary}\r\n`;
    eml += buildHtmlEntity(htmlBody, 'quoted-printable');

    // End alternative section
    eml += `--${altBoundary}--\r\n\r\n`;

    // Add attachments
    for (const pdf of attachments) {
      if (pdf.data) {
        const parts = pdf.data.split(',');
        if (parts.length === 2 && parts[0].includes('base64')) {
          const base64Data = parts[1];
          eml += `--${boundary}\r\n`;
          eml += `Content-Type: application/pdf; name="${sanitizeHeaderFilename(pdf.name)}"\r\n`;
          eml += `Content-Transfer-Encoding: base64\r\n`;
          eml += `Content-Disposition: attachment; ${encodeFilename(pdf.name)}\r\n\r\n`;
          const lines = base64Data.match(/.{1,76}/g) || [];
          eml += lines.join('\r\n');
          eml += `\r\n\r\n`;
        }
      }
    }

    eml += `--${boundary}--\r\n`;
  } else {
    eml += `X-MS-Has-Attach:\r\n`;
    eml += `Content-Type: multipart/alternative; boundary="${boundary}"\r\n`;
    eml += `\r\n`;

    // Plain text part
    eml += `--${boundary}\r\n`;
    eml += `Content-Type: text/plain; charset="utf-8"\r\n`;
    eml += `Content-Transfer-Encoding: quoted-printable\r\n\r\n`;
    const plainTextContent = extractPlainText(htmlBody);
    eml += `${encodeQuotedPrintable(plainTextContent)}\r\n\r\n`;

    // HTML part
    eml += `--${boundary}\r\n`;
    eml += buildHtmlEntity(htmlBody, 'quoted-printable');

    eml += `--${boundary}--\r\n`;
  }

  return eml;
}

/**
 * Format a promo date range for filenames. Reads every format the date picker
 * writes ("March 4", "March 4 - 10", "March 28 - April 2",
 * "Saturday, March 4th"); the year may be passed separately.
 */
export function formatDateRangeForFilename(
  dateRangeText: string,
  promoYear = ''
): string {
  if (!dateRangeText) return '';

  const monthMap: Record<string, string> = {
    January: 'Jan',
    February: 'Feb',
    March: 'Mar',
    April: 'Apr',
    May: 'May',
    June: 'Jun',
    July: 'Jul',
    August: 'Aug',
    September: 'Sep',
    October: 'Oct',
    November: 'Nov',
    December: 'Dec',
  };

  const rangeMatch = dateRangeText
    .trim()
    .match(
      /^(?:[A-Za-z]+,\s*)?([A-Za-z]+)\s+(\d+)(?:st|nd|rd|th)?(?:\s*-\s*(?:([A-Za-z]+)\s+)?(\d+))?(?:,?\s*(\d{4}))?$/
    );

  if (rangeMatch) {
    const [, startMonth, startDay, endMonth, endDay, textYear] = rangeMatch;
    const abbrev = (month: string) => monthMap[month] || month.substring(0, 3);
    const start = `${abbrev(startMonth)}${startDay}`;
    const end = endDay ? `-${abbrev(endMonth || startMonth)}${endDay}` : '';
    const year = textYear || promoYear.replace(/[^\d-]/g, '');
    return `${start}${end}${year ? `.${year}` : ''}`;
  }

  return dateRangeText.replace(/[^a-zA-Z0-9]/g, '').substring(0, 20);
}

/**
 * Shared name for every file of one bulk export: promo dates plus the time of
 * the export. The time keeps a new export from overwriting an earlier one, and
 * from mixing with its leftovers when it has fewer batches.
 */
export function batchFilenamePrefix(
  dateRange: string,
  promoYear: string,
  now: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return [
    'promo-batch',
    formatDateRangeForFilename(dateRange, promoYear),
    stamp,
  ]
    .filter(Boolean)
    .join('.');
}

// Create BCC batch EML file for bulk email operations
export function createBCCBatchEML(
  subject: string,
  htmlBody: string,
  recipients: string[],
  pdfAttachments: PDFAttachment[],
  format: 'eml' | 'emltpl',
  batchNumber: number = 1,
  filenamePrefix: string = 'promo-batch'
): BCCBatchEMLResult {
  // RFC 5322 §3.4 - Validate email addresses in BCC recipients
  const validRecipients = recipients.filter((email) => {
    if (!isValidEmail(email)) {
      console.warn(
        `Invalid email address skipped in batch ${batchNumber}: ${email}`
      );
      return false;
    }
    return true;
  });

  const boundary =
    '----=_NextPart_' +
    Date.now() +
    '_' +
    batchNumber +
    '_' +
    Math.random().toString(36).substring(2, 11);
  let emlContent = '';
  emlContent += `Subject: ${encodeSubject(sanitizeHeaderText(subject))}\r\n`;

  // Add Date header with slight offset per batch to ensure uniqueness
  const now = new Date(Date.now() + batchNumber * 1000);
  emlContent += `Date: ${now.toUTCString()}\r\n`;

  // Add unique Message-ID to prevent Outlook from treating files as duplicates
  const messageId = `<batch${batchNumber}.${Date.now()}.${Math.random()
    .toString(36)
    .substring(2, 11)}@talaria.local>`;
  emlContent += `Message-ID: ${messageId}\r\n`;

  // Add BCC recipients with RFC 822 compliant header folding
  if (validRecipients && validRecipients.length > 0) {
    emlContent += `Bcc: `;

    let currentLine = '';
    for (let i = 0; i < validRecipients.length; i++) {
      const recipient = validRecipients[i];
      const separator = i < validRecipients.length - 1 ? ', ' : '';
      const addition = recipient + separator;

      if (currentLine.length + addition.length > 900) {
        emlContent += currentLine + '\r\n ';
        currentLine = addition;
      } else {
        currentLine += addition;
      }
    }

    emlContent += currentLine + '\r\n';
  }

  emlContent += `MIME-Version: 1.0\r\n`;
  emlContent += `Content-Type: multipart/mixed; boundary="${boundary}"\r\n`;
  emlContent += `X-Unsent: 1\r\n`;
  emlContent += `X-Outlook-Template: 1\r\n`;
  emlContent += `Message-Class: IPM.Note\r\n`;
  emlContent += `X-Outlook-Message-Flag: \r\n`;
  emlContent += `X-Mailer: Microsoft Outlook 16.0\r\n`;
  emlContent += `X-Msg-Status: 00000000\r\n`;
  emlContent += `\r\n`;

  // RFC 2045 - MIME preamble
  emlContent += `This is a multi-part message in MIME format.\r\n\r\n`;

  // HTML body part (plus any uploaded images)
  emlContent += `--${boundary}\r\n`;
  emlContent += buildHtmlEntity(htmlBody, 'base64');

  // Add PDF attachments
  if (pdfAttachments && pdfAttachments.length > 0) {
    pdfAttachments.forEach((pdf) => {
      if (!pdf.data) {
        console.warn(
          `Skipping PDF ${pdf.name} - no data available (may need to re-upload)`
        );
        return;
      }

      const parts = pdf.data.split(',');
      if (parts.length !== 2 || !parts[0].includes('base64')) {
        console.error(`Invalid PDF data format for attachment (${pdf.name})`);
        return;
      }

      const base64Data = parts[1];

      if (!base64Data || base64Data.length === 0) {
        console.error(`Empty PDF data for attachment (${pdf.name})`);
        return;
      }

      emlContent += `--${boundary}\r\n`;
      emlContent += `Content-Type: application/pdf; name="${sanitizeHeaderFilename(pdf.name)}"\r\n`;
      emlContent += `Content-Transfer-Encoding: base64\r\n`;
      emlContent += `Content-Disposition: attachment; ${encodeFilename(pdf.name)}\r\n`;
      emlContent += `\r\n`;

      const lines = base64Data.match(/.{1,76}/g) || [];
      emlContent += lines.join('\r\n');
      emlContent += `\r\n\r\n`;
    });
  }

  emlContent += `--${boundary}--\r\n`;

  const paddedBatchNumber = batchNumber.toString().padStart(3, '0');

  return {
    format,
    data: new TextEncoder().encode(emlContent),
    filename: `${filenamePrefix}-${paddedBatchNumber}.${format}`,
  };
}
