import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { EventEmitter } from 'events';

export interface WorkerEvent {
  event: string;
  id?: number;
  message?: string;
  voices?: Array<{ name: string; lang: string; gender?: string }>;
}

/**
 * Manages a persistent Windows PowerShell process communicating via UTF-8 JSON lines.
 */
export class WinPowerShellWorker extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private disposed = false;

  constructor(private readonly script: string) {
    super();
  }

  public ensureStarted(): void {
    if (this.disposed) {
      throw new Error('Worker has been disposed.');
    }
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return;
    }

    const encoded = Buffer.from(this.script, 'utf16le').toString('base64');
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-InputFormat',
        'Text',
        '-OutputFormat',
        'Text',
        '-EncodedCommand',
        encoded,
      ],
      { windowsHide: true }
    );

    this.proc = proc;
    this.buffer = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) {
          continue;
        }
        try {
          const parsed = JSON.parse(line) as WorkerEvent;
          this.emit('workerEvent', parsed);
        } catch {
          // Ignore non-JSON diagnostic lines
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (errText: string) => {
      const trimmed = errText.trim();
      if (
        !trimmed ||
        trimmed.startsWith('#< CLIXML') ||
        (trimmed.startsWith('<Objs ') && trimmed.includes('<S N="Record">') === false && trimmed.includes('<PR N="Record">'))
      ) {
        return;
      }
      this.emit('workerError', new Error(trimmed));
    });

    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      if (!this.disposed) {
        this.emit('workerExit', code);
      }
    });
  }

  public send(payload: Record<string, unknown>): void {
    this.ensureStarted();
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('PowerShell worker stdin is not writable.');
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n', 'utf8');
  }

  public dispose(): void {
    this.disposed = true;
    if (this.proc) {
      try {
        this.proc.stdin.write(JSON.stringify({ cmd: 'exit' }) + '\n', 'utf8');
      } catch {
        // Ignore write error during shutdown
      }
      const p = this.proc;
      this.proc = null;
      setTimeout(() => {
        if (p.exitCode === null) {
          p.kill();
        }
      }, 250);
    }
    this.removeAllListeners();
  }
}
