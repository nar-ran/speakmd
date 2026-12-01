import * as crypto from 'crypto';
import MarkdownIt from 'markdown-it';
import { UiStrings } from './i18n';
import { CodeBlockBehavior, PreviewBlock } from './markdownParser';
import { PlaybackState } from './statusBar';
import { TtsEngineId, TtsVoice } from './tts/types';

export interface PreviewStatePayload {
  fileName: string;
  playbackState: PlaybackState;
  statusText: string;
  currentIndex: number;
  totalChunks: number;
  engine: TtsEngineId;
  selectedVoice: string;
  rate: number;
  codeBlockBehavior: CodeBlockBehavior;
  autoScroll: boolean;
  voices: TtsVoice[];
}

export interface PreviewDocumentOptions {
  cspSource: string;
  blocksHtml: string;
  state: PreviewStatePayload;
  strings: UiStrings;
}

const ICON_PLAY =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5-9-5.5z"/></svg>';
const ICON_PAUSE =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 3h3v10H4V3zm5 0h3v10H9V3z"/></svg>';
const ICON_STOP =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1"/></svg>';
const ICON_PREV =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3 3h2v10H3V3zm10 0L6.5 8 13 13V3z"/></svg>';
const ICON_NEXT =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11 3h2v10h-2V3zM3 3l6.5 5L3 13V3z"/></svg>';

export function createNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Basic defense-in-depth HTML sanitizer for rendered Markdown inside the Webview.
 */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<(object|embed|form|style|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(object|embed|meta|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

interface MdRenderer {
  render(src: string): string;
  renderInline(src: string): string;
}

function createMarkdownRenderer(resolveImageSrc?: (src: string) => string): MdRenderer {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: false,
  });

  if (resolveImageSrc) {
    const defaultImageRule =
      md.renderer.rules.image ||
      ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

    md.renderer.rules.image = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      const src = token.attrGet('src');
      if (typeof src === 'string') {
        token.attrSet('src', resolveImageSrc(src));
      }
      return defaultImageRule(tokens, idx, options, env, self);
    };
  }

  return md;
}

function renderInlineOrBlockMarkdown(
  rawMarkdown: string,
  md: MdRenderer
): string {
  return sanitizeHtml(md.render(rawMarkdown));
}

function renderTableRowCells(rawRow: string, isHeader: boolean, md: MdRenderer): string {
  const inner = rawRow.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
  const cells = inner.split('|').map((c) => c.trim());
  const tag = isHeader ? 'th' : 'td';
  return cells
    .map((cell) => {
      const clean = sanitizeHtml(md.renderInline(cell));
      return `<${tag}>${clean}</${tag}>`;
    })
    .join('');
}

/**
 * Converts parsed PreviewBlocks into interactive HTML blocks linked by data-chunk-index.
 */
export function renderBlocksToHtml(
  blocks: PreviewBlock[],
  strings: UiStrings,
  resolveImageSrc?: (src: string) => string
): string {
  if (blocks.length === 0) {
    return `<div class="empty-state">${escapeHtml(strings.previewEmptyDoc)}</div>`;
  }

  const md = createMarkdownRenderer(resolveImageSrc);
  const out: string[] = [];
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];

    // Group consecutive table rows into one clean <table>
    if (block.kind === 'table-row') {
      const tableRows: PreviewBlock[] = [];
      while (i < blocks.length && blocks[i].kind === 'table-row') {
        tableRows.push(blocks[i]);
        i++;
      }

      const rowsHtml = tableRows
        .map((row, rowIdx) => {
          const isHeader = rowIdx === 0;
          const chunkAttr =
            row.chunkIndex !== null ? ` data-chunk-index="${row.chunkIndex}"` : '';
          const rowClass =
            row.chunkIndex !== null ? 'tts-block is-readable' : 'tts-block is-muted';
          const cells = renderTableRowCells(row.rawMarkdown, isHeader, md);
          return `<tr class="${rowClass}"${chunkAttr}>${cells}</tr>`;
        })
        .join('');

      out.push(`<div class="table-wrap"><table><tbody>${rowsHtml}</tbody></table></div>`);
      continue;
    }

    const chunkAttr =
      block.chunkIndex !== null ? ` data-chunk-index="${block.chunkIndex}"` : '';
    const classes = ['tts-block', `kind-${block.kind}`];
    if (block.chunkIndex !== null) {
      classes.push('is-readable');
    } else {
      classes.push('is-muted');
    }

    const hintBadge =
      block.chunkIndex !== null
        ? `<span class="read-here-pill" aria-hidden="true">${ICON_PLAY}</span>`
        : '';

    let innerHtml = renderInlineOrBlockMarkdown(block.rawMarkdown, md);

    if (block.kind === 'code') {
      const langBadge = block.codeLang
        ? `<span class="code-lang-badge">${escapeHtml(block.codeLang)}</span>`
        : '';
      const skippedTag =
        block.chunkIndex === null
          ? `<span class="code-skipped-badge">${escapeHtml(strings.previewCodeSkippedBadge)}</span>`
          : '';
      innerHtml = `<div class="code-header">${langBadge}${skippedTag}</div>${innerHtml}`;
    }

    const indentClass =
      block.kind === 'list' && block.indent && block.indent > 0
        ? ` indent-${Math.min(block.indent, 4)}`
        : '';

    out.push(
      `<div class="${classes.join(' ')}${indentClass}"${chunkAttr} title="${
        block.chunkIndex !== null ? escapeHtml(strings.previewClickHint) : ''
      }">${hintBadge}<div class="block-content">${innerHtml}</div></div>`
    );

    i++;
  }

  return out.join('\n');
}

