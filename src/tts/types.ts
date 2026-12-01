export type TtsEngineId = 'native' | 'edge';

export interface TtsVoice {
  id: string;
  name: string;
  lang: string;
  gender?: string;
}

export interface SpeakOptions {
  voice?: string;
  rate: number;
}

export interface TtsEngine {
  readonly id: TtsEngineId;
  speak(text: string, options: SpeakOptions): Promise<void>;
  prefetch?(text: string, options: SpeakOptions): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  setRate(rate: number): Promise<void>;
  listVoices(): Promise<TtsVoice[]>;
  dispose(): void;
}
