import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TABLE_CHAT_HISTORY,
  MAX_TABLE_CHAT_MESSAGE_LENGTH,
  type TableChatMessage,
} from "../shared/protocol.js";
import { appendChatMessage, normalizeChatContent, normalizeChatText } from "./chat.js";

function message(id: string): TableChatMessage {
  return {
    id,
    playerId: "player-1",
    playerName: "Player One",
    text: id,
    sentAt: "2026-12-03T12:00:00.000Z",
  };
}

test("chat text is trimmed and rejects blank, non-string, and oversized messages", () => {
  assert.equal(normalizeChatText("  hello  "), "hello");
  assert.equal(normalizeChatText(" \n "), undefined);
  assert.equal(normalizeChatText(null), undefined);
  assert.equal(normalizeChatText("x".repeat(MAX_TABLE_CHAT_MESSAGE_LENGTH + 1)), undefined);
  assert.equal(normalizeChatText("x".repeat(MAX_TABLE_CHAT_MESSAGE_LENGTH))?.length, MAX_TABLE_CHAT_MESSAGE_LENGTH);
});

test("chat accepts only built-in sticker IDs and resolves their display text", () => {
  assert.deepEqual(normalizeChatContent({ type: "sticker", stickerId: "celebrate" }), {
    text: "Big win!",
    stickerId: "celebrate",
  });
  assert.equal(normalizeChatContent({ type: "sticker", stickerId: "external-image" }), undefined);
  assert.deepEqual(normalizeChatContent({ type: "text", text: "  hello  " }), { text: "hello" });
});

test("chat history keeps only the most recent messages", () => {
  const history = Array.from({ length: MAX_TABLE_CHAT_HISTORY }, (_, index) => message(String(index)));
  const next = appendChatMessage(history, message("latest"));

  assert.equal(next.length, MAX_TABLE_CHAT_HISTORY);
  assert.equal(next[0]?.id, "1");
  assert.equal(next.at(-1)?.id, "latest");
});
