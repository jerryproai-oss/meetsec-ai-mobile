import { KnowledgeProfile } from '../types';
import { runWithGeminiFallback, extractGeminiText } from './geminiRetry';

export type MemoryCategory = 'profile' | 'preference' | 'family' | 'work' | 'reminder' | 'fact';

export interface MemoryCategoryMeta {
  id: MemoryCategory;
  label: string;
  icon: string;
}

export const MEMORY_CATEGORIES: MemoryCategoryMeta[] = [
  { id: 'profile', label: '基本資料', icon: '👤' },
  { id: 'preference', label: '喜好禁忌', icon: '❤️' },
  { id: 'family', label: '家人關係', icon: '👨‍👩‍👧' },
  { id: 'work', label: '工作事務', icon: '💼' },
  { id: 'reminder', label: '固定提醒', icon: '⏰' },
  { id: 'fact', label: '其他筆記', icon: '📝' },
];

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  content: string;
  createdAt: number;
  updatedAt: number;
  source: 'manual' | 'pin' | 'auto';
}

export interface EpisodeSummary {
  id: string;
  dateStr: string;
  summary: string;
  timestamp: number;
}

export interface PersistedChatSource {
  title: string;
  uri: string;
}

export interface PersistedChatMessage {
  id: string;
  role: 'user' | 'ai';
  text: string;
  timestamp: number;
  sources?: PersistedChatSource[];
}

export interface FamilyMemoryStore {
  userNickname: string;
  familyNotes: string;
  memories: MemoryItem[];
  episodes: EpisodeSummary[];
  attachedProfileIds: string[];
  autoExtractEnabled: boolean;
}

const MEMORY_STORAGE_KEY = 'meetsec_family_memory_v1';
const CHAT_HISTORY_STORAGE_KEY = 'meetsec_family_chat_history_v1';
const MAX_CHAT_HISTORY = 60;
const MAX_EPISODES = 5;
const MAX_MEMORIES = 100;

export const defaultFamilyMemoryStore: FamilyMemoryStore = {
  userNickname: '',
  familyNotes: '',
  memories: [],
  episodes: [],
  attachedProfileIds: [],
  autoExtractEnabled: true,
};

export function loadFamilyMemory(): FamilyMemoryStore {
  try {
    const raw = localStorage.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return { ...defaultFamilyMemoryStore };
    const parsed = JSON.parse(raw);
    return {
      userNickname: typeof parsed.userNickname === 'string' ? parsed.userNickname : '',
      familyNotes: typeof parsed.familyNotes === 'string' ? parsed.familyNotes : '',
      memories: Array.isArray(parsed.memories) ? parsed.memories : [],
      episodes: Array.isArray(parsed.episodes) ? parsed.episodes : [],
      attachedProfileIds: Array.isArray(parsed.attachedProfileIds) ? parsed.attachedProfileIds : [],
      autoExtractEnabled: typeof parsed.autoExtractEnabled === 'boolean' ? parsed.autoExtractEnabled : true,
    };
  } catch {
    return { ...defaultFamilyMemoryStore };
  }
}

export function saveFamilyMemory(store: FamilyMemoryStore): void {
  try {
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(store));
  } catch (err) {
    console.warn('[FamilyMemory] Failed to save memory store:', err);
  }
}

export function loadFamilyChatHistory(): PersistedChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        (m.role === 'user' || m.role === 'ai') &&
        typeof m.text === 'string' &&
        typeof m.timestamp === 'number'
    );
  } catch {
    return [];
  }
}

export function saveFamilyChatHistory(messages: PersistedChatMessage[]): void {
  try {
    const finalized = messages
      .filter((m) => m.text && m.text.trim().length > 0)
      .slice(-MAX_CHAT_HISTORY);
    localStorage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(finalized));
  } catch (err) {
    console.warn('[FamilyMemory] Failed to save chat history:', err);
  }
}

function normalizeMemoryText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function addOrMergeMemoryItem(
  store: FamilyMemoryStore,
  content: string,
  category: MemoryCategory = 'fact',
  source: MemoryItem['source'] = 'manual'
): { store: FamilyMemoryStore; added: boolean } {
  const clean = content.trim();
  if (!clean) return { store, added: false };

  const norm = normalizeMemoryText(clean);
  const existingIdx = store.memories.findIndex((m) => normalizeMemoryText(m.content) === norm);

  if (existingIdx >= 0) {
    const updated = [...store.memories];
    updated[existingIdx] = {
      ...updated[existingIdx],
      category,
      updatedAt: Date.now(),
    };
    return { store: { ...store, memories: updated }, added: false };
  }

  const now = Date.now();
  const nextItem: MemoryItem = {
    id: `mem-${now}-${Math.random().toString(36).slice(2, 6)}`,
    category,
    content: clean,
    createdAt: now,
    updatedAt: now,
    source,
  };

  return {
    store: {
      ...store,
      memories: [nextItem, ...store.memories].slice(0, MAX_MEMORIES),
    },
    added: true,
  };
}

