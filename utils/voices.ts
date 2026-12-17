export interface GeminiVoiceOption {
    /** Official Gemini Live / Studio prebuiltVoiceConfig.voiceName */
    name: string;
    /** Display label */
    label: string;
    /** Verified voice gender */
    gender: '女聲' | '男聲';
    /** Traditional Chinese voice style description */
    style: string;
    /** Featured in curated quick filter */
    featured?: boolean;
}

/**
 * Complete 30 official Gemini Live / Studio prebuilt voices.
 */
export const GEMINI_VOICES: GeminiVoiceOption[] = [
    // Female voices (14)
    { name: 'Aoede', label: 'Aoede', gender: '女聲', style: '輕鬆自然', featured: true },
    { name: 'Kore', label: 'Kore', gender: '女聲', style: '堅定清晰', featured: true },
    { name: 'Zephyr', label: 'Zephyr', gender: '女聲', style: '明亮開朗', featured: true },
    { name: 'Leda', label: 'Leda', gender: '女聲', style: '年輕活力', featured: true },
    { name: 'Sulafat', label: 'Sulafat', gender: '女聲', style: '溫暖療癒', featured: true },
    { name: 'Vindemiatrix', label: 'Vindemiatrix', gender: '女聲', style: '溫柔細膩', featured: true },
    { name: 'Achernar', label: 'Achernar', gender: '女聲', style: '輕柔舒緩' },
    { name: 'Gacrux', label: 'Gacrux', gender: '女聲', style: '成熟穩重' },
    { name: 'Erinome', label: 'Erinome', gender: '女聲', style: '清晰俐落' },
    { name: 'Despina', label: 'Despina', gender: '女聲', style: '滑順悅耳' },
    { name: 'Callirrhoe', label: 'Callirrhoe', gender: '女聲', style: '隨和自在' },
    { name: 'Autonoe', label: 'Autonoe', gender: '女聲', style: '明快清亮' },
    { name: 'Laomedeia', label: 'Laomedeia', gender: '女聲', style: '朝氣輕快' },
    { name: 'Pulcherrima', label: 'Pulcherrima', gender: '女聲', style: '明朗積極' },

    // Male voices (16)
    { name: 'Puck', label: 'Puck', gender: '男聲', style: '輕快朝氣', featured: true },
    { name: 'Charon', label: 'Charon', gender: '男聲', style: '沉穩資訊', featured: true },
    { name: 'Fenrir', label: 'Fenrir', gender: '男聲', style: '熱血張力', featured: true },
    { name: 'Orus', label: 'Orus', gender: '男聲', style: '穩重堅定', featured: true },
    { name: 'Achird', label: 'Achird', gender: '男聲', style: '友善親切', featured: true },
    { name: 'Sadaltager', label: 'Sadaltager', gender: '男聲', style: '博學知性', featured: true },
    { name: 'Iapetus', label: 'Iapetus', gender: '男聲', style: '字正清晰' },
    { name: 'Sadachbia', label: 'Sadachbia', gender: '男聲', style: '生動活潑' },
    { name: 'Algieba', label: 'Algieba', gender: '男聲', style: '圓潤流暢' },
    { name: 'Schedar', label: 'Schedar', gender: '男聲', style: '溫和平穩' },
    { name: 'Umbriel', label: 'Umbriel', gender: '男聲', style: '輕鬆親切' },
    { name: 'Zubenelgenubi', label: 'Zubenelgenubi', gender: '男聲', style: '自然隨興' },
    { name: 'Alnilam', label: 'Alnilam', gender: '男聲', style: '沉實有力' },
    { name: 'Rasalgethi', label: 'Rasalgethi', gender: '男聲', style: '條理播報' },
    { name: 'Enceladus', label: 'Enceladus', gender: '男聲', style: '柔和氣音' },
    { name: 'Algenib', label: 'Algenib', gender: '男聲', style: '沙啞磁性' },
];

export const findVoiceOption = (name?: string): GeminiVoiceOption | undefined =>
    GEMINI_VOICES.find((v) => v.name === name);

export interface PersonaPreset {
    id: string;
    label: string;
    icon: string;
    description: string;
    promptDirective: string;
}

export const XIAOJIAREN_PERSONAS: PersonaPreset[] = [
    {
        id: 'warm_family',
        label: '溫暖家人',
        icon: '🏠',
        description: '溫暖貼心、真誠陪伴，像家人一樣自然聊天',
        promptDirective: '保持像親近家人般的溫暖親切與真誠關心，自然體貼、適時叮嚀與鼓勵。',
    },
    {
        id: 'cheerful_friend',
        label: '活力摯友',
        icon: '✨',
        description: '開朗風趣、節奏輕快，陪伴聊生活趣事與放鬆',
        promptDirective: '展現開朗活潑、幽默風趣的摯友口吻，充滿正能量，聊天輕鬆有互動感。',
    },
    {
        id: 'calm_mentor',
        label: '沉穩知性',
        icon: '🧭',
        description: '冷靜溫和、條理分析，適合討論事情與釐清思緒',
        promptDirective: '說話沉穩冷靜、富有洞察力與同理心，幫對方條理分析問題並給出安心穩重的建議。',
    },
    {
        id: 'concise_assistant',
        label: '俐落秘書',
        icon: '⚡',
        description: '精準明快、重點先講，工作待辦與查詢效率最高',
        promptDirective: '語氣親切但節奏明快精煉，重點結論優先呈現，避免贅字，像得力的專屬生活秘書。',
    },
    {
        id: 'gentle_elder',
        label: '溫柔叮嚀',
        icon: '🍵',
        description: '從容細膩、像貼心長輩般柔和照應日常細節',
        promptDirective: '語氣從容溫潤、柔和舒緩，帶著親切暖心的關懷，溫和叮嚀生活作息與照顧自己。',
    },
];

