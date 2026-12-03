import React, { useState } from 'react';
import { AppProvider, useApp } from './contexts/AppContext';
import { LiveProvider } from './contexts/LiveContext';
import { CookingGuardProvider, formatCountdown, useCookingGuard } from './contexts/CookingGuardContext';
import Transcript from './components/Transcript';
import Controls from './components/Controls';

import AudioVisualizer from './components/AudioVisualizer';
import RecorderView from './components/RecorderView';
import TranslatorView from './components/TranslatorView';
import ChatView from './components/ChatView';
import CookingGuardView from './components/CookingGuardView';
import Sidebar from './components/Sidebar';
import AssistantPanel from './components/AssistantPanel';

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
  const { isSidebarOpen, setSidebarOpen, settings, viewMode, setViewMode } = useApp();
  const {
    isRunning: isCookingRunning,
    activeTask: cookingTask,
    remainingSeconds: cookingRemainingSeconds,
    handleConfirmStoveOff,
  } = useCookingGuard();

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

        {/* Global Persistent Cooking Guard Status Bar (visible whenever running outside Cooking tab) */}
        {isCookingRunning && viewMode !== 'cooking' && (
          <div className={`z-30 shrink-0 px-3 sm:px-5 py-2 bg-gradient-to-r from-amber-500/20 via-red-500/15 to-amber-500/20 border-b border-amber-500/40 backdrop-blur-md flex items-center justify-between gap-2 ${viewMode === 'chat' ? 'pt-[max(0.6rem,env(safe-area-inset-top))] pl-16' : ''} ${viewMode === 'chat' && isSidebarOpen ? 'lg:pl-5' : ''}`}>
            <button
              type="button"
              onClick={() => setViewMode('cooking')}
              className="flex items-center gap-2 min-w-0 text-left group"
              title="點擊返回看火守護畫面"
            >
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
              <span className="text-xs sm:text-sm font-semibold text-amber-800 dark:text-amber-200 truncate group-hover:underline">
                {cookingTask.icon} {cookingTask.label}看火中
              </span>
              <span className="font-mono font-bold text-xs sm:text-sm text-red-700 dark:text-red-300 tabular-nums shrink-0">
                {formatCountdown(cookingRemainingSeconds)}
              </span>
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('cooking')}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-900 dark:text-amber-100 text-xs font-medium transition-colors"
              >
                查看
              </button>
              <button
                type="button"
                onClick={() => handleConfirmStoveOff('button')}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm transition-colors"
              >
                ✅ 已關火
              </button>
            </div>
          </div>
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
          ) : viewMode === 'cooking' ? (
            <div className="flex-1 relative flex flex-col min-h-0 bg-background z-30">
              <CookingGuardView />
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
    </div>
  );
};

const App: React.FC = () => {
  return (
    <AppProvider>
      <LiveProvider>
        <CookingGuardProvider>
          <AppLayout />
        </CookingGuardProvider>
      </LiveProvider>
    </AppProvider>
  );
};

export default App;