export function addEpisodeSummary(store: FamilyMemoryStore, summary: string): FamilyMemoryStore {
  const clean = summary.trim();
  if (!clean) return store;

  const now = Date.now();
  const dateStr = new Date(now).toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  const nextEpisode: EpisodeSummary = {
    id: `ep-${now}`,
    dateStr,
    summary: clean,
    timestamp: now,
  };

  return {
    ...store,
    episodes: [nextEpisode, ...store.episodes].slice(0, MAX_EPISODES),
  };
}

export function getCategoryLabel(category: MemoryCategory): string {
  return MEMORY_CATEGORIES.find((c) => c.id === category)?.label || '筆記';
}

export function buildMemoryPromptSection(
  store: FamilyMemoryStore,
  profiles: KnowledgeProfile[],
  mode: 'voice' | 'text'
): string {
  const sections: string[] = [];

  if (store.userNickname.trim()) {
    sections.push(`- 使用者希望的稱呼：**${store.userNickname.trim()}**`);
  }

  if (store.familyNotes.trim()) {
    sections.push(`- 常用背景備忘：\n${store.familyNotes.trim()}`);
  }

  if (store.memories.length > 0) {
    const limit = mode === 'voice' ? 25 : 40;
    const items = store.memories
      .slice(0, limit)
      .map((m) => `  • [${getCategoryLabel(m.category)}] ${m.content}`)
      .join('\n');
    sections.push(`- 已記住的重要個人／家庭／工作事實（請自然運用，無須重複詢問對方）：\n${items}`);
  }

  if (store.episodes.length > 0) {
    const epLimit = mode === 'voice' ? 3 : 5;
    const eps = store.episodes
      .slice(0, epLimit)
      .map((ep) => `  • (${ep.dateStr}) ${ep.summary}`)
      .join('\n');
    sections.push(`- 最近對話前情提要：\n${eps}`);
  }

  const attachedProfiles = profiles.filter((p) => store.attachedProfileIds.includes(p.id));
  if (attachedProfiles.length > 0) {
    const maxChars = mode === 'voice' ? 6000 : 14000;
    let usedChars = 0;
    const docBlocks: string[] = [];

    for (const profile of attachedProfiles) {
      if (profile.documents.length === 0) continue;
      for (const doc of profile.documents) {
        if (usedChars >= maxChars) break;
        const remaining = maxChars - usedChars;
        const snippet = doc.content.slice(0, remaining);
        usedChars += snippet.length;
        const truncatedTag = doc.content.length > remaining ? '\n...(已截斷過長內容)' : '';
        docBlocks.push(`【知識庫：${profile.name} / ${doc.name}】\n${snippet}${truncatedTag}`);
      }
    }

    if (docBlocks.length > 0) {
      sections.push(`- 掛載的個人知識庫參考資料：\n${docBlocks.join('\n\n')}`);
    }
  }

  if (sections.length === 0) {
    return '';
  }

  return `\n## 【小家人的長期記憶與背景知識（永久記住，勿忘）】\n${sections.join('\n')}\n`;
}

