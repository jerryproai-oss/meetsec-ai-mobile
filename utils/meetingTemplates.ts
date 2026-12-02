import { PresetCommand, ReportTemplate } from '../types';

export const DEFAULT_PRESET_COMMANDS: PresetCommand[] = [
  {
    id: '1',
    name: '📝 標準會議記錄（事實整理）',
    prompt: '請僅依據會議逐字稿與補充資料的事實，整理標準會議記錄（摘要、討論議題、已確定決議與待辦事項），未提及的負責人或期限請標示「未明確指派／未定」，嚴禁推測補充。',
  },
  {
    id: '2',
    name: '✅ 僅提取待辦與追蹤',
    prompt: '請僅列出會議中明確提到的「待辦事項 (Action Items)」，並標註原話提及的負責人、部門與期限；若未提到請填「未明確指派」或「未定」，不要自行推派。',
  },
  {
    id: '3',
    name: '🇬🇧 翻譯成商務英文',
    prompt: '請將會議實際討論內容精準翻譯成專業商務英文 (English)，保留所有品名、規格、數據與決議原意，不可額外增刪事實。',
  },
  {
    id: '4',
    name: '📊 提取關鍵數據與日期',
    prompt: '請找出會議中明確說出的所有數字、良率、報價／金額、產能數量、日期與 KPI 指標，並附上該數據對應的原始語境說明，不可推估或換算未提及的數字。',
  },
  {
    id: '5',
    name: '🗣️ 發言者立場與差異比對',
    prompt: '請依據逐字稿客觀整理不同發言者對同一議題的主要觀點、保留意見或條件前提，忠實呈現討論差異而不做主觀評價。',
  },
  {
    id: 'mfg_specs',
    name: '📦 提取品項・材質與規格',
    prompt: '請整理本次會議所有實際提到的產品品名、料號、食品容器規格／尺寸／容量、材質（如 PP、PET、PS、PLA、紙漿、淋膜等）及數量，未提到的欄位直接寫「未提及」。',
  },
  {
    id: 'mfg_defects',
    name: '⚠️ 異常・客訴與不良原因清單',
    prompt: '請僅依據會議實際討論，條列所有提到的製程異常、機台／模具問題、品質不良狀況、客戶客訴內容以及會中決議的處置／改善對策。',
  },
  {
    id: 'mfg_delivery',
    name: '🚚 交期・急單與欠料追蹤',
    prompt: '請整理本次會議所有提到的客戶訂單、急單插單、交期調整、原物料／包材庫存短缺或供應商延遲事項，並標註討論後的對應處置方式。',
  },
  {
    id: 'mfg_dept',
    name: '🧭 彙整各部門分工清單',
    prompt: '請將本次會議提及的事項與後續工作依部門分組（如生產管理、營業／業務、研發／模具品保、行政／採購總務），僅列出會中實際提到的部門，未提及的部門不需硬寫。',
  },
];

