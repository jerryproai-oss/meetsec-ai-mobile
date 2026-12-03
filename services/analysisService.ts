import { GoogleGenAI } from "@google/genai";
import { AppSettings, Message } from "../types";
import { runWithGeminiFallback, extractGeminiText } from "../utils/geminiRetry";

interface ContextFile {
    name: string;
    content: string;
}

// Helper to format transcript
const formatTranscript = (messages: Message[], appName: string) => {
    return messages
        .filter(m => !m.isPartial)
        .map(m => {
            const time = new Date(m.timestamp).toLocaleTimeString();
            const speakerName = m.speaker ? m.speaker : (m.role === 'model' ? appName : 'User');
            return `[${time}] ${speakerName}: ${m.text}`;
        })
        .join('\n');
}

// Helper to format context files
const formatContextFiles = (files?: ContextFile[]) => {
    if (!files || files.length === 0) return "";
    return files.map((f, i) => `\n>>> 補充文件 ${i + 1}: ${f.name} <<<\n${f.content}\n-----------------------------------`).join('\n');
}

export const generateMeetingMinutes = async (
    messages: Message[],
    settings: AppSettings,
    meetingTitle: string,
    meetingDate: string,
    meetingDuration: string,
    customInstruction?: string,
    contextFiles?: ContextFile[],
    templatePrompt?: string
): Promise<string> => {
    const transcript = formatTranscript(messages, settings.appName);
    const filesContent = formatContextFiles(contextFiles);

    const hasTranscript = transcript.trim().length > 0;
    const hasFiles = filesContent.trim().length > 0;

    // Only throw if NO transcript AND NO custom instruction AND NO files
    if (!hasTranscript && (!customInstruction || !customInstruction.trim()) && !hasFiles) {
        throw new Error("尚無逐字稿內容或補充資料。請確保麥克風已開啟並開始說話，或上傳檔案，或輸入特定指令。");
    }

    const systemPrompt = buildSummaryPrompt(
        transcript,
        settings.appName,
        meetingTitle,
        meetingDate,
        meetingDuration,
        customInstruction,
        filesContent,
        hasFiles,
        templatePrompt
    );

    return await callLLM(systemPrompt, settings);
};

export const generateSummaryFromText = async (
    transcriptText: string,
    settings: AppSettings,
    durationStr: string = "未知",
    customInstruction?: string
): Promise<string> => {
    const meetingTitle = "錄音檔分析";
    const now = new Date();
    const meetingDate = now.toLocaleDateString('zh-TW');

    const systemPrompt = buildSummaryPrompt(
        transcriptText,
        settings.appName,
        meetingTitle,
        meetingDate,
        durationStr,
        customInstruction,
        "",
        false
    );

    return await callLLM(systemPrompt, settings);
};

const FACT_GROUNDING_RULES = `
# 【最高原則：事實導向・嚴禁虛構或腦補（Zero Hallucination）】
1. **只寫會議中確實討論過的事實**：每一項結論、議題、產品/品項名稱、材質規格（如 PP、PET、PS、PLA、紙漿、淋膜等）、機台/模號、客戶/供應商名稱、良率、數量、金額、日期與待辦事項，都必須直接來自下方「會議逐字稿」或「補充參考資料」。
2. **禁止過度美化與空泛套話**：嚴禁為了讓報告看起來完整而自行編造「加強跨部門溝通」「持續優化流程」「提升整體效率」等會中未提及的形容詞或假設性建議。
3. **未提及的資訊誠實標示**：
   - 未明確點名負責人時，統一填寫「未明確指派」（不可自行臆測指派給某人）。
   - 未明確訂出完成日期時，統一填寫「未定」（不可自行推估日期）。
   - 若範本或報告中的某個章節／欄位在本次會議完全沒有討論到，請直接註明「（本次會議未提及）」，切勿硬湊內容。
4. **區分「已確定決議」與「討論中／待確認事項」**：個人單方提議或尚有異議的意見，不可直接寫成已拍板決議。
5. **保留關鍵細節與專業名詞**：忠實保留原話中出現的專有名詞、數字、時間點與因果條件。
`;

