import * as path from 'path';
import * as vscode from 'vscode';
import { MarkdownHighlighter } from './highlighter';
import { resolveUiLang, UiLang, UiStrings } from './i18n';
import {
  CodeBlockBehavior,
  MarkdownChunk,
  parseMarkdownDocument,
  PreviewBlock,
} from './markdownParser';
import { PreviewStatePayload } from './previewHtml';
import { MarkdownPreviewPanel, PreviewActionMessage } from './previewPanel';
import { PlaybackState, StatusBarManager } from './statusBar';
import { EdgeTtsEngine } from './tts/edgeEngine';
import { NativeTtsEngine } from './tts/nativeEngine';
import { TtsEngine, TtsEngineId, TtsVoice } from './tts/types';

interface ExtensionConfig {
  engine: TtsEngineId;
  nativeVoice: string;
  edgeVoice: string;
  rate: number;
  codeBlockBehavior: CodeBlockBehavior;
  readImageAlt: boolean;
  highlightActiveLine: boolean;
  autoScroll: boolean;
}

/**
 * Coordinates Markdown parsing, TTS playback lifecycle, editor highlighting,
 * status bar controls, and the visual Markdown previewer.
 */
export class TtsController implements vscode.Disposable {
  private readonly nativeEngine = new NativeTtsEngine();
  private readonly edgeEngine = new EdgeTtsEngine();
  private readonly highlighter = new MarkdownHighlighter();
  private readonly statusBar: StatusBarManager;
  private readonly previewPanel: MarkdownPreviewPanel;