/**
 * Builds the complete HTML page for the Visual Markdown TTS Reader Webview.
 */
export function buildPreviewWebviewHtml(options: PreviewDocumentOptions): string {
  const { cspSource, blocksHtml, state, strings } = options;
  const nonce = createNonce();
  const initialStateJson = JSON.stringify(state).replace(/</g, '\\u003c');
  const stringsJson = JSON.stringify(strings).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(strings.previewTitle)}</title>
  <style nonce="${nonce}">
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      padding: 0;
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: var(--vscode-font-size, 14px);
      line-height: 1.65;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
    }

    /* Sticky Player & Controls Header */
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 50;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      backdrop-filter: blur(8px);
      padding: 12px 18px 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .toolbar-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      justify-content: space-between;
    }
    .doc-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .doc-title {
      font-weight: 600;
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 240px;
    }
    .status-pill {
      font-size: 12px;
      padding: 2px 9px;
      border-radius: 999px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      white-space: nowrap;
    }
    .transport-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    button {
      font-family: inherit;
      font-size: 12px;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 6px;
      padding: 5px 11px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.16));
      color: var(--vscode-button-secondaryForeground, var(--vscode-editor-foreground));
      transition: background 0.12s ease, opacity 0.12s ease;
    }
    button:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.28));
    }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      font-weight: 600;
    }
    button.primary:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    button:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .settings-grid {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 10px;
    }
    .control-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 110px;
    }
    .control-field.voice-field {
      flex: 1 1 200px;
      max-width: 300px;
    }
    .control-field label {
      font-size: 11px;
      opacity: 0.78;
      font-weight: 500;
    }
    select {
      font-family: inherit;
      font-size: 12px;
      background: var(--vscode-dropdown-background, var(--vscode-input-background));
      color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, rgba(128,128,128,0.3)));
      border-radius: 5px;
      padding: 4px 8px;
      height: 28px;
    }
    .checkbox-field {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      height: 28px;
      cursor: pointer;
      user-select: none;
      padding: 0 4px;
    }
    .progress-track {
      width: 100%;
      height: 3px;
      background: rgba(128, 128, 128, 0.18);
      border-radius: 2px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      width: 0%;
      background: var(--vscode-progressBar-background, var(--vscode-button-background));
      transition: width 0.2s ease;
    }

    /* Rendered Markdown Content */
    .reader-container {
      max-width: 820px;
      margin: 0 auto;
      padding: 22px 28px 64px;
    }
    .tts-block {
      position: relative;
      padding: 6px 12px 6px 14px;
      margin: 4px 0;
      border-left: 3px solid transparent;
      border-radius: 6px;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .tts-block.is-readable {
      cursor: pointer;
    }
    .tts-block.is-readable:hover {
      background: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.1));
    }
    .tts-block.is-active {
      background: var(--vscode-editor-findMatchHighlightBackground, rgba(255, 200, 0, 0.18));
      border-left-color: var(--vscode-textLink-foreground, var(--vscode-button-background));
    }
    .tts-block.is-muted {
      opacity: 0.72;
    }
    .tts-block.indent-1 { margin-left: 22px; }
    .tts-block.indent-2 { margin-left: 44px; }
    .tts-block.indent-3 { margin-left: 66px; }
    .tts-block.indent-4 { margin-left: 88px; }
    .read-here-pill {
      position: absolute;
      left: -18px;
      top: 50%;
      transform: translateY(-50%);
      font-size: 10px;
      opacity: 0;
      color: var(--vscode-textLink-foreground);
      transition: opacity 0.12s ease;
      pointer-events: none;
    }
    .tts-block.is-readable:hover .read-here-pill,
    .tts-block.is-active .read-here-pill {
      opacity: 0.9;
    }
    .block-content > :first-child {
      margin-top: 0;
    }
    .block-content > :last-child {
      margin-bottom: 0;
    }
    h1, h2, h3, h4, h5, h6 {
      line-height: 1.3;
      margin: 0.4em 0 0.2em;
    }
    h1 {
      font-size: 1.9em;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
      padding-bottom: 0.25em;
    }
    h2 {
      font-size: 1.5em;
    }
    h3 {
      font-size: 1.25em;
    }
    a {
      color: var(--vscode-textLink-foreground);
    }
    code {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.9em;
      background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.16));
      padding: 1px 5px;
      border-radius: 4px;
    }
    pre {
      font-family: var(--vscode-editor-font-family, monospace);
      background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.14));
      padding: 12px 14px;
      border-radius: 6px;
      overflow-x: auto;
      margin: 0;
    }
    pre code {
      background: transparent;
      padding: 0;
    }
    .code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
      font-size: 11px;
      opacity: 0.78;
    }
    .code-lang-badge {
      text-transform: uppercase;
      font-weight: 600;
      letter-spacing: 0.04em;
    }
    .code-skipped-badge {
      font-style: italic;
    }
    blockquote {
      margin: 0;
      padding: 4px 12px;
      border-left: 3px solid var(--vscode-textBlockQuote-border, rgba(128,128,128,0.45));
      background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.08));
      border-radius: 0 4px 4px 0;
    }
    ul, ol {
      margin: 0;
      padding-left: 22px;
    }
    hr {
      border: none;
      border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
      margin: 10px 0;
    }
    img {
      max-width: 100%;
      border-radius: 6px;
    }
    .table-wrap {
      overflow-x: auto;
      margin: 10px 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th, td {
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      padding: 7px 10px;
      text-align: left;
    }
    th {
      background: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.1));
      font-weight: 600;
    }
    tr.tts-block {
      border-left: none;
    }
    tr.tts-block.is-active td,
    tr.tts-block.is-active th {
      background: var(--vscode-editor-findMatchHighlightBackground, rgba(255, 200, 0, 0.22));
    }
    .empty-state {
      text-align: center;
      padding: 48px 16px;
      opacity: 0.7;
    }
  </style>