export const DEFAULT_REPORT_TEMPLATES: ReportTemplate[] = [
  {
    id: 'rt1',
    name: '📝 標準會議記錄（事實導向）',
    isDefault: true,
    prompt: `請僅依據逐字稿與補充資料中的實際發言內容整理會議記錄，格式如下（未討論到的項目請寫「（本次會議未提及）」，嚴禁腦補）：
1. 會議核心摘要（純事實歸納本次討論背景與結論，不加空泛形容詞）
2. 重點討論事項（依實際議題分點，保留具體人名、品項、數據與各方說法）
3. 已確定決議事項（僅列明確達成共識或拍板者；若屬討論中尚未定案，請歸入待確認）
4. 待辦與追蹤事項表格（欄位：負責人｜部門｜事項｜期限；未提及請寫「未明確指派／未定」）
5. 未決／待下次確認議題`,
  },
  {
    id: 'rt_prod',
    name: '🏭 生產管理／產銷排程會議',
    isDefault: true,
    prompt: `本會議為【食品容器製造業—生產管理／產銷排程會議】，請嚴格依據逐字稿事實整理，勿自行推測數字或編造對策：
1. 本次產銷與排程概況（摘要實際討論的訂單排程、急單插單、產線/機台安排或交期異動）
2. 產線稼動、模具與設備狀況（實際提及的機台編號、換模/修模進度、停機原因與處理）
3. 原物料、半成品與包材庫存（缺料品項、原料材質如 PP/PET/紙捲/包材、採購預計到貨日或調撥處置）
4. 製程良率、品質異常與報廢狀況（會中提到的不良現象、原因研判與現場改善決議）
5. 產線待辦與交期追蹤表（負責人/單位｜品項/機台/單號｜待辦內容｜期限；未提及填「未明確指派／未定」）`,
  },
  {
    id: 'rt_sales',
    name: '💼 營業／業務訂單與客訴會議',
    isDefault: true,
    prompt: `本會議為【食品容器製造業—營業／業務訂單與客訴會議】，請嚴格依據會中實際提到的客戶、品項、價格與承諾整理，嚴禁虛構數據：
1. 客戶訂單、需求預測（Forecast）與急單異動（列出實際提及的客戶名稱、容器品項/規格、數量與期望交期）
2. 報價、成本反映與商務條件討論（會中談到的價格調整、模具費分攤、最低訂購量 MOQ 或付款條件）
3. 出貨協調與物流配送狀況（延遲原因、分批出貨共識或需生管配合事項）
4. 客訴、退換貨與客戶品質回饋（實際客訴內容、涉及批次/問題點及決議的賠償或補救方式）
5. 業務跟進待辦清單（負責人｜客戶/案件｜具體行動｜期限；未提及填「未明確指派／未定」）`,
  },
  {
    id: 'rt_rnd',
    name: '🧪 研發／模具開發與食安法規會議',
    isDefault: true,
    prompt: `本會議為【食品容器製造業—研發、模具開發與品保法規會議】，請精準保留專有名詞、材質、尺寸公差與測試結果，絕不擅自補完未討論數據：
1. 開發專案與新產品規格討論（實際提及的品項、用途、材質選用如 PP/PET/PLA/耐溫/阻隔性與結構設計變更）
2. 開模、改模與試模／打樣進度（模具廠配合、T0/T1/試產狀況、尺寸公差、密封性或堆疊問題）
3. 材質測試、食安檢驗與法規合規（實際討論的 SGS 溶出試驗、FDA/TFDA 食品接觸容器規範、耐高低溫或標示要求）
4. 異常檢討與待驗證項目（尚未確認的技術瓶頸與測試方向）
5. 研發／品保追蹤待辦（負責人｜專案/模號｜驗證或修改任務｜期限；未提及填「未明確指派／未定」）`,
  },
  {
    id: 'rt_admin',
    name: '🏢 行政／採購／人資總務會議',
    isDefault: true,
    prompt: `本會議為【食品容器製造業—行政、採購與人資總務會議】，請只整理會中實際討論的人事、採購、廠務與制度事項：
1. 會議重點摘要
2. 人力配置、出勤排班與訓練需求（實際討論的產線/行政人力、加班、招募進度或教育訓練）
3. 採購、供應商與廠務維護（非生產料件/包材採購、設備維修保養、環保/廢棄物處理或廠區修繕）
4. 職安衛生（EHS）、消防與食安衛生管理／稽核準備（如穿戴規範、蟲害防治、HACCP/ISO 相關行政配合，僅寫有討論者）
5. 行政規章、預算費用與執行待辦表（負責人｜項目｜執行內容｜期限；未提及填「未明確指派／未定」）`,
  },
  {
    id: 'rt_weekly',
    name: '🗓️ 跨部門週會／月會（生管・營業・研發・行政）',
    isDefault: true,
    prompt: `本會議為【食品容器製造業—跨部門協調週會／月會】，請嚴格依照會中實際發言，依以下區塊分類彙整（某部門若本次未發言或未提及，請直接寫「（本次未提及）」，勿臆測）：
1. 會議整體結論與重要宣達
2. 營業／業務部回報與需求（訂單、交期壓力、客訴與急單）
3. 生產管理／製造部回報（產能排程、缺料、設備/模具與良率）
4. 研發／品保部回報（打樣試模、規格變更、品質檢驗與食安議題）
5. 行政／採購／總務回報（採購到貨、人力支援與廠務）
6. 跨部門協調決議與待辦追蹤表（負責單位/人員｜配合單位｜具體協調事項｜期限）`,
  },
  {
    id: 'rt2',
    name: '📊 簡報摘要（事實重點）',
    isDefault: true,
    prompt: `請將會議中實際討論的內容整理成簡潔的條列摘要格式（嚴禁加入逐字稿與補充資料以外的推測）：
- 依實際討論主題分點列出核心結論
- 僅引用會中說出的具體數據、品項與日期（未提及數字則不硬寫）
- 最後條列已明確指派的後續行動與待確認問題`,
  },
  {
    id: 'rt3',
    name: '🔬 製程異常／技術檢討報告',
    isDefault: true,
    prompt: `請嚴格依據討論事實，以技術與異常檢討結構整理報告（未討論到的項目註明「未提及」）：
1. 異常／技術問題概述（發生品項、機台/批次或方案範圍）
2. 會中提出的可能原因分析（忠實呈現各人研判，不自行腦補原因）
3. 已驗證數據或測試條件
4. 討論的暫行處置與長期改善方案
5. 結論、決定採用方案與後續驗證負責人`,
  },
];