  private state: PlaybackState = 'idle';
  private chunks: MarkdownChunk[] = [];
  private currentIndex = 0;
  private activeDocumentUri: vscode.Uri | null = null;
  private previewDocumentUri: vscode.Uri | null = null;
  private lastMarkdownUri: vscode.Uri | null = null;
  private previewTotalChunks = 0;
  private playbackToken = 0;
  private voicesCache: Partial<Record<TtsEngineId, TtsVoice[]>> = {};
  private docUpdateTimer: NodeJS.Timeout | null = null;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly strings: UiStrings,
    private readonly uiLang: UiLang
  ) {
    this.statusBar = new StatusBarManager(strings);
    this.previewPanel = new MarkdownPreviewPanel(strings, (msg) =>
      this.handlePreviewAction(msg)
    );

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && editor.document.languageId === 'markdown') {
          this.lastMarkdownUri = editor.document.uri;
        }
        this.refreshUi();
        if (
          editor &&
          editor.document.languageId === 'markdown' &&
          this.previewPanel.isOpen &&
          this.state === 'idle'
        ) {
          void this.refreshPreviewDocument(editor.document, false);
        }
      }),
      vscode.window.tabGroups.onDidChangeTabs(() => {
        this.refreshUi();
      }),
      vscode.workspace.onDidOpenTextDocument((doc) => {
        if (doc.languageId === 'markdown' && (doc.uri.scheme === 'file' || doc.uri.scheme === 'untitled')) {
          this.lastMarkdownUri = doc.uri;
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (
          this.previewPanel.isOpen &&
          this.previewDocumentUri?.toString() === event.document.uri.toString() &&
          this.state === 'idle'
        ) {
          if (this.docUpdateTimer) {
            clearTimeout(this.docUpdateTimer);
          }
          this.docUpdateTimer = setTimeout(() => {
            void this.refreshPreviewDocument(event.document, false);
          }, 250);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('speakmd')) {
          void this.handleConfigChange();
        }
      })
    );

    this.refreshUi();
  }

  private getConfig(): ExtensionConfig {
    const cfg = vscode.workspace.getConfiguration('speakmd');
    return {
      engine: cfg.get<TtsEngineId>('engine', 'native'),
      nativeVoice: cfg.get<string>('nativeVoice', ''),
      edgeVoice: cfg.get<string>('edgeVoice', 'es-MX-DaliaNeural'),
      rate: cfg.get<number>('rate', 1.0),
      codeBlockBehavior: cfg.get<CodeBlockBehavior>('codeBlockBehavior', 'announce'),
      readImageAlt: cfg.get<boolean>('readImageAlt', true),
      highlightActiveLine: cfg.get<boolean>('highlightActiveLine', true),
      autoScroll: cfg.get<boolean>('autoScroll', true),
    };
  }

  private getActiveEngine(engineId: TtsEngineId): TtsEngine {
    return engineId === 'edge' ? this.edgeEngine : this.nativeEngine;
  }

  private getSelectedVoiceName(cfg: ExtensionConfig): string {
    return cfg.engine === 'edge' ? cfg.edgeVoice : cfg.nativeVoice;
  }

  private getShortVoiceLabel(cfg: ExtensionConfig): string {
    const raw = this.getSelectedVoiceName(cfg);
    if (!raw) {
      return '';
    }
    if (cfg.engine === 'edge') {
      const m = raw.match(/^[a-z]{2}-[A-Z]{2}-([A-Za-z]+?)(?:Neural)?$/);
      return m ? m[1] : raw;
    }
    return raw.replace(/^Microsoft\s+/i, '').replace(/\s+Desktop$/i, '');
  }

  private inferSpeechLang(cfg: ExtensionConfig): UiLang {
    const voice = this.getSelectedVoiceName(cfg);
    if (voice.toLowerCase().startsWith('es-')) {
      return 'es';
    }
    if (voice.toLowerCase().startsWith('en-')) {
      return 'en';
    }
    const cached = this.voicesCache[cfg.engine];
    if (cached && voice) {
      const found = cached.find((v) => v.id === voice);
      if (found) {
        return resolveUiLang(found.lang);
      }
    }
    return this.uiLang;
  }

  private async ensureVoicesLoaded(engineId: TtsEngineId): Promise<TtsVoice[]> {
    const existing = this.voicesCache[engineId];
    if (existing && existing.length > 0) {
      return existing;
    }
    try {
      const voices = await this.getActiveEngine(engineId).listVoices();
      this.voicesCache[engineId] = voices;
      return voices;
    } catch {
      return [];
    }
  }

  private getMarkdownEditor(): vscode.TextEditor | undefined {
    const active = vscode.window.activeTextEditor;
    if (active && active.document.languageId === 'markdown') {
      return active;
    }
    return vscode.window.visibleTextEditors.find(
      (ed) => ed.document.languageId === 'markdown'
    );
  }

  private isMarkdownTabActive(): boolean {
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!activeTab) {
      return false;
    }
    if (activeTab.input instanceof vscode.TabInputWebview) {
      return (
        activeTab.input.viewType.includes('markdown.preview') ||
        activeTab.input.viewType.includes('speakmdPreview')
      );
    }
    if (activeTab.input instanceof vscode.TabInputText) {
      return /\.(md|markdown|mdx)$/i.test(activeTab.input.uri.fsPath);
    }
    return false;
  }

  private async resolveTargetDocument(): Promise<vscode.TextDocument | undefined> {
    const editor = this.getMarkdownEditor();
    if (editor) {
      this.lastMarkdownUri = editor.document.uri;
      return editor.document;
    }

    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (activeTab?.input instanceof vscode.TabInputText) {
      try {
        const doc = await vscode.workspace.openTextDocument(activeTab.input.uri);
        if (doc.languageId === 'markdown') {
          this.lastMarkdownUri = doc.uri;
          return doc;
        }
      } catch {
        // Ignore open errors
      }
    }

    // When VS Code's built-in Markdown Preview is focused, match its tab label against open Markdown docs/tabs
    if (
      activeTab?.input instanceof vscode.TabInputWebview &&
      activeTab.input.viewType.includes('markdown.preview')
    ) {
      const label = activeTab.label || '';
      const openMdDocs = vscode.workspace.textDocuments.filter(
        (d) => d.languageId === 'markdown' && (d.uri.scheme === 'file' || d.uri.scheme === 'untitled')
      );
      const labelMatch = openMdDocs.find((d) =>
        label.includes(path.basename(d.fileName))
      );
      if (labelMatch) {
        this.lastMarkdownUri = labelMatch.uri;
        return labelMatch;
      }

      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          if (tab.input instanceof vscode.TabInputText) {
            const base = path.basename(tab.input.uri.fsPath);
            if (/\.(md|markdown|mdx)$/i.test(base) && label.includes(base)) {
              const doc = await vscode.workspace.openTextDocument(tab.input.uri);
              this.lastMarkdownUri = doc.uri;
              return doc;
            }
          }
        }
      }

      if (openMdDocs.length > 0) {
        this.lastMarkdownUri = openMdDocs[0].uri;
        return openMdDocs[0];
      }
    }

    const uri = this.activeDocumentUri ?? this.previewDocumentUri ?? this.lastMarkdownUri;
    if (uri) {
      try {
        return await vscode.workspace.openTextDocument(uri);
      } catch {
        return undefined;
      }
    }

    const anyOpenMd = vscode.workspace.textDocuments.find(
      (d) => d.languageId === 'markdown' && (d.uri.scheme === 'file' || d.uri.scheme === 'untitled')
    );
    return anyOpenMd;
  }

  private async updateContextKeys(): Promise<void> {
    const isActive = this.state !== 'idle';
    const isPaused = this.state === 'paused';
    await vscode.commands.executeCommand('setContext', 'speakmd.isActive', isActive);
    await vscode.commands.executeCommand('setContext', 'speakmd.isPaused', isPaused);
  }

  private buildPreviewState(cfg: ExtensionConfig, fileName: string): PreviewStatePayload {
    const total = this.state === 'idle' ? this.previewTotalChunks : this.chunks.length;
    const currentNum = Math.min(total, this.currentIndex + 1);

    let statusText: string;
    if (this.state === 'playing') {
      statusText = this.strings.previewPlayingStatus(currentNum, total);
    } else if (this.state === 'paused') {
      statusText = this.strings.previewPausedStatus(currentNum, total);
    } else {
      statusText = this.strings.previewReadyStatus(total);
    }

    return {
      fileName,
      playbackState: this.state,
      statusText,
      currentIndex: this.currentIndex,
      totalChunks: total,
      engine: cfg.engine,
      selectedVoice: this.getSelectedVoiceName(cfg),
      rate: cfg.rate,
      codeBlockBehavior: cfg.codeBlockBehavior,
      autoScroll: cfg.autoScroll,
      voices: this.voicesCache[cfg.engine] ?? [],
    };
  }

  private syncPreviewState(refreshVoices = false): void {
    if (!this.previewPanel.isOpen) {
      return;
    }
    const cfg = this.getConfig();
    const docUri = this.activeDocumentUri ?? this.previewDocumentUri;
    const fileName = docUri ? path.basename(docUri.fsPath) : this.strings.previewTitle;
    this.previewPanel.syncState(this.buildPreviewState(cfg, fileName), refreshVoices);
  }

  private refreshUi(refreshPreviewVoices = false): void {
    const cfg = this.getConfig();
    const activeEditor = vscode.window.activeTextEditor;
    const isMarkdownVisible =
      activeEditor?.document.languageId === 'markdown' ||
      this.previewPanel.isOpen ||
      this.isMarkdownTabActive();

    this.statusBar.update({
      state: this.state,
      currentIndex: this.currentIndex,
      totalChunks: this.chunks.length,
      rate: cfg.rate,
      engine: cfg.engine,
      voiceLabel: this.getShortVoiceLabel(cfg),
      isMarkdownVisible,
    });

    this.syncPreviewState(refreshPreviewVoices);
    void this.updateContextKeys();
  }

  private async handleConfigChange(): Promise<void> {
    const cfg = this.getConfig();
    const engine = this.getActiveEngine(cfg.engine);
    void engine.setRate(cfg.rate);
    await this.ensureVoicesLoaded(cfg.engine);

    if (this.previewPanel.isOpen && this.state === 'idle' && this.previewDocumentUri) {
      try {
        const doc = await vscode.workspace.openTextDocument(this.previewDocumentUri);
        await this.refreshPreviewDocument(doc, true);
        return;
      } catch {
        // Fallback to state sync
      }
    }
    this.refreshUi(true);
  }

  private parseDocumentForCurrentConfig(
    document: vscode.TextDocument,
    startFromLine = 0
  ): { chunks: MarkdownChunk[]; blocks: PreviewBlock[]; cfg: ExtensionConfig } {
    const cfg = this.getConfig();
    const parsed = parseMarkdownDocument(document.getText(), {
      codeBlockBehavior: cfg.codeBlockBehavior,
      readImageAlt: cfg.readImageAlt,
      speechLang: this.inferSpeechLang(cfg),
      startFromLine,
      lineOffset: 0,
    });
    return { ...parsed, cfg };
  }

  private async refreshPreviewDocument(
    document: vscode.TextDocument,
    refreshVoices: boolean
  ): Promise<void> {
    if (!this.previewPanel.isOpen) {
      return;
    }
    const cfg = this.getConfig();
    await this.ensureVoicesLoaded(cfg.engine);
    const { chunks, blocks } = this.parseDocumentForCurrentConfig(document, 0);
    this.previewDocumentUri = document.uri;
    this.previewTotalChunks = chunks.length;
    const state = this.buildPreviewState(cfg, path.basename(document.fileName));
    this.previewPanel.updateDocument(document, blocks, state, refreshVoices);
  }

  public async openPreview(): Promise<void> {
    const doc = await this.resolveTargetDocument();
    if (!doc) {
      vscode.window.showInformationMessage(this.strings.noMarkdownEditor);
      return;
    }

    const cfg = this.getConfig();
    await this.ensureVoicesLoaded(cfg.engine);
    const { chunks, blocks } = this.parseDocumentForCurrentConfig(doc, 0);

    this.previewDocumentUri = doc.uri;
    this.previewTotalChunks = chunks.length;

    const state = this.buildPreviewState(cfg, path.basename(doc.fileName));
    this.previewPanel.open(doc, blocks, state);
    this.refreshUi(true);
  }

  private async handlePreviewAction(msg: PreviewActionMessage): Promise<void> {
    switch (msg.type) {
      case 'playAll':
        await this.readPreviewDocumentFromIndex(0);
        break;
      case 'togglePause':
        await this.togglePause();
        break;
      case 'stop':
        await this.stop();
        break;
      case 'prev':
        await this.previousChunk();
        break;
      case 'next':
        await this.nextChunk();
        break;
      case 'playFromChunk':
        await this.readPreviewDocumentFromIndex(msg.index);
        break;
      case 'setEngine': {
        const wasPlaying = this.state === 'playing';
        const resumeLine = this.chunks[this.currentIndex]?.startLine ?? 0;
        const doc = await this.resolveTargetDocument();
        if (this.state !== 'idle') {
          await this.stop();
        }
        await vscode.workspace
          .getConfiguration('speakmd')
          .update('engine', msg.value, vscode.ConfigurationTarget.Global);
        await this.ensureVoicesLoaded(msg.value);
        this.refreshUi(true);
        if (wasPlaying && doc) {
          await this.startReading(doc, doc.getText(), resumeLine, 0);
        }
        break;
      }
      case 'setVoice': {
        const cfg = this.getConfig();
        const key = cfg.engine === 'edge' ? 'edgeVoice' : 'nativeVoice';
        await vscode.workspace
          .getConfiguration('speakmd')
          .update(key, msg.value, vscode.ConfigurationTarget.Global);
        this.refreshUi(false);
        break;
      }
      case 'setRate': {
        await vscode.workspace
          .getConfiguration('speakmd')
          .update('rate', msg.value, vscode.ConfigurationTarget.Global);
        const cfg = this.getConfig();
        await this.getActiveEngine(cfg.engine).setRate(msg.value);
        this.refreshUi(false);
        break;
      }
      case 'setCodeBehavior': {
        await vscode.workspace
          .getConfiguration('speakmd')
          .update('codeBlockBehavior', msg.value, vscode.ConfigurationTarget.Global);
        const doc = await this.resolveTargetDocument();
        if (doc && this.state === 'idle') {
          await this.refreshPreviewDocument(doc, false);
        }
        break;
      }
      case 'setAutoScroll': {
        await vscode.workspace
          .getConfiguration('speakmd')
          .update('autoScroll', msg.value, vscode.ConfigurationTarget.Global);
        this.refreshUi(false);
        break;
      }
    }
  }

  private async readPreviewDocumentFromIndex(chunkIndex: number): Promise<void> {
    const doc = await this.resolveTargetDocument();
    if (!doc) {
      vscode.window.showInformationMessage(this.strings.noMarkdownEditor);
      return;
    }

    const cfg = this.getConfig();
    await this.ensureVoicesLoaded(cfg.engine);
    const { chunks, blocks } = this.parseDocumentForCurrentConfig(doc, 0);
    if (chunks.length === 0) {
      vscode.window.showInformationMessage(this.strings.nothingToRead);
      return;
    }

    const safeIndex = Math.max(0, Math.min(chunkIndex, chunks.length - 1));
    await this.stop();

    this.activeDocumentUri = doc.uri;
    this.previewDocumentUri = doc.uri;
    this.previewTotalChunks = chunks.length;
    this.chunks = chunks;
    this.currentIndex = safeIndex;
    this.state = 'playing';

    if (this.previewPanel.isOpen) {
      this.previewPanel.updateDocument(
        doc,
        blocks,
        this.buildPreviewState(cfg, path.basename(doc.fileName)),
        false
      );
    }

    this.refreshUi();
    void this.runPlaybackLoop(++this.playbackToken);
  }

  public async readFile(): Promise<void> {
    const doc = await this.resolveTargetDocument();
    if (!doc) {
      vscode.window.showInformationMessage(this.strings.noMarkdownEditor);
      return;
    }
    await this.startReading(doc, doc.getText(), 0, 0);
  }

  public async readFromCursor(): Promise<void> {
    const editor = this.getMarkdownEditor();
    if (!editor) {
      vscode.window.showInformationMessage(this.strings.noMarkdownEditor);
      return;
    }
    const cursorLine = editor.selection.active.line;
    await this.startReading(editor.document, editor.document.getText(), cursorLine, 0);
  }

  public async readSelection(): Promise<void> {
    const editor = this.getMarkdownEditor();
    if (!editor) {
      vscode.window.showInformationMessage(this.strings.noMarkdownEditor);
      return;
    }
    const selection = editor.selection;
    if (selection.isEmpty) {
      vscode.window.showInformationMessage(this.strings.noSelection);
      return;
    }
    const selectedText = editor.document.getText(selection);
    await this.startReading(editor.document, selectedText, 0, selection.start.line);
  }

  private async startReading(
    document: vscode.TextDocument,
    text: string,
    startFromLine: number,
    lineOffset: number
  ): Promise<void> {
    const cfg = this.getConfig();
    await this.ensureVoicesLoaded(cfg.engine);

    const parsed = parseMarkdownDocument(text, {
      codeBlockBehavior: cfg.codeBlockBehavior,
      readImageAlt: cfg.readImageAlt,
      speechLang: this.inferSpeechLang(cfg),
      startFromLine,
      lineOffset,
    });

    if (parsed.chunks.length === 0) {
      vscode.window.showInformationMessage(this.strings.nothingToRead);
      return;
    }

    await this.stop();

    this.activeDocumentUri = document.uri;
    this.chunks = parsed.chunks;
    this.currentIndex = 0;
    this.state = 'playing';

    if (this.previewPanel.isOpen && startFromLine === 0 && lineOffset === 0) {
      this.previewDocumentUri = document.uri;
      this.previewTotalChunks = parsed.chunks.length;
      this.previewPanel.updateDocument(
        document,
        parsed.blocks,
        this.buildPreviewState(cfg, path.basename(document.fileName)),
        false
      );
    }

    this.refreshUi();
    void this.runPlaybackLoop(++this.playbackToken);
  }

  private async runPlaybackLoop(token: number): Promise<void> {
    while (token === this.playbackToken && this.currentIndex < this.chunks.length) {
      const cfg = this.getConfig();
      const engine = this.getActiveEngine(cfg.engine);
      const voice = this.getSelectedVoiceName(cfg);
      const chunk = this.chunks[this.currentIndex];

      this.refreshUi();
      if (this.activeDocumentUri) {
        this.highlighter.highlight(
          this.activeDocumentUri,
          chunk.startLine,
          chunk.endLine,
          cfg.highlightActiveLine,
          cfg.autoScroll
        );
      }

      const nextChunk = this.chunks[this.currentIndex + 1];
      if (nextChunk && engine.prefetch) {
        engine.prefetch(nextChunk.text, { voice, rate: cfg.rate });
      }

      try {
        await engine.speak(chunk.text, { voice, rate: cfg.rate });
      } catch (err) {
        if (token !== this.playbackToken) {
          return;
        }
        await this.handlePlaybackError(err, cfg.engine);
        return;
      }

      if (token !== this.playbackToken) {
        return;
      }

      this.currentIndex++;
    }

    if (token === this.playbackToken) {
      await this.stop();
    }
  }

  private async handlePlaybackError(err: unknown, engineId: TtsEngineId): Promise<void> {
    await this.stop();
    const message = err instanceof Error ? err.message : String(err);

    if (engineId === 'edge') {
      const action = await vscode.window.showErrorMessage(
        `${this.strings.edgeNetworkError} (${message})`,
        this.strings.switchToNativeAction
      );
      if (action === this.strings.switchToNativeAction) {
        await vscode.workspace
          .getConfiguration('speakmd')
          .update('engine', 'native', vscode.ConfigurationTarget.Global);
      }
      return;
    }

    vscode.window.showErrorMessage(this.strings.ttsError(message));
  }

  public async togglePause(): Promise<void> {
    if (this.state === 'idle') {
      return;
    }
    const cfg = this.getConfig();
    const engine = this.getActiveEngine(cfg.engine);

    if (this.state === 'playing') {
      this.state = 'paused';
      await engine.pause();
    } else {
      this.state = 'playing';
      await engine.resume();
    }
    this.refreshUi();
  }

  public async stop(): Promise<void> {
    this.playbackToken++;
    this.state = 'idle';
    this.chunks = [];
    this.currentIndex = 0;
    this.activeDocumentUri = null;
    this.highlighter.clear();

    await Promise.all([this.nativeEngine.stop(), this.edgeEngine.stop()]);
    this.refreshUi();
  }

  public async nextChunk(): Promise<void> {
    if (this.state === 'idle' || this.currentIndex >= this.chunks.length - 1) {
      return;
    }
    await this.jumpToIndex(this.currentIndex + 1);
  }

  public async previousChunk(): Promise<void> {
    if (this.state === 'idle') {
      return;
    }
    const target = Math.max(0, this.currentIndex - 1);
    await this.jumpToIndex(target);
  }

  private async jumpToIndex(targetIndex: number): Promise<void> {
    const cfg = this.getConfig();
    const engine = this.getActiveEngine(cfg.engine);

    const token = ++this.playbackToken;
    await engine.stop();

    if (token !== this.playbackToken) {
      return;
    }

    this.currentIndex = targetIndex;
    this.state = 'playing';
    this.refreshUi();
    void this.runPlaybackLoop(token);
  }

  public async selectEngine(): Promise<void> {
    const cfg = this.getConfig();
    const items: Array<vscode.QuickPickItem & { engineId: TtsEngineId }> = [
      {
        label: `$(desktop-download) ${this.strings.engineNativeLabel}`,
        description: cfg.engine === 'native' ? this.strings.currentBadge : undefined,
        detail: this.strings.engineNativeDesc,
        engineId: 'native',
      },
      {
        label: `$(cloud) ${this.strings.engineEdgeLabel}`,
        description: cfg.engine === 'edge' ? this.strings.currentBadge : undefined,
        detail: this.strings.engineEdgeDesc,
        engineId: 'edge',
      },
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: this.strings.selectEngineTitle,
      placeHolder: this.strings.selectEngineTitle,
    });

    if (!picked) {
      return;
    }

    const wasPlaying = this.state === 'playing';
    const docUri = this.activeDocumentUri;
    const resumeLine = this.chunks[this.currentIndex]?.startLine ?? 0;

    if (this.state !== 'idle') {
      await this.stop();
    }

    await vscode.workspace
      .getConfiguration('speakmd')
      .update('engine', picked.engineId, vscode.ConfigurationTarget.Global);
    await this.ensureVoicesLoaded(picked.engineId);
    this.refreshUi(true);

    if (wasPlaying && docUri) {
      const doc = await vscode.workspace.openTextDocument(docUri);
      await this.startReading(doc, doc.getText(), resumeLine, 0);
    }
  }

  public async selectVoice(): Promise<void> {
    const cfg = this.getConfig();
    const engine = this.getActiveEngine(cfg.engine);

    const voices = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: this.strings.loadingVoices,
      },
      () => engine.listVoices()
    );

    this.voicesCache[cfg.engine] = voices;

    if (voices.length === 0) {
      vscode.window.showWarningMessage(this.strings.noVoicesFound);
      return;
    }

    const currentVoice = this.getSelectedVoiceName(cfg);
    const switchItem: vscode.QuickPickItem & { voiceId?: string; isSwitchEngine?: boolean } = {
      label: `$(arrow-swap) ${this.strings.switchEngineAction}`,
      description: cfg.engine === 'edge' ? 'Edge Neural' : 'Native OS',
      isSwitchEngine: true,
    };
    const items: Array<vscode.QuickPickItem & { voiceId?: string; isSwitchEngine?: boolean }> = [
      switchItem,
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      ...voices.map((v) => ({
        label: v.name,
        description: v.id === currentVoice ? `${v.lang} · ${this.strings.currentBadge}` : v.lang,
        detail: v.gender,
        voiceId: v.id,
      })),
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: `${this.strings.selectVoiceTitle} (${cfg.engine === 'edge' ? 'Edge Neural' : 'OS'})`,
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!picked) {
      return;
    }

    if (picked.isSwitchEngine) {
      await this.selectEngine();
      return;
    }

    if (!picked.voiceId) {
      return;
    }

    const settingKey = cfg.engine === 'edge' ? 'edgeVoice' : 'nativeVoice';
    await vscode.workspace
      .getConfiguration('speakmd')
      .update(settingKey, picked.voiceId, vscode.ConfigurationTarget.Global);
    this.refreshUi();
  }

  public async changeSpeed(): Promise<void> {
    const cfg = this.getConfig();
    const speeds = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];
    const items: Array<vscode.QuickPickItem & { rate: number }> = speeds.map((rate) => ({
      label: this.strings.speedOption(rate),
      description: Math.abs(rate - cfg.rate) < 0.01 ? this.strings.currentBadge : undefined,
      rate,
    }));

    const picked = await vscode.window.showQuickPick(items, {
      title: this.strings.selectSpeedTitle,
    });

    if (!picked) {
      return;
    }

    await vscode.workspace
      .getConfiguration('speakmd')
      .update('rate', picked.rate, vscode.ConfigurationTarget.Global);

    const engine = this.getActiveEngine(cfg.engine);
    await engine.setRate(picked.rate);
    this.refreshUi();
  }

  public dispose(): void {
    this.playbackToken++;
    if (this.docUpdateTimer) {
      clearTimeout(this.docUpdateTimer);
    }
    this.previewPanel.dispose();
    this.highlighter.dispose();
    this.statusBar.dispose();
    this.nativeEngine.dispose();
    this.edgeEngine.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
