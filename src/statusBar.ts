import * as vscode from 'vscode';
import { UiStrings } from './i18n';
import { TtsEngineId } from './tts/types';

export type PlaybackState = 'idle' | 'playing' | 'paused';

export interface StatusBarSnapshot {
  state: PlaybackState;
  currentIndex: number;
  totalChunks: number;
  rate: number;
  engine: TtsEngineId;
  voiceLabel: string;
  isMarkdownVisible: boolean;
}

/**
 * Manages playback, navigation, speed, and voice items in the VS Code status bar.
 */
export class StatusBarManager implements vscode.Disposable {
  private readonly previewItem: vscode.StatusBarItem;
  private readonly playPauseItem: vscode.StatusBarItem;
  private readonly prevItem: vscode.StatusBarItem;
  private readonly nextItem: vscode.StatusBarItem;
  private readonly stopItem: vscode.StatusBarItem;
  private readonly speedItem: vscode.StatusBarItem;
  private readonly voiceItem: vscode.StatusBarItem;

  constructor(private readonly strings: UiStrings) {
    this.previewItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 106);
    this.previewItem.command = 'speakmd.openPreview';
    this.previewItem.text = `$(book) ${strings.statusPreviewLabel}`;
    this.previewItem.tooltip = strings.statusPreviewTooltip;

    this.prevItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 105);
    this.prevItem.command = 'speakmd.previousChunk';
    this.prevItem.text = '$(chevron-left)';
    this.prevItem.tooltip = strings.statusPrevTooltip;

    this.playPauseItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 104);

    this.nextItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 103);
    this.nextItem.command = 'speakmd.nextChunk';
    this.nextItem.text = '$(chevron-right)';
    this.nextItem.tooltip = strings.statusNextTooltip;

    this.stopItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 102);
    this.stopItem.command = 'speakmd.stop';
    this.stopItem.text = '$(debug-stop)';
    this.stopItem.tooltip = strings.statusStopTooltip;

    this.speedItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101);
    this.speedItem.command = 'speakmd.changeSpeed';
    this.speedItem.tooltip = strings.statusSpeedTooltip;

    this.voiceItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.voiceItem.command = 'speakmd.selectVoice';
    this.voiceItem.tooltip = strings.statusVoiceTooltip;
  }

  public update(snapshot: StatusBarSnapshot): void {
    const isActive = snapshot.state !== 'idle';
    const shouldShow = isActive || snapshot.isMarkdownVisible;

    if (!shouldShow) {
      this.previewItem.hide();
      this.playPauseItem.hide();
      this.prevItem.hide();
      this.nextItem.hide();
      this.stopItem.hide();
      this.speedItem.hide();
      this.voiceItem.hide();
      return;
    }

    this.previewItem.show();

    if (snapshot.state === 'idle') {
      this.playPauseItem.command = 'speakmd.readFile';
      this.playPauseItem.text = `$(play) ${this.strings.statusReadLabel}`;
      this.playPauseItem.tooltip = this.strings.statusReadTooltip;
      this.prevItem.hide();
      this.nextItem.hide();
      this.stopItem.hide();
    } else if (snapshot.state === 'playing') {
      this.playPauseItem.command = 'speakmd.togglePause';
      this.playPauseItem.text = `$(debug-pause) ${snapshot.currentIndex + 1}/${snapshot.totalChunks}`;
      this.playPauseItem.tooltip = this.strings.statusPauseTooltip;
      this.prevItem.show();
      this.nextItem.show();
      this.stopItem.show();
    } else {
      this.playPauseItem.command = 'speakmd.togglePause';
      this.playPauseItem.text = `$(play) ${snapshot.currentIndex + 1}/${snapshot.totalChunks}`;
      this.playPauseItem.tooltip = this.strings.statusResumeTooltip;
      this.prevItem.show();
      this.nextItem.show();
      this.stopItem.show();
    }

    this.playPauseItem.show();

    const rateText = snapshot.rate.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1');
    this.speedItem.text = `$(dashboard) ${rateText}x`;
    this.speedItem.show();

    const engineTag = snapshot.engine === 'edge' ? 'Edge Neural' : 'OS';
    const shortVoice = snapshot.voiceLabel ? `: ${snapshot.voiceLabel}` : '';
    this.voiceItem.text = `$(unmute) ${engineTag}${shortVoice}`;
    this.voiceItem.show();
  }

  public dispose(): void {
    this.previewItem.dispose();
    this.playPauseItem.dispose();
    this.prevItem.dispose();
    this.nextItem.dispose();
    this.stopItem.dispose();
    this.speedItem.dispose();
    this.voiceItem.dispose();
  }
}
