import {
  MAX_TABLE_CHAT_HISTORY,
  MAX_TABLE_CHAT_MESSAGE_LENGTH,
  TABLE_CHAT_STICKERS,
  type TableChatMessage,
  type TableChatStickerId,
} from "../shared/protocol.js";

export interface NormalizedChatContent {
  text: string;
  stickerId?: TableChatStickerId;
}

export function normalizeChatText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > MAX_TABLE_CHAT_MESSAGE_LENGTH) return undefined;
  return text;
}

export function normalizeChatContent(value: unknown): NormalizedChatContent | undefined {
  if (typeof value !== "object" || value === null || !("type" in value)) return undefined;
  if (value.type === "text") {
    const text = normalizeChatText("text" in value ? value.text : undefined);
    return text ? { text } : undefined;
  }
  if (value.type === "sticker") {
    const stickerId = "stickerId" in value ? value.stickerId : undefined;
    const sticker = TABLE_CHAT_STICKERS.find(({ id }) => id === stickerId);
    return sticker ? { text: sticker.label, stickerId: sticker.id } : undefined;
  }
  return undefined;
}

export function appendChatMessage(
  history: TableChatMessage[],
  message: TableChatMessage,
): TableChatMessage[] {
  return [...history, message].slice(-MAX_TABLE_CHAT_HISTORY);
}
