import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MsEdgeTTS, OUTPUT_FORMAT, Voice } from 'msedge-tts';
import { SpeakOptions, TtsEngine, TtsVoice } from './types';
import { WinPowerShellWorker, WorkerEvent } from './winPowerShellWorker';

const WIN_AUDIO_PLAYER_SCRIPT = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationCore, WindowsBase

$mp = New-Object System.Windows.Media.MediaPlayer
$sr = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
$script:currentId = $null
$script:paused = $false
$script:ended = $false
$script:failedMsg = $null

$mp.add_MediaEnded({
  $script:ended = $true
})

$mp.add_MediaFailed({
  param($s, $e)
  $script:failedMsg = if ($e.ErrorException) { $e.ErrorException.Message } else { 'MediaFailed' }
})

function Pump-Dispatcher {
  $frame = New-Object System.Windows.Threading.DispatcherFrame
  [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvoke(
    [System.Windows.Threading.DispatcherPriority]::Background,
    [System.Action[object]]{ param($f) $f.Continue = $false },
    $frame
  ) | Out-Null
  [System.Windows.Threading.Dispatcher]::PushFrame($frame)
}

function Emit-Json($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

$readTask = $sr.ReadLineAsync()

while ($true) {
  Pump-Dispatcher

  if ($readTask.IsCompleted) {
    $line = $readTask.Result
    if ($null -eq $line) { break }
    $readTask = $sr.ReadLineAsync()

    if (-not [string]::IsNullOrWhiteSpace($line)) {
      try {
        $msg = $line | ConvertFrom-Json
        switch ($msg.cmd) {
          'play' {
            $mp.Stop()
            $mp.Close()
            $script:ended = $false
            $script:failedMsg = $null
            $script:paused = $false
            $script:currentId = [int]$msg.id
            $mp.Open([Uri]::new($msg.path))
            $mp.Play()
          }
          'pause' {
            if (-not $script:paused -and $null -ne $script:currentId) {
              $mp.Pause()
              $script:paused = $true
            }
          }
          'resume' {
            if ($script:paused -and $null -ne $script:currentId) {
              $mp.Play()
              $script:paused = $false
            }
          }
          'stop' {
            $oldId = $script:currentId
            $script:currentId = $null
            $script:paused = $false
            $script:ended = $false
            $script:failedMsg = $null
            $mp.Stop()
            $mp.Close()
            if ($null -ne $oldId) {
              Emit-Json @{ event = 'stopped'; id = $oldId }
            }
          }
          'exit' {
            $mp.Stop()
            $mp.Close()
            exit 0
          }
        }
      } catch {
        Emit-Json @{ event = 'error'; id = $script:currentId; message = $_.Exception.Message }
      }
    }
  }

  if ($null -ne $script:failedMsg) {
    $errId = $script:currentId
    $msgText = $script:failedMsg
    $script:currentId = $null
    $script:failedMsg = $null
    $mp.Close()
    Emit-Json @{ event = 'error'; id = $errId; message = $msgText }
  } elseif ($script:ended -and $null -ne $script:currentId) {
    $doneId = $script:currentId
    $script:currentId = $null
    $script:ended = $false
    $mp.Close()
    Emit-Json @{ event = 'done'; id = $doneId }
  }

  Start-Sleep -Milliseconds 25
}
`;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatEdgeRate(rate: number): string {
  const pct = Math.round((rate - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

const CURATED_VOICES: TtsVoice[] = [
  { id: 'es-MX-DaliaNeural', name: 'Dalia (Español México)', lang: 'es-MX', gender: 'Female' },
  { id: 'es-MX-JorgeNeural', name: 'Jorge (Español México)', lang: 'es-MX', gender: 'Male' },
  { id: 'es-ES-ElviraNeural', name: 'Elvira (Español España)', lang: 'es-ES', gender: 'Female' },
  { id: 'es-ES-AlvaroNeural', name: 'Álvaro (Español España)', lang: 'es-ES', gender: 'Male' },
  { id: 'es-CO-SalomeNeural', name: 'Salomé (Español Colombia)', lang: 'es-CO', gender: 'Female' },
  { id: 'es-AR-ElenaNeural', name: 'Elena (Español Argentina)', lang: 'es-AR', gender: 'Female' },
  { id: 'en-US-JennyNeural', name: 'Jenny (English US)', lang: 'en-US', gender: 'Female' },
  { id: 'en-US-AriaNeural', name: 'Aria (English US)', lang: 'en-US', gender: 'Female' },
  { id: 'en-US-GuyNeural', name: 'Guy (English US)', lang: 'en-US', gender: 'Male' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia (English UK)', lang: 'en-GB', gender: 'Female' },
];

interface PrefetchEntry {
  key: string;
  promise: Promise<{ audioFilePath: string; dirPath: string }>;
}

/**
 * Microsoft Edge Neural TTS engine with chunk pre-fetching and headless audio playback.
 */
export class EdgeTtsEngine implements TtsEngine {
  public readonly id = 'edge' as const;

  private readonly tempRoot: string;
  private winPlayer: WinPowerShellWorker | null = null;
  private unixProc: ChildProcess | null = null;
  private nextReqId = 1;
  private pendingPlay: {
    id: number;
    resolve: () => void;
    reject: (err: Error) => void;
  } | null = null;
  private prefetchCache: PrefetchEntry | null = null;
  private currentMetadataKey = '';
  private ttsClient: MsEdgeTTS | null = null;
  private cachedVoices: TtsVoice[] | null = null;
  private stoppedFlag = false;

  constructor() {
    this.tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'speakmd-'));
    if (process.platform === 'win32') {
      this.initWinPlayer();
    }
  }

  private initWinPlayer(): void {
    const worker = new WinPowerShellWorker(WIN_AUDIO_PLAYER_SCRIPT);
    worker.on('workerEvent', (ev: WorkerEvent) => {
      if ((ev.event === 'done' || ev.event === 'stopped') && this.pendingPlay) {
        if (ev.id === undefined || ev.id === this.pendingPlay.id) {
          const current = this.pendingPlay;
          this.pendingPlay = null;
          current.resolve();
        }
        return;
      }

      if (ev.event === 'error' && this.pendingPlay) {
        const current = this.pendingPlay;
        this.pendingPlay = null;
        current.reject(new Error(ev.message || 'Audio playback error'));
      }
    });

    worker.on('workerError', (err: Error) => {
      if (this.pendingPlay) {
        const current = this.pendingPlay;
        this.pendingPlay = null;
        current.reject(err);
      }
    });

    worker.on('workerExit', () => {
      if (this.pendingPlay) {
        const current = this.pendingPlay;
        this.pendingPlay = null;
        current.resolve();
      }
    });

    this.winPlayer = worker;
  }

  private async getClient(voiceName: string): Promise<MsEdgeTTS> {
    if (!this.ttsClient || this.currentMetadataKey !== voiceName) {
      if (this.ttsClient) {
        try {
          this.ttsClient.close();
        } catch {
          // Ignore close errors
        }
      }
      const client = new MsEdgeTTS({ connectionTimeoutMs: 10000, synthesisTimeoutMs: 30000 });
      await client.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      this.ttsClient = client;
      this.currentMetadataKey = voiceName;
    }
    return this.ttsClient;
  }

  private buildCacheKey(text: string, options: SpeakOptions): string {
    const voice = options.voice || 'es-MX-DaliaNeural';
    return `${voice}::${options.rate.toFixed(2)}::${text}`;
  }

  private async synthesizeToFile(
    text: string,
    options: SpeakOptions
  ): Promise<{ audioFilePath: string; dirPath: string }> {
    const voice = options.voice || 'es-MX-DaliaNeural';
    const dirPath = fs.mkdtempSync(path.join(this.tempRoot, 'chunk-'));
    const client = await this.getClient(voice);
    const escaped = escapeXml(text);
    const result = await client.toFile(dirPath, escaped, {
      rate: formatEdgeRate(options.rate),
    });
    return { audioFilePath: result.audioFilePath, dirPath };
  }

  public prefetch(text: string, options: SpeakOptions): void {
    const key = this.buildCacheKey(text, options);
    if (this.prefetchCache?.key === key) {
      return;
    }
    this.clearPrefetch();
    const promise = this.synthesizeToFile(text, options).catch((err) => {
      if (this.prefetchCache?.key === key) {
        this.prefetchCache = null;
      }
      throw err;
    });
    this.prefetchCache = { key, promise };
  }

  private clearPrefetch(): void {
    if (!this.prefetchCache) {
      return;
    }
    const prev = this.prefetchCache;
    this.prefetchCache = null;
    prev.promise
      .then(({ dirPath }) => this.removeDirSafe(dirPath))
      .catch(() => {
        // Ignore cleanup errors for failed prefetch
      });
  }

  private removeDirSafe(dirPath: string): void {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }

  public async speak(text: string, options: SpeakOptions): Promise<void> {
    this.stoppedFlag = false;
    const key = this.buildCacheKey(text, options);
    let synthResult: { audioFilePath: string; dirPath: string };

    if (this.prefetchCache && this.prefetchCache.key === key) {
      const entry = this.prefetchCache;
      this.prefetchCache = null;
      synthResult = await entry.promise;
    } else {
      synthResult = await this.synthesizeToFile(text, options);
    }

    if (this.stoppedFlag) {
      this.removeDirSafe(synthResult.dirPath);
      return;
    }

    try {
      await this.playAudioFile(synthResult.audioFilePath);
    } finally {
      this.removeDirSafe(synthResult.dirPath);
    }
  }

  private playAudioFile(filePath: string): Promise<void> {
    if (process.platform === 'win32') {
      if (!this.winPlayer) {
        this.initWinPlayer();
      }
      if (this.pendingPlay) {
        this.pendingPlay.resolve();
        this.pendingPlay = null;
      }

      const id = this.nextReqId++;
      return new Promise<void>((resolve, reject) => {
        this.pendingPlay = { id, resolve, reject };
        try {
          this.winPlayer!.send({ cmd: 'play', id, path: filePath });
        } catch (err) {
          this.pendingPlay = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    }

    return new Promise<void>((resolve, reject) => {
      const cmd = process.platform === 'darwin' ? 'afplay' : 'ffplay';
      const args =
        process.platform === 'darwin'
          ? [filePath]
          : ['-nodisp', '-autoexit', '-loglevel', 'quiet', filePath];

      const proc = spawn(cmd, args);
      this.unixProc = proc;
      proc.on('error', (err) => {
        if (this.unixProc === proc) {
          this.unixProc = null;
        }
        reject(err);
      });
      proc.on('exit', () => {
        if (this.unixProc === proc) {
          this.unixProc = null;
        }
        resolve();
      });
    });
  }

  public async pause(): Promise<void> {
    if (process.platform === 'win32' && this.winPlayer) {
      this.winPlayer.send({ cmd: 'pause' });
    } else if (this.unixProc && !this.unixProc.killed) {
      this.unixProc.kill('SIGSTOP');
    }
  }

  public async resume(): Promise<void> {
    if (process.platform === 'win32' && this.winPlayer) {
      this.winPlayer.send({ cmd: 'resume' });
    } else if (this.unixProc && !this.unixProc.killed) {
      this.unixProc.kill('SIGCONT');
    }
  }

  public async stop(): Promise<void> {
    this.stoppedFlag = true;
    this.clearPrefetch();

    if (process.platform === 'win32' && this.winPlayer) {
      this.winPlayer.send({ cmd: 'stop' });
      if (this.pendingPlay) {
        const current = this.pendingPlay;
        this.pendingPlay = null;
        current.resolve();
      }
    } else if (this.unixProc && !this.unixProc.killed) {
      try {
        this.unixProc.kill('SIGCONT');
        this.unixProc.kill('SIGTERM');
      } catch {
        // Ignore cleanup errors
      }
      this.unixProc = null;
    }
  }

  public async setRate(_rate: number): Promise<void> {
    // Rate changes apply on the next synthesized chunk; drop stale prefetch
    this.clearPrefetch();
  }

  public async listVoices(): Promise<TtsVoice[]> {
    if (this.cachedVoices) {
      return this.cachedVoices;
    }
    try {
      const client = new MsEdgeTTS();
      const rawVoices: Voice[] = await client.getVoices();
      const mapped = rawVoices
        .filter((v) => v.Locale.startsWith('es-') || v.Locale.startsWith('en-'))
        .map((v) => ({
          id: v.ShortName,
          name: `${v.FriendlyName.replace(/^Microsoft\s+/i, '').replace(/\s+Online\s+\(Natural\)\s*-\s*/i, ' - ')}`,
          lang: v.Locale,
          gender: v.Gender,
        }))
        .sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));

      if (mapped.length > 0) {
        this.cachedVoices = mapped;
        return mapped;
      }
    } catch {
      // Fallback to curated list when offline or voices endpoint fails
    }
    return CURATED_VOICES;
  }

  public dispose(): void {
    this.stoppedFlag = true;
    this.clearPrefetch();
    if (this.winPlayer) {
      this.winPlayer.dispose();
      this.winPlayer = null;
    }
    if (this.unixProc && !this.unixProc.killed) {
      try {
        this.unixProc.kill('SIGTERM');
      } catch {
        // Ignore
      }
      this.unixProc = null;
    }
    if (this.ttsClient) {
      try {
        this.ttsClient.close();
      } catch {
        // Ignore
      }
      this.ttsClient = null;
    }
    this.removeDirSafe(this.tempRoot);
  }
}
