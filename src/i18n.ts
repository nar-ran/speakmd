export type UiLang = 'en' | 'es';

export function resolveUiLang(lang?: string): UiLang {
  if (lang && lang.toLowerCase().startsWith('es')) {
    return 'es';
  }
  return 'en';
}

export interface SpeechMessages {
  codeBlockWithLang: (lang: string) => string;
  codeBlockGeneric: string;
  imageWithAlt: (alt: string) => string;
}

export function getSpeechMessages(lang: UiLang): SpeechMessages {
  if (lang === 'es') {
    return {
      codeBlockWithLang: (codeLang: string) => `Bloque de código en ${codeLang} omitido.`,
      codeBlockGeneric: 'Bloque de código omitido.',
      imageWithAlt: (alt: string) => `Imagen: ${alt}.`,
    };
  }
  return {
    codeBlockWithLang: (codeLang: string) => `${codeLang} code block omitted.`,
    codeBlockGeneric: 'Code block omitted.',
    imageWithAlt: (alt: string) => `Image: ${alt}.`,
  };
}

export interface UiStrings {
  statusReadLabel: string;
  statusReadTooltip: string;
  statusPauseTooltip: string;
  statusResumeTooltip: string;
  statusStopTooltip: string;
  statusPrevTooltip: string;
  statusNextTooltip: string;
  statusSpeedTooltip: string;
  statusVoiceTooltip: string;
  noMarkdownEditor: string;
  noSelection: string;
  nothingToRead: string;
  selectEngineTitle: string;
  engineNativeLabel: string;
  engineNativeDesc: string;
  engineEdgeLabel: string;
  engineEdgeDesc: string;
  selectVoiceTitle: string;
  switchEngineAction: string;
  loadingVoices: string;
  noVoicesFound: string;
  selectSpeedTitle: string;
  speedOption: (rate: number) => string;
  currentBadge: string;
  edgeNetworkError: string;
  ttsError: (msg: string) => string;
  switchToNativeAction: string;
  previewTitle: string;
  statusPreviewLabel: string;
  statusPreviewTooltip: string;
  previewPlay: string;
  previewPause: string;
  previewResume: string;
  previewStop: string;
  previewPrev: string;
  previewNext: string;
  previewEngineLabel: string;
  previewLangLabel: string;
  previewLangAll: string;
  previewVoiceLabel: string;
  previewVoiceDefault: string;
  previewSpeedLabel: string;
  previewCodeLabel: string;
  previewCodeAnnounce: string;
  previewCodeSkip: string;
  previewCodeRead: string;
  previewAutoScrollLabel: string;
  previewClickHint: string;
  previewReadyStatus: (count: number) => string;
  previewPlayingStatus: (current: number, total: number) => string;
  previewPausedStatus: (current: number, total: number) => string;
  previewEmptyDoc: string;
  previewCodeSkippedBadge: string;
}

const EN_STRINGS: UiStrings = {
  statusReadLabel: 'Read MD',
  statusReadTooltip: 'Read Markdown aloud (SpeakMD)',
  statusPauseTooltip: 'Pause reading',
  statusResumeTooltip: 'Resume reading',
  statusStopTooltip: 'Stop reading',
  statusPrevTooltip: 'Previous paragraph',
  statusNextTooltip: 'Next paragraph',
  statusSpeedTooltip: 'Change reading speed',
  statusVoiceTooltip: 'Select TTS engine or voice',
  noMarkdownEditor: 'Open a Markdown file to read it aloud.',
  noSelection: 'Select some text in the editor first.',
  nothingToRead: 'No readable text found in this section.',
  selectEngineTitle: 'Select TTS Engine',
  engineNativeLabel: 'Native OS (Offline)',
  engineNativeDesc: 'Free, instant, uses voices installed on your system',
  engineEdgeLabel: 'Edge Neural (Online)',
  engineEdgeDesc: 'Natural Microsoft neural voices (requires internet)',
  selectVoiceTitle: 'Select Voice',
  switchEngineAction: 'Switch TTS Engine (Native Offline / Edge Neural)',
  loadingVoices: 'Loading available voices...',
  noVoicesFound: 'No voices found for the selected engine.',
  selectSpeedTitle: 'Select Reading Speed',
  speedOption: (rate: number) => `${rate.toFixed(2).replace(/\.00$/, '.0')}x`,
  currentBadge: 'Current',
  edgeNetworkError: 'Could not reach Edge Neural TTS. Check your internet connection or switch to Native Offline.',
  ttsError: (msg: string) => `SpeakMD error: ${msg}`,
  switchToNativeAction: 'Switch to Native Offline',
  previewTitle: 'SpeakMD Reader',
  statusPreviewLabel: 'Visual Reader',
  statusPreviewTooltip: 'Open visual Markdown preview & TTS controls',
  previewPlay: 'Read',
  previewPause: 'Pause',
  previewResume: 'Resume',
  previewStop: 'Stop',
  previewPrev: 'Prev',
  previewNext: 'Next',
  previewEngineLabel: 'TTS Engine',
  previewLangLabel: 'Language',
  previewLangAll: 'All languages',
  previewVoiceLabel: 'Voice',
  previewVoiceDefault: 'System default',
  previewSpeedLabel: 'Speed',
  previewCodeLabel: 'Code blocks',
  previewCodeAnnounce: 'Announce skipped',
  previewCodeSkip: 'Skip silently',
  previewCodeRead: 'Read aloud',
  previewAutoScrollLabel: 'Auto-scroll',
  previewClickHint: 'Click to read from here',
  previewReadyStatus: (count: number) => `Ready · ${count} readable blocks`,
  previewPlayingStatus: (current: number, total: number) => `Reading ${current} of ${total}`,
  previewPausedStatus: (current: number, total: number) => `Paused at ${current} of ${total}`,
  previewEmptyDoc: 'This Markdown file has no content to display yet.',
  previewCodeSkippedBadge: 'Skipped during reading',
};