</head>
<body>
  <header class="toolbar">
    <div class="toolbar-row">
      <div class="doc-meta">
        <span class="doc-title" id="docTitle"></span>
        <span class="status-pill" id="statusPill"></span>
      </div>
      <div class="transport-controls">
        <button id="prevBtn" type="button" title="${escapeHtml(strings.previewPrev)}">${ICON_PREV}<span>${escapeHtml(strings.previewPrev)}</span></button>
        <button id="playPauseBtn" type="button" class="primary"><span id="playPauseIcon">${ICON_PLAY}</span><span id="playPauseLabel">${escapeHtml(strings.previewPlay)}</span></button>
        <button id="stopBtn" type="button" title="${escapeHtml(strings.previewStop)}">${ICON_STOP}<span>${escapeHtml(strings.previewStop)}</span></button>
        <button id="nextBtn" type="button" title="${escapeHtml(strings.previewNext)}"><span>${escapeHtml(strings.previewNext)}</span>${ICON_NEXT}</button>
      </div>
    </div>

    <div class="settings-grid">
      <div class="control-field">
        <label for="engineSelect">${escapeHtml(strings.previewEngineLabel)}</label>
        <select id="engineSelect">
          <option value="native">${escapeHtml(strings.engineNativeLabel)}</option>
          <option value="edge">${escapeHtml(strings.engineEdgeLabel)}</option>
        </select>
      </div>

      <div class="control-field">
        <label for="langSelect">${escapeHtml(strings.previewLangLabel)}</label>
        <select id="langSelect"></select>
      </div>

      <div class="control-field voice-field">
        <label for="voiceSelect">${escapeHtml(strings.previewVoiceLabel)}</label>
        <select id="voiceSelect"></select>
      </div>

      <div class="control-field">
        <label for="speedSelect">${escapeHtml(strings.previewSpeedLabel)}</label>
        <select id="speedSelect">
          <option value="0.75">0.75x</option>
          <option value="0.9">0.9x</option>
          <option value="1">1.0x</option>
          <option value="1.15">1.15x</option>
          <option value="1.25">1.25x</option>
          <option value="1.5">1.5x</option>
          <option value="1.75">1.75x</option>
          <option value="2">2.0x</option>
        </select>
      </div>

      <div class="control-field">
        <label for="codeSelect">${escapeHtml(strings.previewCodeLabel)}</label>
        <select id="codeSelect">
          <option value="announce">${escapeHtml(strings.previewCodeAnnounce)}</option>
          <option value="skip">${escapeHtml(strings.previewCodeSkip)}</option>
          <option value="read">${escapeHtml(strings.previewCodeRead)}</option>
        </select>
      </div>

      <label class="checkbox-field">
        <input type="checkbox" id="autoScrollCheck">
        <span>${escapeHtml(strings.previewAutoScrollLabel)}</span>
      </label>
    </div>

    <div class="progress-track">
      <div class="progress-fill" id="progressFill"></div>
    </div>
  </header>

  <main class="reader-container" id="readerContent">
    ${blocksHtml}
  </main>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let currentState = ${initialStateJson};
    const STRINGS = ${stringsJson};
    let selectedLangFilter = 'all';

    const ICON_PLAY_SVG = '${ICON_PLAY}';
    const ICON_PAUSE_SVG = '${ICON_PAUSE}';
    const docTitleEl = document.getElementById('docTitle');
    const statusPillEl = document.getElementById('statusPill');
    const playPauseBtn = document.getElementById('playPauseBtn');
    const playPauseIcon = document.getElementById('playPauseIcon');
    const playPauseLabel = document.getElementById('playPauseLabel');
    const stopBtn = document.getElementById('stopBtn');
    const prevBtn = document.getElementById('prevBtn');
    const nextBtn = document.getElementById('nextBtn');
    const engineSelect = document.getElementById('engineSelect');
    const langSelect = document.getElementById('langSelect');
    const voiceSelect = document.getElementById('voiceSelect');
    const speedSelect = document.getElementById('speedSelect');
    const codeSelect = document.getElementById('codeSelect');
    const autoScrollCheck = document.getElementById('autoScrollCheck');
    const progressFill = document.getElementById('progressFill');
    const readerContent = document.getElementById('readerContent');

    function getBaseLang(langCode) {
      return String(langCode || '').split(/[-_]/)[0].toLowerCase();
    }

    function formatLangLabel(base) {
      if (base === 'es') return 'Español (es)';
      if (base === 'en') return 'English (en)';
      if (base === 'pt') return 'Português (pt)';
      if (base === 'fr') return 'Français (fr)';
      if (base === 'de') return 'Deutsch (de)';
      return base ? base.toUpperCase() : 'Other';
    }

    function populateVoiceControls(state) {
      const voices = Array.isArray(state.voices) ? state.voices : [];
      const baseLangs = Array.from(new Set(voices.map((v) => getBaseLang(v.lang)).filter(Boolean))).sort();

      langSelect.innerHTML = '';
      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = STRINGS.previewLangAll;
      langSelect.appendChild(allOpt);

      for (const base of baseLangs) {
        const opt = document.createElement('option');
        opt.value = base;
        opt.textContent = formatLangLabel(base);
        langSelect.appendChild(opt);
      }

      if (selectedLangFilter !== 'all' && !baseLangs.includes(selectedLangFilter)) {
        selectedLangFilter = 'all';
      }
      langSelect.value = selectedLangFilter;

      const filtered = selectedLangFilter === 'all'
        ? voices
        : voices.filter((v) => getBaseLang(v.lang) === selectedLangFilter);

      voiceSelect.innerHTML = '';
      if (state.engine === 'native') {
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = STRINGS.previewVoiceDefault;
        voiceSelect.appendChild(defOpt);
      }

      for (const v of filtered) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.name + (v.lang ? ' (' + v.lang + ')' : '');
        voiceSelect.appendChild(opt);
      }

      const hasSelected = Array.from(voiceSelect.options).some((o) => o.value === state.selectedVoice);
      if (hasSelected) {
        voiceSelect.value = state.selectedVoice;
      } else if (voiceSelect.options.length > 0) {
        voiceSelect.selectedIndex = 0;
      }
    }

    function updateHighlight(state) {
      const activeIdx = state.playbackState === 'idle' ? -1 : state.currentIndex;
      const blocks = readerContent.querySelectorAll('[data-chunk-index]');
      let activeEl = null;

      for (const el of blocks) {
        const idx = Number(el.getAttribute('data-chunk-index'));
        if (idx === activeIdx) {
          el.classList.add('is-active');
          activeEl = el;
        } else {
          el.classList.remove('is-active');
        }
      }

      if (activeEl && state.autoScroll) {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    function applyState(state, refreshVoices = true) {
      currentState = state;
      docTitleEl.textContent = state.fileName || STRINGS.previewTitle;

      const isActive = state.playbackState !== 'idle';
      const total = Math.max(0, state.totalChunks || 0);
      const currentNum = Math.min(total, (state.currentIndex || 0) + 1);

      statusPillEl.textContent = state.statusText || '';
      if (state.playbackState === 'playing') {
        playPauseIcon.innerHTML = ICON_PAUSE_SVG;
        playPauseLabel.textContent = STRINGS.previewPause;
      } else if (state.playbackState === 'paused') {
        playPauseIcon.innerHTML = ICON_PLAY_SVG;
        playPauseLabel.textContent = STRINGS.previewResume;
      } else {
        playPauseIcon.innerHTML = ICON_PLAY_SVG;
        playPauseLabel.textContent = STRINGS.previewPlay;
      }

      playPauseBtn.disabled = total === 0;
      stopBtn.disabled = !isActive;
      prevBtn.disabled = !isActive || state.currentIndex <= 0;
      nextBtn.disabled = !isActive || state.currentIndex >= total - 1;

      const pct = isActive && total > 0 ? Math.round((currentNum / total) * 100) : 0;
      progressFill.style.width = pct + '%';

      engineSelect.value = state.engine;
      speedSelect.value = String(state.rate);
      if (!speedSelect.value) {
        const opt = document.createElement('option');
        opt.value = String(state.rate);
        opt.textContent = state.rate + 'x';
        speedSelect.appendChild(opt);
        speedSelect.value = String(state.rate);
      }
      codeSelect.value = state.codeBlockBehavior;
      autoScrollCheck.checked = Boolean(state.autoScroll);

      if (refreshVoices) {
        populateVoiceControls(state);
      }
      updateHighlight(state);
    }

    playPauseBtn.addEventListener('click', () => {
      if (currentState.playbackState === 'idle') {
        vscode.postMessage({ type: 'playAll' });
      } else {
        vscode.postMessage({ type: 'togglePause' });
      }
    });

    stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
    prevBtn.addEventListener('click', () => vscode.postMessage({ type: 'prev' }));
    nextBtn.addEventListener('click', () => vscode.postMessage({ type: 'next' }));

    engineSelect.addEventListener('change', () => {
      selectedLangFilter = 'all';
      vscode.postMessage({ type: 'setEngine', value: engineSelect.value });
    });

    langSelect.addEventListener('change', () => {
      selectedLangFilter = langSelect.value;
      populateVoiceControls(currentState);
      if (voiceSelect.options.length > 0 && voiceSelect.value !== currentState.selectedVoice) {
        vscode.postMessage({ type: 'setVoice', value: voiceSelect.value });
      }
    });

    voiceSelect.addEventListener('change', () => {
      vscode.postMessage({ type: 'setVoice', value: voiceSelect.value });
    });

    speedSelect.addEventListener('change', () => {
      vscode.postMessage({ type: 'setRate', value: Number(speedSelect.value) });
    });

    codeSelect.addEventListener('change', () => {
      vscode.postMessage({ type: 'setCodeBehavior', value: codeSelect.value });
    });

    autoScrollCheck.addEventListener('change', () => {
      vscode.postMessage({ type: 'setAutoScroll', value: autoScrollCheck.checked });
    });

    readerContent.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('a')) {
        return;
      }
      const block = target instanceof HTMLElement ? target.closest('[data-chunk-index]') : null;
      if (!block) {
        return;
      }
      const idx = Number(block.getAttribute('data-chunk-index'));
      if (!Number.isNaN(idx)) {
        vscode.postMessage({ type: 'playFromChunk', index: idx });
      }
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'state') {
        applyState(msg.state, Boolean(msg.refreshVoices));
      } else if (msg.type === 'document') {
        readerContent.innerHTML = msg.blocksHtml;
        applyState(msg.state, Boolean(msg.refreshVoices));
      }
    });

    applyState(currentState, true);
  </script>
</body>
</html>`;
}
