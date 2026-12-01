import test from 'node:test';
import assert from 'node:assert/strict';
import { getUiStrings } from '../i18n';
import {
  cleanInlineMarkdown,
  parseMarkdownDocument,
  parseMarkdownToChunks,
} from '../markdownParser';
import { renderBlocksToHtml, sanitizeHtml } from '../previewHtml';

test('cleanInlineMarkdown strips formatting while preserving readable text and snake_case', () => {
  const input =
    'Read **bold**, *italic*, ~~old~~, `my_var_name`, and [the docs](https://example.com/a?b=1).';
  const cleaned = cleanInlineMarkdown(input, true, 'en');
  assert.equal(
    cleaned,
    'Read bold, italic, old, my_var_name, and the docs.'
  );
});

test('cleanInlineMarkdown handles image alt text and HTML comments', () => {
  const input = 'Intro <!-- hidden --> ![Architecture diagram](arch.png) end.';
  assert.equal(
    cleanInlineMarkdown(input, true, 'es'),
    'Intro Imagen: Architecture diagram. end.'
  );
  assert.equal(cleanInlineMarkdown(input, false, 'es'), 'Intro end.');
});

test('parseMarkdownToChunks skips YAML frontmatter and horizontal rules', () => {
  const md = [
    '---',
    'title: My Note',
    'date: 2026-12-01',
    '---',
    '',
    '# Welcome',
    '',
    'First paragraph line one',
    'line two.',
    '',
    '---',
    '',
    'Second paragraph.',
  ].join('\n');

  const chunks = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'announce',
    readImageAlt: true,
    speechLang: 'en',
  });

  assert.deepEqual(chunks, [
    { text: 'Welcome', startLine: 5, endLine: 5 },
    { text: 'First paragraph line one line two.', startLine: 7, endLine: 8 },
    { text: 'Second paragraph.', startLine: 12, endLine: 12 },
  ]);
});

test('parseMarkdownToChunks handles fenced code blocks in announce, skip, and read modes', () => {
  const md = [
    'Before code.',
    '',
    '```python',
    'print("hello")',
    '```',
    '',
    'After code.',
  ].join('\n');

  const announcedEs = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'announce',
    readImageAlt: true,
    speechLang: 'es',
  });
  assert.equal(announcedEs[1].text, 'Bloque de código en python omitido.');
  assert.equal(announcedEs[1].startLine, 2);
  assert.equal(announcedEs[1].endLine, 4);

  const skipped = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'skip',
    readImageAlt: true,
    speechLang: 'en',
  });
  assert.deepEqual(
    skipped.map((c) => c.text),
    ['Before code.', 'After code.']
  );

  const read = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'read',
    readImageAlt: true,
    speechLang: 'en',
  });
  assert.equal(read[1].text, 'print("hello")');
});

test('parseMarkdownToChunks parses lists, blockquotes, and tables cleanly', () => {
  const md = [
    '- [x] Buy milk',
    '- [ ] Read **book**',
    '',
    '> Wise quote',
    '> second line',
    '',
    '| Name | Role |',
    '| --- | --- |',
    '| Ana | Dev |',
  ].join('\n');

  const chunks = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'skip',
    readImageAlt: true,
    speechLang: 'en',
  });

  assert.deepEqual(
    chunks.map((c) => c.text),
    ['Buy milk', 'Read book', 'Wise quote second line', 'Name, Role', 'Ana, Dev']
  );
});

test('parseMarkdownToChunks supports startFromLine and lineOffset', () => {
  const md = [
    '# Title',
    '',
    'Paragraph one.',
    '',
    'Paragraph two.',
  ].join('\n');

  const fromCursor = parseMarkdownToChunks(md, {
    codeBlockBehavior: 'skip',
    readImageAlt: true,
    speechLang: 'en',
    startFromLine: 3,
  });
  assert.deepEqual(fromCursor, [
    { text: 'Paragraph two.', startLine: 4, endLine: 4 },
  ]);

  const selection = parseMarkdownToChunks('Selected line.', {
    codeBlockBehavior: 'skip',
    readImageAlt: true,
    speechLang: 'en',
    lineOffset: 10,
  });
  assert.deepEqual(selection, [
    { text: 'Selected line.', startLine: 10, endLine: 10 },
  ]);
});

test('parseMarkdownDocument and renderBlocksToHtml link visual blocks to chunk indices and sanitize HTML', () => {
  const md = [
    '# Title',
    '',
    '```ts',
    'const x = 1;',
    '```',
    '',
    'Paragraph text.',
  ].join('\n');

  const parsed = parseMarkdownDocument(md, {
    codeBlockBehavior: 'skip',
    readImageAlt: true,
    speechLang: 'es',
  });

  assert.equal(parsed.chunks.length, 2);
  assert.equal(parsed.blocks.length, 3);
  assert.equal(parsed.blocks[0].chunkIndex, 0);
  assert.equal(parsed.blocks[1].chunkIndex, null);
  assert.equal(parsed.blocks[2].chunkIndex, 1);

  const html = renderBlocksToHtml(parsed.blocks, getUiStrings('es'));
  assert.ok(html.includes('data-chunk-index="0"'));
  assert.ok(html.includes('data-chunk-index="1"'));
  assert.ok(html.includes('Omitido al leer'));
  assert.equal(sanitizeHtml('<p onclick="alert(1)">ok</p><script>x()</script>'), '<p>ok</p>');
});
