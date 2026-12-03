
export enum ConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  RECONNECTING = 'RECONNECTING',
  ERROR = 'ERROR',
}

export interface Message {
  id: string;
  role: 'user' | 'model' | 'system';
  speaker?: string;
  text: string;
  timestamp: number;
  isPartial?: boolean;
  audioUrl?: string;
}

export interface MeetingSession {
  id: string;
  title: string;
  date: number;
  duration: number;
  messages: Message[];
  summary?: string;
  actionItems?: string[];
}

export type LLMProvider = 'gemini' | 'openrouter' | 'custom' | 'openai';

export type ThemePreset = 'dark' | 'black' | 'ocean' | 'light' | 'aurora' | 'sakura' | 'ember' | 'twilight';

export interface PresetCommand {
  id: string;
  name: string;
  prompt: string;
}

export interface ReportTemplate {
  id: string;
  name: string;
  prompt: string;
  isDefault?: boolean;
}

export interface AppSettings {
  appName: string;
  userName: string;
  provider: LLMProvider;
  apiKeys: {
    gemini: string;
    openrouter: string;
    openai?: string;
  };
  geminiTranscriptionModel: string;
  geminiAnalysisModel: string;
  geminiLiveModel: string;
  openrouterModel: string;

  customBaseUrl: string;
  customApiKey: string;
  customModelId: string;

  currentProfileId: string;
  recordingLanguage: 'zh-TW' | 'zh-TW-nan' | 'en-US' | 'ja-JP';
  voiceName: string;
  selectedMicrophoneId: string;

  // Custom Presets
  presetCommands: PresetCommand[];

  // Report Templates
  reportTemplates: ReportTemplate[];
  activeTemplateId: string;

  // Behavior Settings
  aiInteractionMode: 'passive' | 'active';

  // Display Settings
  uiFontSize: 'sm' | 'md' | 'lg';
  contentFontSize: 'sm' | 'md' | 'lg' | 'xl';
  navFontSize: number; // New: Manual control for navigation font size (px)
  fontFamily: 'sans' | 'serif' | 'mono';

  // Layout Dimensions (New)
  sidebarWidth: number;
  assistantWidth: number;

  // Audio Settings
  noiseThreshold: number;
  autoDimDelay?: number; // Seconds of inactivity during recording before dimming screen (0 = off)

  // Theme Settings (Restored)
  themeMode: 'preset' | 'custom' | 'system';
  themePreset: ThemePreset;
  customColors: {
    background: string;
    surface: string;
    primary: string;
    secondary: string;
    text: string;
    icon: string; // Added icon color
  };
}

export interface ProfileDocument {
  id: string;
  name: string;
  content: string;
  type: string;
  dateAdded: number;
}

export interface KnowledgeProfile {
  id: string;
  name: string;
  description: string;
  documents: ProfileDocument[];
}

export interface AudioVisualizerData {
  volume: number;
  frequencyData: Uint8Array;
}

export interface TemporaryFile {
  id: string;
  name: string;
  content: string;
}