import React, { useMemo, useState } from 'react';
import { GEMINI_VOICES, GeminiVoiceOption } from '../utils/voices';

type VoiceFilter = 'featured' | 'all' | '女聲' | '男聲';
type AccentTheme = 'primary' | 'purple' | 'emerald' | 'amber';

interface VoicePickerGridProps {
    selectedVoice: string;
    onSelect: (voiceName: string) => void;
    accent?: AccentTheme;
    columnsClass?: string;
    maxHeightClass?: string;
    initialFilter?: VoiceFilter;
}

const ACCENT_STYLES: Record<AccentTheme, { activeItem: string; activeTab: string }> = {
    primary: {
        activeItem: 'bg-primary/15 border-primary text-content font-semibold ring-1 ring-primary/30',
        activeTab: 'bg-primary text-white border-primary',
    },
    purple: {
        activeItem: 'bg-purple-500/20 border-purple-500/60 text-purple-900 dark:text-purple-200 font-semibold',
        activeTab: 'bg-purple-600 text-white border-purple-600',
    },
    emerald: {
        activeItem: 'bg-emerald-500/20 border-emerald-500/60 text-emerald-900 dark:text-emerald-200 font-semibold',
        activeTab: 'bg-emerald-600 text-white border-emerald-600',
    },
    amber: {
        activeItem: 'bg-amber-500/20 border-amber-500/60 text-amber-900 dark:text-amber-200 font-semibold',
        activeTab: 'bg-amber-600 text-white border-amber-600',
    },
};

/**
 * Shared 30-voice selector grid with category filtering for Meeting, Translator, and XiaoJiaRen views.
 */
const VoicePickerGrid: React.FC<VoicePickerGridProps> = ({
    selectedVoice,
    onSelect,
    accent = 'primary',
    columnsClass = 'grid-cols-2 sm:grid-cols-3',
    maxHeightClass = 'max-h-56',
    initialFilter = 'featured',
}) => {
    const [filter, setFilter] = useState<VoiceFilter>(() => {
        const selected = GEMINI_VOICES.find((v) => v.name === selectedVoice);
        if (initialFilter === 'featured' && selected && !selected.featured) {
            return 'all';
        }
        return initialFilter;
    });

    const filteredVoices = useMemo<GeminiVoiceOption[]>(() => {
        if (filter === 'featured') return GEMINI_VOICES.filter((v) => v.featured);
        if (filter === '女聲') return GEMINI_VOICES.filter((v) => v.gender === '女聲');
        if (filter === '男聲') return GEMINI_VOICES.filter((v) => v.gender === '男聲');
        return GEMINI_VOICES;
    }, [filter]);

    const styles = ACCENT_STYLES[accent];
    const femaleCount = useMemo(() => GEMINI_VOICES.filter((v) => v.gender === '女聲').length, []);
    const maleCount = GEMINI_VOICES.length - femaleCount;

    return (
        <div className="space-y-2">
            {/* Filter tabs */}
            <div className="flex flex-wrap gap-1">
                {([
                    { id: 'featured' as VoiceFilter, label: '🌟 精選推薦' },
                    { id: 'all' as VoiceFilter, label: `全部 (${GEMINI_VOICES.length})` },
                    { id: '女聲' as VoiceFilter, label: `👩 女聲 (${femaleCount})` },
                    { id: '男聲' as VoiceFilter, label: `👨 男聲 (${maleCount})` },
                ]).map((tab) => (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => setFilter(tab.id)}
                        className={`px-2 py-1 rounded-md text-xs border transition-colors ${
                            filter === tab.id
                                ? styles.activeTab
                                : 'bg-surface dark:bg-zinc-800/70 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400'
                        }`}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Scrollable Grid */}
            <div
                className={`grid ${columnsClass} gap-1.5 ${maxHeightClass} overflow-y-auto overscroll-contain touch-pan-y pr-1 custom-scrollbar`}
                style={{ WebkitOverflowScrolling: 'touch' }}
            >
                {filteredVoices.map((v) => {
                    const isSelected = selectedVoice === v.name;
                    return (
                        <button
                            key={v.name}
                            type="button"
                            onClick={() => onSelect(v.name)}
                            className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border transition-all text-left min-w-0 ${
                                isSelected
                                    ? styles.activeItem
                                    : 'bg-surface dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600'
                            }`}
                        >
                            <span className="text-sm shrink-0">{v.gender === '女聲' ? '👩' : '👨'}</span>
                            <div className="min-w-0 flex-1">
                                <p className="text-xs font-medium truncate">{v.label}</p>
                                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 truncate">
                                    {v.style}
                                </p>
                            </div>
                        </button>
                    );
                })}
            </div>
        </div>
    );
};

export default VoicePickerGrid;
