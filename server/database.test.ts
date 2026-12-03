import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import test from "node:test";
import { GameDatabase } from "./database.js";
import type { Table } from "./types.js";

const pgConfig = {
  host: process.env.PGHOST,
  port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
};
const sslEnabled = process.env.PGSSLMODE === "require" ||
  process.env.PGSSLMODE === "verify-full";
const ssl = sslEnabled ? { rejectUnauthorized: false } : undefined;
const hasPgConfig = Boolean(
  pgConfig.host && pgConfig.database && pgConfig.user && pgConfig.password,
);

async function withDatabaseTest(
  table: Table,
  check: (database: GameDatabase) => Promise<void>,
): Promise<void> {
  const database = new GameDatabase({ ...pgConfig, ssl: Boolean(ssl) });
  const cleanupPool = new Pool({ ...pgConfig, ssl });
  let initialized = false;
  try {
    await database.initialize();
    initialized = true;
    await check(database);
  } finally {
    try {
      if (initialized) {
        await cleanupPool.query("DELETE FROM game_moves WHERE table_code = $1", [table.code]);
        await cleanupPool.query("DELETE FROM game_rounds WHERE table_code = $1", [table.code]);
        await cleanupPool.query("DELETE FROM game_players WHERE table_code = $1", [table.code]);
        await cleanupPool.query("DELETE FROM game_tables WHERE code = $1", [table.code]);
      }
    } finally {
      await database.close();
      await cleanupPool.end();
    }
  }
}

test("persists Teen Patti state and move history across database connections", {
  skip: !hasPgConfig && "Set PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
}, async () => {
  const table: Table = {
    code: randomUUID(),
    game: "teen-patti",
    maxPlayers: 3,
    status: "playing",
    players: [{
      id: randomUUID(),
      resumeTokenHash: "a".repeat(64),
      socketId: "socket-1",
      name: "Player One",
      joinedAt: "2026-11-27T12:00:00.000Z",
      connected: true,
      hand: [{ id: "clubs-2", suit: "clubs", rank: 2 }],
      chips: 990,
      seen: false,
      folded: false,
    }],
    currentTurnPlayerId: "player-1",
    teenPatti: { pot: 10 },
    winnerIds: [],
    lastAction: "Player One bet 10 blind.",
    roundNumber: 1,
  };

  await withDatabaseTest(table, async (database) => {
    await database.saveTable(table, {
      playerId: table.players[0]!.id,
      action: { type: "teen-bet", mode: "blind" },
      result: { ok: true },
    });

    const reopened = new GameDatabase({ ...pgConfig, ssl: Boolean(ssl) });
    try {
      await reopened.initialize();
      const [restored] = await reopened.loadActiveTables();
      const [move] = await reopened.getMoves(table.code);
      assert.ok(restored);
      assert.equal(restored.teenPatti?.pot, 10);
      assert.equal(restored.players[0]?.connected, false);
      assert.equal(restored.players[0]?.socketId, undefined);
      assert.equal(restored.players[0]?.hand[0]?.id, "clubs-2");
      assert.equal(move?.playerId, table.players[0]!.id);
      assert.equal(move?.action.type, "teen-bet");
      assert.equal(move?.result.ok, true);
    } finally {
      await reopened.close();
    }
  });
});

test("persists Rummy stock, discard, joker state, and draw history", {
  skip: !hasPgConfig && "Set PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
}, async () => {
  const table: Table = {
    code: randomUUID(),
    game: "rummy",
    maxPlayers: 3,
    rummyJokerMode: "closed",
    status: "playing",
    players: [{
      id: randomUUID(),
      resumeTokenHash: "b".repeat(64),
      name: "Rummy Player",
      joinedAt: "2026-11-27T12:00:00.000Z",
      connected: true,
      hand: [{ id: "hearts-2", suit: "hearts", rank: 2 }],
      chips: 1000,
      seen: false,
      folded: false,
    }],
    rummy: {
      stock: [{ id: "spades-3", suit: "spades", rank: 3 }],
      discard: [{ id: "clubs-4", suit: "clubs", rank: 4 }],
      phase: "draw",
      jokerCard: { id: "diamonds-5", suit: "diamonds", rank: 5 },
      jokerRank: 5,
    },
    winnerIds: [],
    lastAction: "Rummy round started.",
    roundNumber: 1,
  };

  await withDatabaseTest(table, async (database) => {
    await database.saveTable(table, {
      playerId: table.players[0]!.id,
      action: { type: "rummy-draw", source: "discard" },
      result: { ok: true },
    });

    const reopened = new GameDatabase({ ...pgConfig, ssl: Boolean(ssl) });
    try {
      await reopened.initialize();
      const [restored] = await reopened.loadActiveTables();
      const [move] = await reopened.getMoves(table.code);
      assert.ok(restored);
      assert.equal(restored.rummyJokerMode, "closed");
      assert.equal(restored.rummy?.jokerRank, 5);
      assert.equal(restored.rummy?.stock[0]?.id, "spades-3");
      assert.equal(restored.rummy?.discard[0]?.id, "clubs-4");
      assert.equal(move?.action.type, "rummy-draw");
      assert.equal(move?.result.ok, true);
    } finally {
      await reopened.close();
    }
  });
});

test("reopens inactive empty waiting tables", {
  skip: !hasPgConfig && "Set PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
}, async () => {
  const table: Table = {
    code: randomUUID(),
    game: "rummy",
    maxPlayers: 3,
    status: "waiting",
    players: [],
    winnerIds: [],
    roundNumber: 0,
  };

  await withDatabaseTest(table, async (database) => {
    await database.saveTable(table, undefined, false);

    const reopened = new GameDatabase({ ...pgConfig, ssl: Boolean(ssl) });
    try {
      await reopened.initialize();
      const restored = await reopened.loadActiveTables();
      assert.equal(restored.some(({ code }) => code === table.code), true);
    } finally {
      await reopened.close();
    }
  });
});
