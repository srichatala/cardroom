import assert from "node:assert/strict";
import test from "node:test";
import { availableLobbyTables } from "./lobby.js";
import type { Table } from "./types.js";

function table(code: string, status: Table["status"], playerCount: number): Table {
  return {
    code,
    game: "rummy",
    maxPlayers: 3,
    rummyJokerMode: "closed",
    status,
    players: Array.from({ length: playerCount }, (_, index) => ({
      id: `${code}-${index}`,
      resumeTokenHash: "a".repeat(64),
      name: `Player ${index + 1}`,
      joinedAt: "2026-11-27T12:00:00.000Z",
      connected: true,
      hand: [],
      chips: 1000,
      seen: false,
      folded: false,
    })),
    winnerIds: [],
    roundNumber: status === "waiting" ? 0 : 1,
  };
}

test("lists only waiting tables with open seats", () => {
  const summaries = availableLobbyTables([
    table("Z9Y8X7", "waiting", 1),
    table("A1B2C3", "waiting", 3),
    table("D4E5F6", "playing", 1),
    table("G7H8J9", "waiting", 2),
  ]);

  assert.deepEqual(summaries, [
    {
      code: "G7H8J9",
      game: "rummy",
      maxPlayers: 3,
      playerCount: 2,
      rummyJokerMode: "closed",
    },
    {
      code: "Z9Y8X7",
      game: "rummy",
      maxPlayers: 3,
      playerCount: 1,
      rummyJokerMode: "closed",
    },
  ]);
});