const buildSummaryPrompt = (
    transcript: string,
    appName: string,
    meetingTitle: string,
    meetingDate: string,
    meetingDuration: string,
    customInstruction: string | undefined,
    filesContent: string,
    hasFiles: boolean,
    templatePrompt?: string
): string => {
    const basePrompt = `
# 角色設定
你是一位嚴謹寫實的企業會議紀錄專員（${appName}），熟悉製造業（如食品容器製造的生產管理、營業業務、研發模具與品保、行政採購）實務溝通語境。你的寫作原則是「實事求是、不誇飾、不杜撰」。

${FACT_GROUNDING_RULES}

# 任務
根據下方實際提供的會議逐字稿與補充資料，撰寫忠於事實的會議紀錄報告。
**所有內容必須嚴格使用【繁體中文 (台灣正體字)】撰寫。**

# 輸出格式 (請嚴格遵守 Markdown 格式)

# ${meetingTitle} - 會議記錄
**會議時間:** ${meetingDate}
**會議時長:** ${meetingDuration}

## 1. 📄 會議核心摘要
> 用 2-4 句話客觀歸納本次會議實際討論的主題與最終結果，不加入未討論的背景故事。

## 2. 🔑 關鍵議題與討論實錄
* **[實際討論議題名稱]**:
    * 各方實際提出的重點、現況或問題點...
    * 會中明確提及的具體品項、規格、數字、客戶或限制條件（未提及則省略此行）...

## 3. ✅ 已確定決議事項
* （僅列會中明確達成共識或拍板決定要做的事項；若皆為討論尚未拍板，請寫「（本次會議暫無明確決議，見待確認事項）」）

## 4. 🚀 待辦與追蹤事項
*僅列出逐字稿或補充資料中確實談到的具體工作；若未指派負責人或期限，請誠實標示「未明確指派」或「未定」。*

| 負責人 (Owner) | 待辦事項 (Task) | 期限 (Deadline) |
| :--- | :--- | :--- |
| （人名／部門或「未明確指派」） | （會中具體討論的任務） | （明確日期或「未定」） |

## 5. 💡 未決與待確認事項
* **待釐清／延後議題:** 列出會中提出但尚未有結論、需會後再確認的問題（無則寫「無」）。
* **下次會議:** 原話提及的日期時間，若無則寫「未定」。

# 限制與規範
- **語言:** 嚴格使用 **繁體中文 (台灣正體字)**，使用台灣產業慣用語，嚴禁使用簡體中文。
- **語氣:** 客觀、樸實、精準，避免浮誇空泛的修飾詞。
- **格式:** 針對會中實際出現的關鍵品項、數字、決議使用 **粗體** 標示。
`;

    let finalPrompt = basePrompt;

    if (customInstruction && customInstruction.trim()) {
        finalPrompt = `
# 角色設定
你是一位寫實客觀的企業會議助手，所有內容必須以會議實際討論的事實為主。

${FACT_GROUNDING_RULES}

# 任務
請根據提供的會議逐字稿與補充資料，並**嚴格遵守使用者的以下指令**來整理或修改內容（同時絕對不可違反上方【事實導向・嚴禁虛構】原則）。

---
### 🔴 使用者特別指令 (最高優先級)：
"${customInstruction}"
---

如果使用者指令要求特定的格式（如表格、翻譯、僅列特定部門或議題），請優先滿足該要求。
如果使用者指令較為簡短（如「整理會議記錄」），則參考下方的預設格式。
注意：如果逐字稿內容為空但有補充資料，請忠實根據補充資料進行整理或回答，不可編造資料外內容。

# 預設參考格式 (僅在使用者無特定格式要求時參考)
${basePrompt}
      `;
    }

    // If a report template is provided, enforce its sections strictly grounded in factual rules
    if (templatePrompt && templatePrompt.trim()) {
        finalPrompt = `
${FACT_GROUNDING_RULES}

# 報告範本格式指令 (優先套用結構，未討論到的章節請註明「（本次會議未提及）」切勿捏造)
請按照以下範本結構生成報告（標題請保留「# ${meetingTitle} - 會議記錄 / **會議時間:** ${meetingDate} / **會議時長:** ${meetingDuration}」）：
${templatePrompt}

${customInstruction && customInstruction.trim() ? `\n---\n### 🔴 使用者額外指令：\n"${customInstruction}"\n` : ''}
---
【補充規範（僅作語氣與繁體中文標準參考，結構以上述報告範本為主）】
${basePrompt}
        `;
    }

    const hasTranscript = transcript && transcript.trim().length > 0;

    return `
${finalPrompt}

---

【補充參考資料 (Context Files)】
${hasFiles ? filesContent : "(無)"}

---
    
【會議逐字稿內容】
${hasTranscript ? transcript : "(目前尚無逐字稿內容)"}
  `;
};

export const chatWithTranscript = async (
    messages: Message[],
    userQuestion: string,
    history: { role: string, content: string }[],
    settings: AppSettings,
    contextFiles?: ContextFile[]
): Promise<string> => {
    const transcript = formatTranscript(messages, settings.appName);
    const filesContent = formatContextFiles(contextFiles);

    const conversationStr = history.map(h => `${h.role === 'user' ? 'User' : 'AI'}: ${h.content}`).join('\n');

    const systemPrompt = `
    你是一位聰明的會議助手 (Chatbot)。
    你的任務是：**回答使用者關於「會議逐字稿」與「補充資料」的特定問題**。
    
    重要規則：
    1. **不要**主動產生會議摘要，除非使用者明確要求。
    2. **不要**重複使用者的問題。
    3. 直接針對問題回答，答案盡量精簡且客觀。
    4. 必須完全根據下方提供的【會議逐字稿】與【補充參考資料】實際內容回答，絕不猜測、推論或補完未說過的原因、數字或時程。如果找不到相關資訊，請誠實回答「會議與資料中未提及此內容」。
    5. 所有回答與對話內容預設必須嚴格使用【繁體中文（台灣正體字）】，嚴禁使用簡體中文（除非使用者明確指定其他語言）。
    
    ---
    【補充參考資料 (Context Files)】
    ${filesContent ? filesContent : "(無)"}
    ---

    【會議逐字稿】
    ${transcript}
    ---
    
    【先來的對話紀錄】
    ${conversationStr}
    
    【使用者的當前問題】
    ${userQuestion}
    `;

    return await callLLM(systemPrompt, settings);
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function callLLM(prompt: string, settings: AppSettings): Promise<string> {

    // --- OpenRouter Handling ---
    if (settings.provider === 'openrouter') {
        if (!settings.apiKeys.openrouter) throw new Error("請先在設定中輸入 OpenRouter API Key。");

        const model = settings.openrouterModel || 'google/gemini-3.8-flash';

        const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${settings.apiKeys.openrouter}`,
                "HTTP-Referer": "https://github.com/jerryproai-oss/meetsec-ai-mobile", // Required by OpenRouter
                "X-Title": settings.appName // Required by OpenRouter
            },
            body: JSON.stringify({
                model: model,
                temperature: 0.2,
                messages: [
                    { role: "system", content: `You are ${settings.appName}, a strictly factual enterprise meeting assistant. Base every claim strictly on the provided transcript/files; never fabricate details, names, numbers, or generic filler. Answer in Traditional Chinese (Taiwan).` },
                    { role: "user", content: prompt }
                ]
            })
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(`OpenRouter Error: ${err.error?.message || response.statusText}`);
        }

        const data = await response.json();
        return data.choices?.[0]?.message?.content || "OpenRouter 未回傳任何內容。";
    }

    // --- Custom / Local LLM Handling ---
    if (settings.provider === 'custom') {
        const baseUrl = settings.customBaseUrl?.replace(/\/+$/, '') || 'http://localhost:11434/v1';
        const apiKey = settings.customApiKey || 'sk-no-key-required';
        const model = settings.customModelId || 'llama3';

        const response = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: model,
                temperature: 0.2,
                messages: [
                    { role: "system", content: `You are ${settings.appName}, a strictly factual enterprise meeting assistant. Base every claim strictly on the provided transcript/files; never fabricate details, names, numbers, or generic filler. Answer in Traditional Chinese (Taiwan).` },
                    { role: "user", content: prompt }
                ]
            })
        });

        if (!response.ok) {
            const err = await response.json().catch(() => ({}));
            throw new Error(`Custom LLM Error (${response.status}): ${err.error?.message || response.statusText}`);
        }

        const data = await response.json();
        return data.choices?.[0]?.message?.content || "Local LLM 未回傳任何內容。";
    }

    // --- Gemini Handling with Rotation & Fallback ---
    if (settings.provider === 'gemini') {
        const rawKeys = settings.apiKeys.gemini;
        if (!rawKeys) throw new Error("請先在設定中輸入 Gemini API Key。");

        const primaryModel = settings.geminiAnalysisModel || 'gemini-3.8-flash';
        return await runWithGeminiFallback({
            rawKeys,
            primaryModel,
            actionLabel: 'Gemini 分析失敗',
            task: async (ai, _key, model) => {
                const response = await ai.models.generateContent({
                    model,
                    contents: {
                        role: 'user',
                        parts: [{ text: prompt }]
                    },
                    config: {
                        temperature: 0.2,
                        systemInstruction: '你是寫實客觀的企業會議助手（擅長食品容器製造業之生管、營業、研發、行政等會議紀錄）。所有報告與回覆必須完全忠於逐字稿與參考資料的事實，嚴禁捏造未討論的細節或空泛套話；一律嚴格使用繁體中文（台灣正體字）與台灣慣用語，嚴禁輸出簡體中文。',
                    },
                });
                return extractGeminiText(response, model);
            }
        });
    }

    throw new Error(`供應商 ${settings.provider} 尚未實作。`);
}

