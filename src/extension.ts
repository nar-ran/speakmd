import * as vscode from 'vscode';
import { getUiStrings, resolveUiLang } from './i18n';
import { TtsController } from './ttsController';

let controller: TtsController | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const uiLang = resolveUiLang(vscode.env.language);
  const strings = getUiStrings(uiLang);

  controller = new TtsController(strings, uiLang);
  context.subscriptions.push(controller);

  context.subscriptions.push(
    vscode.commands.registerCommand('speakmd.openPreview', () => controller?.openPreview()),
    vscode.commands.registerCommand('speakmd.readFile', () => controller?.readFile()),
    vscode.commands.registerCommand('speakmd.readFromCursor', () => controller?.readFromCursor()),
    vscode.commands.registerCommand('speakmd.readSelection', () => controller?.readSelection()),
    vscode.commands.registerCommand('speakmd.togglePause', () => controller?.togglePause()),
    vscode.commands.registerCommand('speakmd.stop', () => controller?.stop()),
    vscode.commands.registerCommand('speakmd.nextChunk', () => controller?.nextChunk()),
    vscode.commands.registerCommand('speakmd.previousChunk', () => controller?.previousChunk()),
    vscode.commands.registerCommand('speakmd.selectEngine', () => controller?.selectEngine()),
    vscode.commands.registerCommand('speakmd.selectVoice', () => controller?.selectVoice()),
    vscode.commands.registerCommand('speakmd.changeSpeed', () => controller?.changeSpeed())
  );
}

export function deactivate(): void {
  controller?.dispose();
  controller = undefined;
}
