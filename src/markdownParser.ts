import { getSpeechMessages, resolveUiLang, UiLang } from './i18n';

export type CodeBlockBehavior = 'announce' | 'skip' | 'read';

export interface ParseOptions {
  codeBlockBehavior: CodeBlockBehavior;
  readImageAlt: boolean;
  speechLang?: UiLang | string;
  startFromLine?: number;
  lineOffset?: number;
}

export interface MarkdownChunk {
  text: string;
  startLine: number;
  endLine: number;
}

export type PreviewBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'code'
  | 'table-row'
  | 'hr';

export interface PreviewBlock {
  kind: PreviewBlockKind;
  rawMarkdown: string;
  codeLang?: string;
  indent?: number;
  startLine: number;
  endLine: number;
  chunkIndex: number | null;
}

export interface ParsedMarkdownDocument {
  chunks: MarkdownChunk[];
  blocks: PreviewBlock[];
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const SETEXT_RE = /^\s{0,3}(=+|-+)\s*$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST_ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const LINK_REF_DEF_RE = /^\s{0,3}\[[^\]]+\]:\s+\S+/;
const TABLE_ROW_RE = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

/**
 * Cleans inline Markdown formatting into natural spoken text.
 */
export function cleanInlineMarkdown(
  raw: string,
  readImageAlt: boolean,
  speechLang: UiLang = 'en'
): string {
  const messages = getSpeechMessages(speechLang);
  let text = raw;

  text = text.replace(/<!--[\s\S]*?-->/g, ' ');

  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => {
    const trimmed = alt.trim();
    return readImageAlt && trimmed ? ` ${messages.imageWithAlt(trimmed)} ` : ' ';
  });
  text = text.replace(/!\[([^\]]*)\]\[[^\]]*\]/g, (_m, alt: string) => {
    const trimmed = alt.trim();
    return readImageAlt && trimmed ? ` ${messages.imageWithAlt(trimmed)} ` : ' ';
  });

  text = text.replace(/\[([^\]]+)\]\((?:[^()]+|\([^)]*\))*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  text = text.replace(/<(https?:\/\/[^>\s]+)>/gi, (_m, url: string) => simplifyUrl(url));
  text = text.replace(/`+([^`]+)`+/g, '$1');

  // Preserve snake_case identifiers when stripping underscore italics
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*([^*\n]+)\*/g, '$1');
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2');
  text = text.replace(/~~([^~]+)~~/g, '$1');

  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
  text = text.replace(/https?:\/\/[^\s)]+/gi, (url) => simplifyUrl(url));
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');

  return text.replace(/\s+/g, ' ').trim();
}

function simplifyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function cleanTableRow(line: string): string {
  const inner = line.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
  return inner
    .split('|')
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * Parses a Markdown document into speakable chunks and visual preview blocks.
 */
export function parseMarkdownDocument(
  markdown: string,
  options: ParseOptions
): ParsedMarkdownDocument {
  const speechLang = resolveUiLang(options.speechLang);
  const messages = getSpeechMessages(speechLang);
  const lineOffset = options.lineOffset ?? 0;
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const chunks: MarkdownChunk[] = [];
  const blocks: PreviewBlock[] = [];
  const startFromLine = options.startFromLine ?? 0;

  let i = 0;

  // Skip YAML frontmatter if at the very beginning of the file
  if (lineOffset === 0 && lines.length > 1 && lines[0].trim() === '---') {
    let endFm = -1;
    for (let j = 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t === '---' || t === '...') {
        endFm = j;
        break;
      }
    }
    if (endFm !== -1) {
      i = endFm + 1;
    }
  }

  let inHtmlComment = false;

  const pushEntry = (
    kind: PreviewBlockKind,
    rawMarkdown: string,
    spokenSource: string | null,
    startLine: number,
    endLine: number,
    isRawCode = false,
    codeLang?: string,
    indent?: number
  ) => {
    const absStart = startLine + lineOffset;
    const absEnd = endLine + lineOffset;
    let chunkIndex: number | null = null;

    if (spokenSource !== null) {
      const cleaned = isRawCode
        ? spokenSource.replace(/\s+/g, ' ').trim()
        : cleanInlineMarkdown(spokenSource, options.readImageAlt, speechLang);

      if (cleaned && (startFromLine <= 0 || absEnd >= startFromLine)) {
        chunkIndex = chunks.length;
        chunks.push({
          text: cleaned,
          startLine: absStart,
          endLine: absEnd,
        });
      }
    }

    blocks.push({
      kind,
      rawMarkdown,
      codeLang,
      indent,
      startLine: absStart,
      endLine: absEnd,
      chunkIndex,
    });
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inHtmlComment) {
      if (line.includes('-->')) {
        inHtmlComment = false;
      }
      i++;
      continue;
    }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) {
        inHtmlComment = true;
      }
      i++;
      continue;
    }

    if (!trimmed) {
      i++;
      continue;
    }

    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const codeLang = fenceMatch[2].trim().split(/\s+/)[0] || '';
      const startLine = i;
      const codeLines: string[] = [];
      i++;

      while (i < lines.length) {
        const closeMatch = lines[i].match(FENCE_RE);
        if (
          closeMatch &&
          closeMatch[1][0] === fenceChar &&
          closeMatch[1].length >= fenceLen &&
          !closeMatch[2].trim()
        ) {
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }

      const endLine = Math.min(i, lines.length - 1);
      if (i < lines.length) {
        i++;
      }

      const rawBlock = lines.slice(startLine, endLine + 1).join('\n');

      if (options.codeBlockBehavior === 'announce') {
        const notice = codeLang
          ? messages.codeBlockWithLang(codeLang)
          : messages.codeBlockGeneric;
        pushEntry('code', rawBlock, notice, startLine, endLine, true, codeLang);
      } else if (options.codeBlockBehavior === 'read') {
        pushEntry('code', rawBlock, codeLines.join(' '), startLine, endLine, true, codeLang);
      } else {
        pushEntry('code', rawBlock, null, startLine, endLine, true, codeLang);
      }
      continue;
    }

    if (LINK_REF_DEF_RE.test(line)) {
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      pushEntry('hr', line, null, i, i);
      i++;
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      pushEntry('heading', line, headingMatch[2], i, i);
      i++;
      continue;
    }

    if (TABLE_SEP_RE.test(line)) {
      i++;
      continue;
    }

    if (TABLE_ROW_RE.test(line)) {
      const rowText = cleanTableRow(line);
      pushEntry('table-row', line, rowText, i, i);
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const startLine = i;
      const quoteLines: string[] = [];
      const rawLines: string[] = [];
      while (i < lines.length) {
        const bqMatch = lines[i].match(BLOCKQUOTE_RE);
        if (!bqMatch) {
          break;
        }
        rawLines.push(lines[i]);
        if (bqMatch[1].trim()) {
          quoteLines.push(bqMatch[1].trim());
        }
        i++;
      }
      pushEntry('blockquote', rawLines.join('\n'), quoteLines.join(' '), startLine, i - 1);
      continue;
    }

    const listMatch = line.match(LIST_ITEM_RE);
    if (listMatch) {
      const startLine = i;
      const leadingSpaces = listMatch[1].replace(/\t/g, '  ').length;
      const indent = Math.floor(leadingSpaces / 2);
      const itemLines: string[] = [listMatch[3].trim()];
      const rawLines: string[] = [line.trimStart()];
      i++;

      while (i < lines.length) {
        const nextLine = lines[i];
        const nextTrimmed = nextLine.trim();
        if (
          !nextTrimmed ||
          LIST_ITEM_RE.test(nextLine) ||
          HEADING_RE.test(nextLine) ||
          FENCE_RE.test(nextLine) ||
          BLOCKQUOTE_RE.test(nextLine) ||
          HR_RE.test(nextLine)
        ) {
          break;
        }
        if (/^\s{2,}/.test(nextLine)) {
          rawLines.push(nextTrimmed);
          itemLines.push(nextTrimmed);
          i++;
        } else {
          break;
        }
      }

      pushEntry('list', rawLines.join('\n'), itemLines.join(' '), startLine, i - 1, false, undefined, indent);
      continue;
    }

    // Regular paragraph (and Setext heading detection)
    const startLine = i;
    const paraLines: string[] = [trimmed];
    i++;

    if (i < lines.length && SETEXT_RE.test(lines[i]) && !TABLE_SEP_RE.test(lines[i])) {
      const rawHeading = `${line}\n${lines[i]}`;
      pushEntry('heading', rawHeading, trimmed, startLine, i);
      i++;
      continue;
    }

    while (i < lines.length) {
      const nextLine = lines[i];
      const nextTrimmed = nextLine.trim();
      if (
        !nextTrimmed ||
        HEADING_RE.test(nextLine) ||
        FENCE_RE.test(nextLine) ||
        LIST_ITEM_RE.test(nextLine) ||
        BLOCKQUOTE_RE.test(nextLine) ||
        HR_RE.test(nextLine) ||
        TABLE_ROW_RE.test(nextLine) ||
        TABLE_SEP_RE.test(nextLine) ||
        LINK_REF_DEF_RE.test(nextLine) ||
        nextTrimmed.startsWith('<!--')
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i++;
    }

    pushEntry('paragraph', paraLines.join('\n'), paraLines.join(' '), startLine, i - 1);
  }

  return { chunks, blocks };
}

/**
 * Parses a Markdown document into speakable chunks with source line ranges.
 */
export function parseMarkdownToChunks(
  markdown: string,
  options: ParseOptions
): MarkdownChunk[] {
  return parseMarkdownDocument(markdown, options).chunks;
}
