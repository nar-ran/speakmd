import * as vscode from 'vscode';

/**
 * Highlights the currently spoken line range in any editor showing the active document.
 */
export class MarkdownHighlighter implements vscode.Disposable {
  private readonly decorationType: vscode.TextEditorDecorationType;

  constructor() {
    this.decorationType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
      borderRadius: '3px',
      overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });
  }

  public highlight(
    documentUri: vscode.Uri,
    startLine: number,
    endLine: number,
    highlightEnabled: boolean,
    autoScroll: boolean
  ): void {
    const targetUri = documentUri.toString();

    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== targetUri) {
        editor.setDecorations(this.decorationType, []);
        continue;
      }

      const maxLine = Math.max(0, editor.document.lineCount - 1);
      const safeStart = Math.max(0, Math.min(startLine, maxLine));
      const safeEnd = Math.max(safeStart, Math.min(endLine, maxLine));
      const range = new vscode.Range(
        new vscode.Position(safeStart, 0),
        new vscode.Position(safeEnd, editor.document.lineAt(safeEnd).text.length)
      );

      if (highlightEnabled) {
        editor.setDecorations(this.decorationType, [range]);
      } else {
        editor.setDecorations(this.decorationType, []);
      }

      if (autoScroll) {
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      }
    }
  }

  public clear(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.decorationType, []);
    }
  }

  public dispose(): void {
    this.clear();
    this.decorationType.dispose();
  }
}
