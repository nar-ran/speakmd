import { ChildProcess, execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { SpeakOptions, TtsEngine, TtsVoice } from './types';
import { WinPowerShellWorker, WorkerEvent } from './winPowerShellWorker';

const execFileAsync = promisify(execFile);

const WIN_NATIVE_TTS_SCRIPT = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SetOutputToDefaultAudioDevice()
$sr = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))

function Emit-Json($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

$currentId = $null
$currentPrompt = $null
$paused = $false
$readTask = $sr.ReadLineAsync()

while ($true) {
  if ($readTask.IsCompleted) {
    $line = $readTask.Result
    if ($null -eq $line) { break }
    $readTask = $sr.ReadLineAsync()

    if (-not [string]::IsNullOrWhiteSpace($line)) {
      try {
        $msg = $line | ConvertFrom-Json
        switch ($msg.cmd) {
          'speak' {
            $synth.SpeakAsyncCancelAll()
            if ($paused) {
              try { $synth.Resume() } catch {}
              $paused = $false
            }
            if ($msg.voice -and $msg.voice -ne '') {
              try { $synth.SelectVoice($msg.voice) } catch {}
            }
            if ($null -ne $msg.rate) {
              $r = [int]$msg.rate
              if ($r -lt -10) { $r = -10 }
              if ($r -gt 10) { $r = 10 }
              $synth.Rate = $r
            }
            $bytes = [Convert]::FromBase64String($msg.textB64)
            $text = [System.Text.Encoding]::UTF8.GetString($bytes)
            $currentId = [int]$msg.id
            $currentPrompt = $synth.SpeakAsync($text)
          }
          'pause' {
            if (-not $paused -and $null -ne $currentId) {
              $synth.Pause()
              $paused = $true
            }
          }
          'resume' {
            if ($paused) {
              $synth.Resume()
              $paused = $false
            }
          }
          'stop' {
            $oldId = $currentId
            $currentId = $null
            $currentPrompt = $null
            $paused = $false
            $synth.SpeakAsyncCancelAll()
            try { $synth.Resume() } catch {}
            if ($null -ne $oldId) {
              Emit-Json @{ event = 'stopped'; id = $oldId }
            }
          }
          'rate' {
            if ($null -ne $msg.rate) {
              $r = [int]$msg.rate
              if ($r -lt -10) { $r = -10 }
              if ($r -gt 10) { $r = 10 }
              $synth.Rate = $r
            }
          }
          'voices' {
            $list = @()
            foreach ($v in $synth.GetInstalledVoices()) {
              $list += @{
                name = $v.VoiceInfo.Name
                lang = $v.VoiceInfo.Culture.Name
                gender = $v.VoiceInfo.Gender.ToString()
              }
            }
            Emit-Json @{ event = 'voices'; id = [int]$msg.id; voices = $list }
          }
          'exit' {
            $synth.SpeakAsyncCancelAll()
            $synth.Dispose()
            exit 0
          }
        }
      } catch {
        Emit-Json @{ event = 'error'; id = $currentId; message = $_.Exception.Message }
      }
    }
  }

  if ($null -ne $currentPrompt -and $currentPrompt.IsCompleted -and -not $paused) {
    $doneId = $currentId
    $currentId = $null
    $currentPrompt = $null
    if ($null -ne $doneId) {
      Emit-Json @{ event = 'done'; id = $doneId }
    }
  }

  Start-Sleep -Milliseconds 25
}
`;

export function mapRateToSapi(rate: number): number {
  const clamped = Math.max(0.5, Math.min(2.5, rate));
  if (clamped >= 1) {
    return Math.round(((clamped - 1) / 1.5) * 8);
  }
  return Math.round((clamped - 1) * 10);
}

/**
 * Native OS TTS engine:
 * - Windows: persistent System.Speech PowerShell worker (zero external deps, instant pause/resume)
 * - macOS: built-in `say`
 * - Linux: `spd-say` or `espeak-ng`
 */
export class NativeTtsEngine implements TtsEngine {
  public readonly id = 'native' as const;

  private winWorker: WinPowerShellWorker | null = null;
  private nextReqId = 1;
  private pendingSpeak: {
    id: number;
    resolve: () => void;
    reject: (err: Error) => void;
  } | null = null;
  private pendingVoices = new Map<
    number,
    { resolve: (v: TtsVoice[]) => void; reject: (e: Error) => void }
  >();
  private unixProc: ChildProcess | null = null;

  constructor() {
    if (process.platform === 'win32') {
      this.initWinWorker();
    }
  }

  private initWinWorker(): void {
    const worker = new WinPowerShellWorker(WIN_NATIVE_TTS_SCRIPT);
    worker.on('workerEvent', (ev: WorkerEvent) => {
      if (ev.event === 'voices' && ev.id !== undefined) {
        const pending = this.pendingVoices.get(ev.id);
        if (pending) {
          this.pendingVoices.delete(ev.id);
          const voices: TtsVoice[] = (ev.voices ?? []).map((v) => ({
            id: v.name,
            name: v.name,
            lang: v.lang,
            gender: v.gender,
          }));
          pending.resolve(voices);
        }
        return;
      }

      if ((ev.event === 'done' || ev.event === 'stopped') && this.pendingSpeak) {
        if (ev.id === undefined || ev.id === this.pendingSpeak.id) {
          const current = this.pendingSpeak;
          this.pendingSpeak = null;
          current.resolve();
        }
        return;
      }

      if (ev.event === 'error') {
        const err = new Error(ev.message || 'Windows TTS error');
        if (this.pendingSpeak) {
          const current = this.pendingSpeak;
          this.pendingSpeak = null;
          current.reject(err);
        }
      }
    });

    worker.on('workerError', (err: Error) => {
      if (this.pendingSpeak) {
        const current = this.pendingSpeak;
        this.pendingSpeak = null;
        current.reject(err);
      }
    });

    worker.on('workerExit', () => {
      if (this.pendingSpeak) {
        const current = this.pendingSpeak;
        this.pendingSpeak = null;
        current.resolve();
      }
    });

    this.winWorker = worker;
  }

  public async speak(text: string, options: SpeakOptions): Promise<void> {
    if (process.platform === 'win32') {
      return this.speakWindows(text, options);
    }
    return this.speakUnix(text, options);
  }

  private speakWindows(text: string, options: SpeakOptions): Promise<void> {
    if (!this.winWorker) {
      this.initWinWorker();
    }
    if (this.pendingSpeak) {
      this.pendingSpeak.resolve();
      this.pendingSpeak = null;
    }

    const id = this.nextReqId++;
    const textB64 = Buffer.from(text, 'utf8').toString('base64');

    return new Promise<void>((resolve, reject) => {
      this.pendingSpeak = { id, resolve, reject };
      try {
        this.winWorker!.send({
          cmd: 'speak',
          id,
          textB64,
          voice: options.voice || '',
          rate: mapRateToSapi(options.rate),
        });
      } catch (err) {
        this.pendingSpeak = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private speakUnix(text: string, options: SpeakOptions): Promise<void> {
    this.stopUnix();
    return new Promise<void>((resolve, reject) => {
      let cmd = 'espeak-ng';
      let args: string[];

      if (process.platform === 'darwin') {
        cmd = 'say';
        const wpm = Math.round(175 * options.rate);
        args = ['-r', String(wpm)];
        if (options.voice) {
          args.push('-v', options.voice);
        }
        args.push(text);
      } else {
        const wpm = Math.round(175 * options.rate);
        args = ['-s', String(wpm)];
        if (options.voice) {
          args.push('-v', options.voice);
        }
        args.push(text);
      }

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
    if (process.platform === 'win32' && this.winWorker) {
      this.winWorker.send({ cmd: 'pause' });
    } else if (this.unixProc && !this.unixProc.killed) {
      this.unixProc.kill('SIGSTOP');
    }
  }

  public async resume(): Promise<void> {
    if (process.platform === 'win32' && this.winWorker) {
      this.winWorker.send({ cmd: 'resume' });
    } else if (this.unixProc && !this.unixProc.killed) {
      this.unixProc.kill('SIGCONT');
    }
  }

  public async stop(): Promise<void> {
    if (process.platform === 'win32' && this.winWorker) {
      this.winWorker.send({ cmd: 'stop' });
      if (this.pendingSpeak) {
        const current = this.pendingSpeak;
        this.pendingSpeak = null;
        current.resolve();
      }
    } else {
      this.stopUnix();
    }
  }

  private stopUnix(): void {
    if (this.unixProc && !this.unixProc.killed) {
      try {
        this.unixProc.kill('SIGCONT');
        this.unixProc.kill('SIGTERM');
      } catch {
        // Ignore cleanup errors
      }
      this.unixProc = null;
    }
  }

  public async setRate(rate: number): Promise<void> {
    if (process.platform === 'win32' && this.winWorker) {
      this.winWorker.send({ cmd: 'rate', rate: mapRateToSapi(rate) });
    }
  }

  public async listVoices(): Promise<TtsVoice[]> {
    if (process.platform === 'win32') {
      if (!this.winWorker) {
        this.initWinWorker();
      }
      const id = this.nextReqId++;
      return new Promise<TtsVoice[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingVoices.delete(id);
          reject(new Error('Timed out listing system voices.'));
        }, 15000);

        this.pendingVoices.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });

        this.winWorker!.send({ cmd: 'voices', id });
      });
    }

    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('say', ['-v', '?']);
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = line.match(/^(.+?)\s+([a-z]{2}[_-][A-Z]{2})\s+#/);
          const name = match ? match[1].trim() : line.split(/\s+/)[0];
          const lang = match ? match[2].replace('_', '-') : 'en-US';
          return { id: name, name, lang };
        });
    }

    try {
      const { stdout } = await execFileAsync('espeak-ng', ['--voices']);
      return stdout
        .split('\n')
        .slice(1)
        .map((line) => line.trim().split(/\s+/))
        .filter((parts) => parts.length >= 4)
        .map((parts) => ({
          id: parts[3],
          name: parts[3],
          lang: parts[1],
          gender: parts[2],
        }));
    } catch {
      return [];
    }
  }

  public dispose(): void {
    this.stopUnix();
    if (this.winWorker) {
      this.winWorker.dispose();
      this.winWorker = null;
    }
    this.pendingSpeak = null;
    this.pendingVoices.clear();
  }
}