const PRESET_MIGRATION_KEY = 'meetsec_industry_presets_v1';

/**
 * Keeps built-in templates up-to-date with the latest fact-grounded & industry templates
 * while preserving all custom templates added by the user.
 */
export function mergeDefaultReportTemplates(savedTemplates?: ReportTemplate[]): ReportTemplate[] {
  const customTemplates = Array.isArray(savedTemplates)
    ? savedTemplates.filter((t) => t && !t.isDefault)
    : [];
  return [...DEFAULT_REPORT_TEMPLATES, ...customTemplates];
}

/**
 * Adds new industry preset commands once for existing users without restoring presets
 * they explicitly delete afterwards.
 */
export function mergeDefaultPresetCommands(savedPresets?: PresetCommand[]): PresetCommand[] {
  if (!Array.isArray(savedPresets) || savedPresets.length === 0) {
    return DEFAULT_PRESET_COMMANDS;
  }

  try {
    if (localStorage.getItem(PRESET_MIGRATION_KEY) === '1') {
      return savedPresets;
    }
    localStorage.setItem(PRESET_MIGRATION_KEY, '1');
  } catch {
    // Ignore storage access issues
  }

  // Upgrade older untouched default presets (ids 1..5) and append new manufacturing presets
  const defaultById = new Map(DEFAULT_PRESET_COMMANDS.map((p) => [p.id, p]));
  const legacyDefaultNames = new Set([
    '📝 標準會議記錄',
    '✅ 僅提取待辦',
    '🇬🇧 翻譯成英文',
    '📊 提取關鍵數據',
    '🗣️ 發言者觀點分析',
  ]);

  const merged: PresetCommand[] = [];
  const seenIds = new Set<string>();

  for (const existing of savedPresets) {
    if (!existing || !existing.id) continue;
    seenIds.add(existing.id);
    if (legacyDefaultNames.has(existing.name) && defaultById.has(existing.id)) {
      merged.push(defaultById.get(existing.id)!);
    } else {
      merged.push(existing);
    }
  }

  for (const def of DEFAULT_PRESET_COMMANDS) {
    if (!seenIds.has(def.id) && !merged.some((m) => m.name === def.name)) {
      merged.push(def);
    }
  }

  return merged;
}
