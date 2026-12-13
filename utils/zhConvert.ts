import { Converter } from 'opencc-js/cn2t';

const cnToTwp = Converter({ from: 'cn', to: 'twp' });

/**
 * Converts Simplified Chinese characters and Mainland idioms to
 * Traditional Chinese (Taiwan standard and Taiwanese terminology).
 */
export function toTaiwanTraditional(text: string): string {
  if (!text) return text;
  if (!/[\u4e00-\u9fff]/.test(text)) return text;
  return cnToTwp(text);
}

/**
 * Normalizes text to Traditional Chinese (Taiwan) when the target/pane language
 * is zh-TW or zh-TW-nan, while leaving explicit zh-CN or other languages intact.
 */
export function formatTextForLanguage(text: string, langCode?: string): string {
  if (!text) return text;
  if (langCode === 'zh-TW' || langCode === 'zh-TW-nan') {
    return toTaiwanTraditional(text);
  }
  return text;
}
