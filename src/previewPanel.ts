import * as path from 'path';
import * as vscode from 'vscode';
import { UiStrings } from './i18n';
import { CodeBlockBehavior, PreviewBlock } from './markdownParser';
import {
  buildPreviewWebviewHtml,
  PreviewStatePayload,
  renderBlocksToHtml,
} from './previewHtml';

export type PreviewActionMessage =
  | { type: 'playAll' }
  | { type: 'togglePause' }
  | { type: 'stop' }
  | { type: 'prev' }
  | { type: 'next' }
  | { type: 'playFromChunk'; index: number }
  | { type: 'setEngine'; value: 'native' | 'edge' }
  | { type: 'setVoice'; value: string }
  | { type: 'setRate'; value: number }
  | { type: 'setCodeBehavior'; value: CodeBlockBehavior }
  | { type: 'setAutoScroll'; value: boolean };

/**
 * Manages the visual Markdown TTS preview & player WebviewPanel.
 */
export class MarkdownPreviewPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | null = null;
  private documentUri: vscode.Uri | null = null;

  constructor(
    private readonly strings: UiStrings,
    private readonly onAction: (msg: PreviewActionMessage) => Promise<void> | void
  ) {}

  public get isOpen(): boolean {
    return this.panel !== null;
  }

  public get currentDocumentUri(): vscode.Uri | null {
    return this.documentUri;
  }

  public open(
    document: vscode.TextDocument,
    blocks: PreviewBlock[],
    state: PreviewStatePayload
  ): void {
    const docDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri);
    const localResourceRoots = [docDir, ...workspaceRoots];

    this.documentUri = document.uri;

    if (this.panel) {
      this.panel.webview.options = {
        enableScripts: true,
        localResourceRoots,
      };
      this.panel.title = `${this.strings.previewTitle}: ${path.basename(document.fileName)}`;
      this.panel.reveal(vscode.ViewColumn.Beside, true);
      this.updateDocument(document, blocks, state, true);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'speakmdPreview',
      `${this.strings.previewTitle}: ${path.basename(document.fileName)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots,
      }
    );

    this.panel = panel;

    panel.onDidDispose(() => {
      this.panel = null;
    });

    panel.webview.onDidReceiveMessage((msg: PreviewActionMessage) => {
      void this.onAction(msg);
    });

    const blocksHtml = this.renderBlocks(panel.webview, document.uri, blocks);
    panel.webview.html = buildPreviewWebviewHtml({
      cspSource: panel.webview.cspSource,
      blocksHtml,
      state,
      strings: this.strings,
    });
  }

  private renderBlocks(
    webview: vscode.Webview,
    docUri: vscode.Uri,
    blocks: PreviewBlock[]
  ): string {
    const docDir = path.dirname(docUri.fsPath);
    const resolveImageSrc = (src: string): string => {
      if (!src || /^(https?:|data:|vscode-webview-resource:)/i.test(src)) {
        return src;
      }
      const absPath = path.isAbsolute(src) ? src : path.resolve(docDir, src);
      return webview.asWebviewUri(vscode.Uri.file(absPath)).toString();
    };

    return renderBlocksToHtml(blocks, this.strings, resolveImageSrc);
  }

  public updateDocument(
    document: vscode.TextDocument,
    blocks: PreviewBlock[],
    state: PreviewStatePayload,
    refreshVoices = false
  ): void {
    if (!this.panel) {
      return;
    }
    this.documentUri = document.uri;
    this.panel.title = `${this.strings.previewTitle}: ${path.basename(document.fileName)}`;
    const blocksHtml = this.renderBlocks(this.panel.webview, document.uri, blocks);
    void this.panel.webview.postMessage({
      type: 'document',
      blocksHtml,
      state,
      refreshVoices,
    });
  }

  public syncState(state: PreviewStatePayload, refreshVoices = false): void {
    if (!this.panel) {
      return;
    }
    void this.panel.webview.postMessage({
      type: 'state',
      state,
      refreshVoices,
    });
  }

  public dispose(): void {
    if (this.panel) {
      this.panel.dispose();
      this.panel = null;
    }
  }
}
