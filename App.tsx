import React, { useState } from 'react';
import { AppProvider, useApp } from './contexts/AppContext';
import { LiveProvider } from './contexts/LiveContext';
import { useLive } from './hooks/useLive';
import { ConnectionState } from './types';
import Transcript from './components/Transcript';
import Controls from './components/Controls';

import AudioVisualizer from './components/AudioVisualizer';
import RecorderView from './components/RecorderView';
import TranslatorView from './components/TranslatorView';
import ChatView from './components/ChatView';
import Sidebar from './components/Sidebar';
import AssistantPanel from './components/AssistantPanel';
import RecordingDimOverlay from './components/RecordingDimOverlay';

const getModelDisplayName = (modelId: string): string => {
  const map: Record<string, string> = {
    'gemini-3.8-live': '3.8 Live',
    'gemini-3.8-live-extended-thinking': '3.8 Live (深度推理)',
    'gemini-3.1-flash-live-preview': '3.1 Flash Live',
    'gemini-2.5-flash-native-audio-preview-12-2025': '2.5 Flash Audio',
  };
  return map[modelId] || modelId.toUpperCase().replace('GEMINI-', '').replace('-PREVIEW', '');
};

const AppLayout: React.FC = () => {
  const { isSidebarOpen, setSidebarOpen, settings, viewMode } = useApp();
  const { connectionState, sessionDuration } = useLive();

  const formatSessionTime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return h > 0
      ? `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
      : `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Mobile Tab State: 'transcript' (default) or 'assistant'
  // using boolean: false = transcript, true = assistant
  const [isMobileAssistantOpen, setIsMobileAssistantOpen] = useState(false);

  // Map settings to Tailwind classes
  const fontFamilyClass = {
    'sans': 'font-sans',
    'serif': 'font-serif',
    'mono': 'font-mono'
  }[settings.fontFamily] || 'font-sans';

  const uiFontSizeClass = {
    'sm': 'text-xs',
    'md': 'text-sm',
    'lg': 'text-base'
  }[settings.uiFontSize] || 'text-sm';

  return (
    <div className={`flex h-screen supports-[height:100dvh]:h-dvh bg-background text-content overflow-hidden selection:bg-primary/25 ${fontFamilyClass} ${uiFontSizeClass}`}>

      {/* 1. History & Settings Sidebar */}
      <Sidebar />

      {/* Sidebar Toggle for when it is closed (Desktop/Tablet/Mobile) */}
      {!isSidebarOpen && (
        <div className="fixed lg:absolute top-[max(0.75rem,env(safe-area-inset-top))] left-3 z-50">
          <button
            onClick={() => setSidebarOpen(true)}
            aria-label="開啟側邊選單"
            title="開啟側邊選單"
            className="p-2.5 rounded-xl bg-surface/90 border border-zinc-200 dark:border-zinc-700/80 text-zinc-700 dark:text-zinc-300 hover:text-content hover:border-primary/50 transition-colors shadow-lg backdrop-blur-md"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
        </div>
      )}

      {/* 2. Main Stage (Live) */}
      {/* On Mobile: Hidden if Assistant is OPEN */}
      <main className={`flex-1 flex flex-col relative min-w-0 overflow-hidden bg-background ${isMobileAssistantOpen ? 'hidden md:flex' : 'flex'}`}>

        {/* Background Ambient */}
        <div className="absolute top-0 left-0 w-full h-full pointer-events-none z-0 opacity-40">
          <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-blue-600/10 rounded-full blur-[100px]"></div>
          <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-purple-600/10 rounded-full blur-[100px]"></div>
        </div>

        {/* Header/Status Bar - Hidden in chat mode for immersion */}
        {viewMode !== 'chat' && (
        <header className={`flex items-center justify-between gap-2 px-4 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 border-b border-zinc-200/80 dark:border-zinc-800/70 bg-surface/65 backdrop-blur-md z-10 shrink-0 pl-16 ${isSidebarOpen ? 'lg:pl-6' : ''}`}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)] shrink-0" aria-hidden="true"></span>
            <span className="text-xs font-mono font-medium text-zinc-700 dark:text-zinc-300 tracking-wide truncate">系統就緒 · {settings.appName}</span>
          </div>
          <div className="text-xs text-zinc-700 dark:text-zinc-300 font-mono flex items-center gap-2 px-2.5 py-1 rounded-full bg-zinc-100/90 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/70 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-primary" aria-hidden="true"></span>
            <span>{getModelDisplayName(settings.geminiLiveModel)}</span>
          </div>
        </header>
        )}

        {/* Content Container */}
        <div className="flex-1 flex flex-col relative z-10 overflow-hidden min-h-0 pb-0">

          {/* Visualizer Floating Overlay */}
          {viewMode === 'meeting' && (
            <div className="absolute top-4 right-4 z-20 pointer-events-none opacity-50 mix-blend-screen hidden md:block">
              {/* Hidden visualizer on mobile to save space/performance */}
              <AudioVisualizer />
            </div>
          )}

          {viewMode === 'recording' ? (
            <div className="flex-1 relative flex flex-col min-h-0 bg-background z-30">
              <RecorderView />
            </div>
          ) : viewMode === 'translator' ? (
            <div className="flex-1 relative flex flex-col min-h-0 z-30">
              <TranslatorView />
            </div>
          ) : viewMode === 'chat' ? (
            <div className="flex-1 relative flex flex-col min-h-0 z-30">
              <ChatView />
            </div>
          ) : (
            <>
              {/* Transcript Area */}
              <div className="flex-1 relative flex flex-col min-h-0">
                <Transcript />
              </div>

              {/* Controls Bar */}
              {/* Added padding bottom on mobile to account for the bottom nav bar + raised controls */}
              <div className="shrink-0 z-30 pb-24 md:pb-0">
                <Controls />
              </div>
            </>
          )}
        </div>
      </main>

      {/* 3. Right Panel (Assistant) */}
      {/* On Mobile: Visible ONLY if Assistant is OPEN */}
      {viewMode === 'meeting' && (
        <div className={`
             md:flex md:static md:z-auto md:bg-transparent
             ${isMobileAssistantOpen ? 'fixed top-0 left-0 right-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:inset-auto z-40 bg-background flex flex-col' : 'hidden'}
         `}>
          <AssistantPanel />
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (Visible ONLY on Mobile + Meeting Mode) */}
      {viewMode === 'meeting' && (
        <nav aria-label="行動版檢視切換" className="md:hidden fixed bottom-0 left-0 w-full z-[100] bg-surface/95 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
          <div className="flex items-center p-2 gap-2">
            <button
              onClick={() => setIsMobileAssistantOpen(false)}
              className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-medium transition-all ${!isMobileAssistantOpen ? 'bg-primary text-white shadow-md shadow-primary/20' : 'text-zinc-600 dark:text-zinc-400 hover:text-content active:bg-zinc-200/60 dark:active:bg-zinc-800/50'}`}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>
              <span className="text-sm">即時逐字稿</span>
            </button>
            <button
              onClick={() => setIsMobileAssistantOpen(true)}
              className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-medium transition-all ${isMobileAssistantOpen ? 'bg-primary text-white shadow-md shadow-primary/20' : 'text-zinc-600 dark:text-zinc-400 hover:text-content active:bg-zinc-200/60 dark:active:bg-zinc-800/50'}`}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
              <span className="text-sm">AI 助手</span>
            </button>
          </div>
        </nav>
      )}

      {/* Low-power auto-dim overlay during active Meeting recording */}
      <RecordingDimOverlay
        isActive={viewMode === 'meeting' && connectionState === ConnectionState.CONNECTED}
        delaySeconds={settings.autoDimDelay ?? 10}
        durationText={formatSessionTime(sessionDuration)}
        statusLabel="會議即時錄音中"
      />
    </div>
  );
};

const App: React.FC = () => {
  return (
    <AppProvider>
      <LiveProvider>
        <AppLayout />
      </LiveProvider>
    </AppProvider>
  );
};

export default App;