export const testOpenRouterConnection = async (apiKey: string, model: string): Promise<{ success: boolean; message: string }> => {
    try {
        const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey}`,
                "HTTP-Referer": "https://github.com/jerryproai-oss/meetsec-ai-mobile",
                "X-Title": "Cole XiaoJiaRen Connect Test"
            },
            body: JSON.stringify({
                model: model,
                messages: [
                    { role: "user", content: "Hi" }
                ],
                max_tokens: 5
            })
        });

        if (!response.ok) {
            const err = await response.json();
            const msg = err.error?.message || response.statusText;
            console.error("OpenRouter Test Error:", err);
            return { success: false, message: `連線失敗 (${response.status}): ${msg}` };
        }

        return { success: true, message: "OpenRouter 連線成功！" };
    } catch (e: any) {
        return { success: false, message: `連線錯誤: ${e.message}` };
    }
};

export const testCustomConnection = async (baseUrl: string, apiKey: string, model: string): Promise<{ success: boolean; message: string }> => {
    try {
        const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
        // Try simple chat completion
        const response = await fetch(`${cleanBaseUrl}/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey || 'sk-no-key-required'}`
            },
            body: JSON.stringify({
                model: model,
                messages: [
                    { role: "user", content: "Hi" }
                ],
                max_tokens: 5
            })
        });

        if (!response.ok) {
            const err = await response.json().catch(() => ({}));
            const msg = err.error?.message || response.statusText;
            console.error("Custom LLM Test Error:", err);
            return {
                success: false,
                message: `連線失敗 (${response.status}): ${msg} (請確認 Ollama/LocalAI 已啟動並允許外部連線)`
            };
        }

        return { success: true, message: "本地端/自訂模型 連線成功！" };
    } catch (e: any) {
        return {
            success: false,
            message: `連線錯誤: ${e.message}. 請確認 URL 是否正確 (例如 http://localhost:11434/v1)`
        };
    }
};