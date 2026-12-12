// Типы браузерного бандла mammoth (модуль без d.ts в пакете; used by
// src/docs/editor.ts — convertToHtml в WebView/браузерных тестах).
declare module "mammoth/mammoth.browser.js" {
  export interface MammothMessage {
    type: string;
    message: string;
  }
  export function convertToHtml(
    input: { arrayBuffer: ArrayBuffer },
    options?: Record<string, unknown>,
  ): Promise<{ value: string; messages: MammothMessage[] }>;
  export function extractRawText(
    input: { arrayBuffer: ArrayBuffer },
  ): Promise<{ value: string; messages: MammothMessage[] }>;
}