export function mergeImportedMemory(
  current: FamilyMemoryStore,
  rawJson: string
): { store: FamilyMemoryStore; addedMemories: number; addedEpisodes: number } {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('無效的記憶備份檔案格式');
  }

  let next: FamilyMemoryStore = {
    ...current,
    userNickname: typeof parsed.userNickname === 'string' && parsed.userNickname.trim()
      ? parsed.userNickname.trim()
      : current.userNickname,
    familyNotes: typeof parsed.familyNotes === 'string' && parsed.familyNotes.trim()
      ? (current.familyNotes.trim() && current.familyNotes.trim() !== parsed.familyNotes.trim()
          ? `${current.familyNotes.trim()}\n${parsed.familyNotes.trim()}`
          : parsed.familyNotes.trim())
      : current.familyNotes,
    attachedProfileIds: Array.isArray(parsed.attachedProfileIds)
      ? Array.from(new Set([...current.attachedProfileIds, ...parsed.attachedProfileIds.filter((id: unknown) => typeof id === 'string')]))
      : current.attachedProfileIds,
  };

  let addedMemories = 0;
  if (Array.isArray(parsed.memories)) {
    for (const item of parsed.memories) {
      if (item && typeof item.content === 'string') {
        const validCategory: MemoryCategory = MEMORY_CATEGORIES.some((c) => c.id === item.category)
          ? item.category
          : 'fact';
        const res = addOrMergeMemoryItem(next, item.content, validCategory, item.source || 'manual');
        next = res.store;
        if (res.added) addedMemories++;
      }
    }
  }

  let addedEpisodes = 0;
  if (Array.isArray(parsed.episodes)) {
    const existingSummaries = new Set(next.episodes.map((e) => normalizeMemoryText(e.summary)));
    const incoming: EpisodeSummary[] = [];
    for (const ep of parsed.episodes) {
      if (ep && typeof ep.summary === 'string' && !existingSummaries.has(normalizeMemoryText(ep.summary))) {
        existingSummaries.add(normalizeMemoryText(ep.summary));
        incoming.push({
          id: ep.id || `ep-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          dateStr: typeof ep.dateStr === 'string' ? ep.dateStr : '匯入紀錄',
          summary: ep.summary.trim(),
          timestamp: typeof ep.timestamp === 'number' ? ep.timestamp : Date.now(),
        });
        addedEpisodes++;
      }
    }
    next = {
      ...next,
      episodes: [...next.episodes, ...incoming]
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, MAX_EPISODES),
    };
  }

  return { store: next, addedMemories, addedEpisodes };
}

export interface ExtractedMemoryResult {
  episodeSummary: string;
  facts: Array<{ category: MemoryCategory; content: string }>;
}

/**
 * Uses Gemini to extract a short episode summary and durable personal/family/work facts
 * from a conversation segment so the user doesn't have to repeat details next time.
 */
export async function extractMemoriesFromConversation(
  messages: PersistedChatMessage[],
  existingStore: FamilyMemoryStore,
  rawGeminiKeys: string,
  preferredModel?: string
): Promise<ExtractedMemoryResult> {
  const meaningful = messages.filter((m) => m.text && m.text.trim().length > 0).slice(-24);
  if (meaningful.length < 2) {
    return { episodeSummary: '', facts: [] };
  }

  const transcript = meaningful
    .map((m) => `${m.role === 'user' ? '使用者' : '小家人'}: ${m.text}`)
    .join('\n');

  const existingList = existingStore.memories
    .slice(0, 30)
    .map((m) => `- ${m.content}`)
    .join('\n');

  const prompt = `請從以下「使用者與小家人」的對話紀錄中，整理兩件事並回傳純 JSON（所有欄位文字必須嚴格使用【繁體中文／台灣正體字】，嚴禁使用簡體中文）：
1. "episodeSummary": 一句 20～65 字繁體中文摘要，說明這次聊了什麼重點（例如「討論生產部週會進度與下次看診提醒」）。
2. "facts": 陣列，僅抽取「值得長期記住、下次對話不用再重複問」的穩定事實（例如姓名稱呼、家人關係、飲食喜好/禁忌、公司與職責、固定行程、個人習慣）。如果只是天氣查詢、問候或一次性資訊，請留空陣列 []。
   每筆物件格式：{"category": "profile"|"preference"|"family"|"work"|"reminder"|"fact", "content": "簡短明確的繁體中文事實陳述"}

既有的長期記憶（請勿重複抽取相同內容）：
${existingList || '（尚無）'}

對話紀錄：
${transcript}

請只回傳合法 JSON 物件，不要加說明文字：
{"episodeSummary": "...", "facts": [{"category": "fact", "content": "..."}]}`;

  const rawText = await runWithGeminiFallback({
    rawKeys: rawGeminiKeys,
    primaryModel: preferredModel || 'gemini-3.5-flash-lite',
    actionLabel: '記憶自動整理失敗',
    task: async (ai, _key, model) => {
      const response = await ai.models.generateContent({
        model,
        contents: { role: 'user', parts: [{ text: prompt }] },
        config: {
          responseMimeType: 'application/json',
        },
      });
      return extractGeminiText(response, model);
    },
  });

  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  const parsed = JSON.parse(cleaned);
  const episodeSummary = typeof parsed?.episodeSummary === 'string' ? parsed.episodeSummary.trim() : '';
  const validCategories = new Set<MemoryCategory>(MEMORY_CATEGORIES.map((c) => c.id));

  const facts: Array<{ category: MemoryCategory; content: string }> = [];
  if (Array.isArray(parsed?.facts)) {
    for (const item of parsed.facts) {
      if (item && typeof item.content === 'string' && item.content.trim()) {
        const category: MemoryCategory = validCategories.has(item.category) ? item.category : 'fact';
        facts.push({ category, content: item.content.trim() });
      }
    }
  }

  return { episodeSummary, facts };
}
