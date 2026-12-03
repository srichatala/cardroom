import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import test from "node:test";
import { GameDatabase } from "./database.js";
import type { Table } from "./types.js";

const connectionString = process.env.CARDROOM_DATABASE_URL;
const pgConfig = connectionString
  ? { connectionString }
  : {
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
  connectionString ||
  ("host" in pgConfig && pgConfig.host && pgConfig.database && pgConfig.user && pgConfig.password),
);

test("prefers CARDROOM_DATABASE_URL and falls back to PG environment variables", async () => {
  const keys = [
    "CARDROOM_DATABASE_URL",
    "PGHOST",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSWORD",
    "PGSSLMODE",
    "PGSSLROOTCERT",
  ] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const restoreEnvironment = () => {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  try {
    process.env.CARDROOM_DATABASE_URL = "postgresql://url-user:url-pass@url-host:5544/url-database";
    process.env.PGHOST = "pg-host";
    process.env.PGPORT = "5433";
    process.env.PGDATABASE = "pg-database";
    process.env.PGUSER = "pg-user";
    process.env.PGPASSWORD = "pg-pass";
    delete process.env.PGSSLMODE;
    delete process.env.PGSSLROOTCERT;

    const urlDatabase = new GameDatabase();
    try {
      assert.deepEqual(urlDatabase.getConnectionDiagnostics(), {
        host: "url-host",
        port: 5544,
        sslEnabled: false,
        caCertificateConfigured: false,
        source: "CARDROOM_DATABASE_URL",
      });
      assert.equal(urlDatabase.getEnvironmentDiagnostics().CARDROOM_DATABASE_URL, "[REDACTED; set]");
      assert.equal(urlDatabase.getEnvironmentDiagnostics().PGPASSWORD, "[REDACTED; set]");
    } finally {
      await urlDatabase.close();
    }

    delete process.env.CARDROOM_DATABASE_URL;
    const pgDatabase = new GameDatabase();
    try {
      assert.equal(pgDatabase.getConnectionDiagnostics().host, "pg-host");
      assert.equal(pgDatabase.getConnectionDiagnostics().port, 5433);
      assert.equal(pgDatabase.getConnectionDiagnostics().source, "PG*");
    } finally {
      await pgDatabase.close();
    }
  } finally {
    restoreEnvironment();
  }
});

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
        await cleanupPool.query("DELETE FROM game_chat_messages WHERE table_code = $1", [table.code]);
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
  skip: !hasPgConfig && "Set CARDROOM_DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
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
      const restored = (await reopened.loadActiveTables())
        .find(({ code }) => code === table.code);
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
  skip: !hasPgConfig && "Set CARDROOM_DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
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
      const restored = (await reopened.loadActiveTables())
        .find(({ code }) => code === table.code);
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

test("persists table chat history across database connections", {
  skip: !hasPgConfig && "Set CARDROOM_DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
}, async () => {
  const table: Table = {
    code: randomUUID(),
    game: "rummy",
    maxPlayers: 3,
    status: "playing",
    players: [{
      id: randomUUID(),
      resumeTokenHash: "c".repeat(64),
      name: "Chat Player",
      joinedAt: "2026-12-03T12:00:00.000Z",
      connected: true,
      hand: [],
      chips: 1000,
      seen: false,
      folded: false,
    }],
    rummy: {
      stock: [],
      discard: [],
      phase: "draw",
      jokerCard: { id: "hearts-2", suit: "hearts", rank: 2 },
      jokerRank: 2,
    },
    winnerIds: [],
    roundNumber: 1,
  };
  const message = {
    id: randomUUID(),
    playerId: table.players[0]!.id,
    playerName: table.players[0]!.name,
    text: "Big win!",
    sentAt: "2026-12-03T12:01:00.000Z",
    stickerId: "celebrate" as const,
  };

  await withDatabaseTest(table, async (database) => {
    await database.saveTable(table);
    await database.saveChatMessage(table.code, table.roundNumber, message);

    const reopened = new GameDatabase({ ...pgConfig, ssl: Boolean(ssl) });
    try {
      await reopened.initialize();
      assert.deepEqual(
        await reopened.loadChatMessages(table.code, table.roundNumber),
        [message],
      );
    } finally {
      await reopened.close();
    }
  });
});

test("reopens inactive empty waiting tables", {
  skip: !hasPgConfig && "Set CARDROOM_DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD to run PostgreSQL integration tests.",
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