const CHAT_VOICE_CONFIG_KEY = 'xiaojiaren_voice_persona_v1';
const TRANSLATOR_VOICE_KEY = 'meetsec_translator_voice_v1';
const COOKING_GUARD_VOICE_KEY = 'meetsec_cooking_guard_voice_v1';

export type AntiInterruptMode = 'finish_speaking' | 'allow_barge_in';
export type TurnDetectMode = 'auto' | 'manual';

export interface XiaoJiaRenVoiceConfig {
    voiceName: string;
    personaId: string;
    customStyleNote: string;
    understandTaigiMix?: boolean;
    /** 'finish_speaking' prevents room noise or speaker bleed from cutting off XiaoJiaRen mid-story */
    antiInterruptMode?: AntiInterruptMode;
    /** Raises ambient noise floor & pause tolerance so user sentences aren't cut off early */
    ambientNoiseShield?: boolean;
    /** 'auto' uses server VAD; 'manual' disables auto-VAD until user clicks 'Done speaking' for long monologues */
    turnDetectMode?: TurnDetectMode;
}

export const DEFAULT_XIAOJIAREN_VOICE_CONFIG: XiaoJiaRenVoiceConfig = {
    voiceName: 'Sulafat',
    personaId: 'warm_family',
    customStyleNote: '',
    understandTaigiMix: false,
    antiInterruptMode: 'finish_speaking',
    ambientNoiseShield: true,
    turnDetectMode: 'auto',
};

export function loadXiaoJiaRenVoiceConfig(): XiaoJiaRenVoiceConfig {
    try {
        const raw = localStorage.getItem(CHAT_VOICE_CONFIG_KEY);
        if (!raw) return DEFAULT_XIAOJIAREN_VOICE_CONFIG;
        const parsed = JSON.parse(raw);
        const antiInterruptMode: AntiInterruptMode =
            parsed.antiInterruptMode === 'allow_barge_in' ? 'allow_barge_in' : 'finish_speaking';
        const turnDetectMode: TurnDetectMode =
            parsed.turnDetectMode === 'manual' ? 'manual' : 'auto';
        return {
            voiceName: typeof parsed.voiceName === 'string' && findVoiceOption(parsed.voiceName)
                ? parsed.voiceName
                : DEFAULT_XIAOJIAREN_VOICE_CONFIG.voiceName,
            personaId: typeof parsed.personaId === 'string' && XIAOJIAREN_PERSONAS.some((p) => p.id === parsed.personaId)
                ? parsed.personaId
                : DEFAULT_XIAOJIAREN_VOICE_CONFIG.personaId,
            customStyleNote: typeof parsed.customStyleNote === 'string' ? parsed.customStyleNote : '',
            understandTaigiMix: parsed.understandTaigiMix === true,
            antiInterruptMode,
            ambientNoiseShield: parsed.ambientNoiseShield !== false,
            turnDetectMode,
        };
    } catch {
        return DEFAULT_XIAOJIAREN_VOICE_CONFIG;
    }
}

export function saveXiaoJiaRenVoiceConfig(config: XiaoJiaRenVoiceConfig): void {
    try {
        localStorage.setItem(CHAT_VOICE_CONFIG_KEY, JSON.stringify(config));
    } catch {
        // Ignore storage quota issues
    }
}

export function loadTranslatorVoice(fallback = 'Kore'): string {
    try {
        const saved = localStorage.getItem(TRANSLATOR_VOICE_KEY);
        if (saved && findVoiceOption(saved)) return saved;
    } catch {
        // Ignore
    }
    return fallback;
}

export function saveTranslatorVoice(voiceName: string): void {
    try {
        localStorage.setItem(TRANSLATOR_VOICE_KEY, voiceName);
    } catch {
        // Ignore
    }
}

export function loadCookingGuardVoice(): string {
    try {
        const saved = localStorage.getItem(COOKING_GUARD_VOICE_KEY);
        if (saved && findVoiceOption(saved)) return saved;
    } catch {
        // Ignore
    }
    return '';
}

export function saveCookingGuardVoice(voiceName: string): void {
    try {
        if (!voiceName) {
            localStorage.removeItem(COOKING_GUARD_VOICE_KEY);
        } else {
            localStorage.setItem(COOKING_GUARD_VOICE_KEY, voiceName);
        }
    } catch {
        // Ignore
    }
}