const ES_STRINGS: UiStrings = {
  statusReadLabel: 'Leer MD',
  statusReadTooltip: 'Leer Markdown en voz alta (SpeakMD)',
  statusPauseTooltip: 'Pausar lectura',
  statusResumeTooltip: 'Reanudar lectura',
  statusStopTooltip: 'Detener lectura',
  statusPrevTooltip: 'Párrafo anterior',
  statusNextTooltip: 'Siguiente párrafo',
  statusSpeedTooltip: 'Cambiar velocidad de lectura',
  statusVoiceTooltip: 'Cambiar motor o voz TTS',
  noMarkdownEditor: 'Abre un archivo Markdown para leerlo en voz alta.',
  noSelection: 'Selecciona primero un texto en el editor.',
  nothingToRead: 'No se encontró texto legible en esta sección.',
  selectEngineTitle: 'Seleccionar motor TTS',
  engineNativeLabel: 'Nativo del sistema (Offline)',
  engineNativeDesc: 'Gratis, sin internet, usa las voces instaladas en tu equipo',
  engineEdgeLabel: 'Edge Neural (Online)',
  engineEdgeDesc: 'Voces neurales muy naturales de Microsoft (requiere internet)',
  selectVoiceTitle: 'Seleccionar voz',
  switchEngineAction: 'Cambiar motor TTS (Nativo Offline / Edge Neural)',
  loadingVoices: 'Cargando voces disponibles...',
  noVoicesFound: 'No se encontraron voces para el motor seleccionado.',
  selectSpeedTitle: 'Seleccionar velocidad de lectura',
  speedOption: (rate: number) => `${rate.toFixed(2).replace(/\.00$/, '.0')}x`,
  currentBadge: 'Actual',
  edgeNetworkError: 'No se pudo conectar con Edge Neural TTS. Revisa tu conexión o cambia al motor Nativo Offline.',
  ttsError: (msg: string) => `Error de SpeakMD: ${msg}`,
  switchToNativeAction: 'Cambiar a Nativo Offline',
  previewTitle: 'SpeakMD · Lector Visual',
  statusPreviewLabel: 'Lector Visual',
  statusPreviewTooltip: 'Abrir previsualizador Markdown con controles de lectura',
  previewPlay: 'Leer',
  previewPause: 'Pausar',
  previewResume: 'Reanudar',
  previewStop: 'Detener',
  previewPrev: 'Anterior',
  previewNext: 'Siguiente',
  previewEngineLabel: 'Motor TTS',
  previewLangLabel: 'Idioma',
  previewLangAll: 'Todos los idiomas',
  previewVoiceLabel: 'Voz',
  previewVoiceDefault: 'Predeterminada del sistema',
  previewSpeedLabel: 'Velocidad',
  previewCodeLabel: 'Código',
  previewCodeAnnounce: 'Anunciar omitido',
  previewCodeSkip: 'Omitir en silencio',
  previewCodeRead: 'Leer código',
  previewAutoScrollLabel: 'Seguir lectura',
  previewClickHint: 'Clic para leer desde aquí',
  previewReadyStatus: (count: number) => `Listo · ${count} bloques legibles`,
  previewPlayingStatus: (current: number, total: number) => `Leyendo ${current} de ${total}`,
  previewPausedStatus: (current: number, total: number) => `Pausado en ${current} de ${total}`,
  previewEmptyDoc: 'Este archivo Markdown aún no tiene contenido para mostrar.',
  previewCodeSkippedBadge: 'Omitido al leer',
};

export function getUiStrings(lang: UiLang): UiStrings {
  return lang === 'es' ? ES_STRINGS : EN_STRINGS;
}
