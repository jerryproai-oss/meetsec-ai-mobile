<div align="center">

# MeetSec-AI Mobile — 智慧會議秘書與跨語即時翻譯工作站

[![Live Demo](https://img.shields.io/badge/線上體驗-Vercel-000000?style=for-the-badge&logo=vercel)](https://meetsec-ai-mobile.vercel.app/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Gemini API](https://img.shields.io/badge/Google-Gemini_Live_%26_Flash-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev/)

**專為台灣企業、跨部門會議與產線溝通打造的行動＋桌面三端自適應 AI 音訊工作站**  
整合 **即時會議轉錄與事實導向報告**、**純淨 M4A 獨立錄音**、**雙向雙視窗即時翻譯** 與 **具長期記憶的 AI 夥伴「小家人」**。

👉 **[立即開啟線上版](https://meetsec-ai-mobile.vercel.app/)** ｜ 📖 **[完整繁體中文操作說明書 (USER_MANUAL.md)](USER_MANUAL.md)**

</div>

---

## ✨ 四大核心工作模式

| 模式 | 核心能力 | 適用情境 |
| :--- | :--- | :--- |
| 🤖 **會議助手 AI** | 即時語音轉錄、文字／語音追問、100MB 音檔上傳轉錄、知識庫與文件分析（PDF / Word / Excel / TXT）、事實導向會議報告 | 部門週會、跨單位協調、客戶洽談、既有錄音整理 |
| 🎙️ **獨立錄音室** | 純淨無 AI 干擾錄音，預設 **M4A (AAC)**（相容性自動備援 MP3），亦支援 WAV / WebM；可暫停續錄、手機防熄屏 + OLED 省電暗屏、錄後一鍵 AI 摘要 | 現場訪談、個人備忘、長時間現場收音 |
| 🌐 **即時語音翻譯** | **雙向自動互譯** + **獨立雙視窗對話分流**、面對面 **180° 旋轉視窗**、三段字級切換與 AI 播報防回音抑制 | 台灣主管 ↔ 越南／日本／歐美外籍同仁與客戶面對面溝通 |
| 🏠 **小家人 AI** | **30 種 Gemini Studio 預建語音**與 5 種角色性格設定、**長期記憶庫**（JSON 匯出/入 + 掛載左側知識庫）、時區校驗定位 + Google 搜尋即時查資料 | 日常問候陪聊、查詢天氣／新聞／周邊地點、個人記憶秘書 |

---

## 🚀 重點特色與台灣實務優化

### 1. 繁體中文預設與「國台語混合」一鍵切換
- 所有對話回覆、轉錄內容與分析報告一律嚴格以 **繁體中文（台灣正體字）** 為預設輸出。
- 針對台灣職場常見的「台灣國語＋台語夾雜」口語對話，在 **會議助手（上傳音檔旁一鍵切換）、獨立錄音室、即時翻譯、小家人與系統設定** 皆提供 **「標準繁中 ／ 國台語混合」** 切換，不開啟時完全維持純國語最高精準度，開啟後則依實際語意轉寫並避免無意義諧音錯字。

### 2. 上傳音檔轉錄強化（最高 100MB & 免重傳重試）
- 支援 `.mp3` / `.m4a` / `.wav` / `.aac` / `.flac` / `.ogg` / `.webm`（≤ 15MB 快速內嵌、`15MB～100MB` 自動切換 Gemini File API）。
- **知識庫專有名詞熱詞注入**：轉錄時自動帶入啟用中的知識庫名稱、說明與參考文件重點，大幅減少料號、材質、機台與人名聽錯率；並採用 `temperature: 0.1` 全程逐段防漏字規範。
- **URI 快取與一鍵重新辨識**：發生 503／429 高峰擁塞自動輪替 Key 與降級備援模型；若失敗或切換 `國台語混合` 後，可直接點擊 **「🔄 重新辨識（免重傳）」** 重跑轉錄，無需重新挑選上傳。

### 3. 事實導向會議報告與食品容器製造業專屬範本
- 內建 **Zero-Hallucination（事實至上、嚴禁虛構）** 約束，未討論到的章節、負責人或期限會誠實標註「未明確指派／未定／未提及」，避免空泛套話。
- 內建多種行業報告範本與快速指令，涵蓋一般會議與 **食品容器製造業**：
  - `📝 標準會議記錄（事實導向）`、`📊 簡報摘要（事實重點）`、`🔬 製程異常／技術檢討報告`
  - `🏭 生產管理／產銷排程會議`、`💼 營業／業務訂單與客訴會議`
  - `🧪 研發／模具開發與食安法規會議`、`🏢 行政／採購／人資總務會議`、`🗓️ 跨部門週會（四部門彙整）`

### 4. 雙向即時翻譯＋面對面雙視窗體驗
- 支援 **中文（繁體）、國台語混合、English、日本語、한국어、Tiếng Việt、中文（簡體）** 自由配對。
- **雙視窗分流**：電腦／平板左右並排、手機上下分屏，各自累積「我方語言」與「對方語言」對話，支援 **180° 面對面翻轉**（手機放桌上即可面對面各看一邊），並於 AI 唸出譯音期間自動抑制麥克風避免開擴音迴圈。

### 5. 手機／平板／PC 自適應與行動省電設計
- **三端響應式介面**：支援手機動態視窗高度（`100dvh`）、iOS 瀏海安全邊距（Safe Area）與行動底部頁籤切換。
- **防熄屏與省電機制**：錄音與即時通話期間啟用 `Wake Lock` 與音訊中斷恢復；「獨立錄音室」支援手機／平板閒置自動切換為 **OLED 低耗電暗屏**（點擊即喚醒），同時維持持續收音。
- **8 套外觀主題**：經典暗色、曜石純黑、深海湛藍、霧白輕盈、極光幻彩、櫻花和風、琥珀暖光、暮光靛紫，亦可自由微調色票。

---

## 🖼️ 介面預覽

| AI 會議助手模式 | 即時語音翻譯模式 | 小家人 AI 夥伴 |
| :---: | :---: | :---: |
| ![AI 會議助手](docs/images/01_meeting_mode.png) | ![即時語音翻譯](docs/images/02_translator_mode.png) | ![小家人 AI](docs/images/03_chat_mode.png) |

---

## 🛠️ 本地開發與執行

### 環境需求
- **Node.js** 18+（建議 20 LTS 以上）
- 一組 **Google Gemini API Key**（可於 [Google AI Studio](https://aistudio.google.com/) 免費申請）

### 啟動步驟

```bash
# 1. 下載專案
git clone https://github.com/jerryproai-oss/meetsec-ai-mobile.git
cd meetsec-ai-mobile

# 2. 安裝相依套件
npm install

# 3. 啟動本地開發伺服器
npm run dev
```

啟動後開啟瀏覽器前往提示的本地網址（預設 `http://localhost:5173`），於左側 **「功能設定 → 系統設定」** 貼上您的 Gemini API Key（支援以逗號或換行填入多組 Key 自動輪替備援）即可開始使用。

### 生產環境建置

```bash
npm run build
npm run preview
```

---

## 🧩 技術棧

- **前端框架**：React 19 + TypeScript + Vite 6 + Tailwind CSS
- **AI 引擎**：`@google/genai`（Gemini Live API WebSocket 即時語音 + Gemini 4 / 3.8 / 3.5 Flash 多模態音檔與文件分析 + Google Search Grounding；另相容 OpenRouter / 本地 Ollama）
- **純前端音訊與文件處理**：`mp4-muxer`（AAC/M4A）、`webm-muxer`、`lamejs`（MP3）、`pdfjs-dist`（PDF 解析）、`mammoth` / `word-extractor`（Word）、`xlsx`（Excel）、`jspdf` + `marked`（報告匯出）

---

## 🔒 隱私與資料安全說明

- 本系統為純前端架構，您的 **API Key、知識庫文件、會議歷史與小家人長期記憶** 均僅儲存於您本人瀏覽器的 `localStorage` 中，不會經過任何第三方中繼伺服器。
- 小家人記憶庫支援隨時 **匯出 `.json` 備份** 與跨裝置匯入還原。

---

> 更多操作細節與 QA 排除，請參閱 **[USER_MANUAL.md（完整操作說明書）](USER_MANUAL.md)**，或至 [GitHub Issues](https://github.com/jerryproai-oss/meetsec-ai-mobile/issues) 回報建議。
