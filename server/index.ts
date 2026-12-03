import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createServer } from "node:http";
import { Server, type Socket } from "socket.io";
import type {
  ActionResult,
  ClientToServerEvents,
  GameAction,
  GameType,
  ServerToClientEvents,
  TableChatMessage,
  TableSnapshot,
} from "../shared/protocol.js";
import { appendChatMessage, normalizeChatContent } from "./chat.js";
import { canPlaceBlindBet, compareTeenPattiHands, createDeck, isValidRummyHand, shuffle } from "./game.js";
import { GameDatabase } from "./database.js";
import { availableLobbyTables } from "./lobby.js";
import type { GameMove, Player, Table } from "./types.js";

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 6;
const tables = new Map<string, Table>();
const tableForSocket = new Map<string, string>();
const tableLocks = new Map<string, Promise<void>>();
const tableChatHistory = new Map<string, TableChatMessage[]>();
const serverDirectory = dirname(fileURLToPath(import.meta.url));
const database = new GameDatabase();

function hashResumeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, 18);
}

function isGameAction(value: unknown): value is GameAction {
  if (typeof value !== "object" || value === null || !("type" in value)) return false;
  switch (value.type) {
    case "rummy-draw":
      return "source" in value && (value.source === "stock" || value.source === "discard");
    case "rummy-discard":
      return "cardId" in value && typeof value.cardId === "string";
    case "rummy-declare":
      return "discardCardId" in value && typeof value.discardCardId === "string";
    case "teen-bet":
      return "mode" in value && (value.mode === "blind" || value.mode === "seen");
    case "teen-pack":
    case "teen-show":
    case "new-round":
      return true;
    default:
      return false;
  }
}

function createCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
  } while (tables.has(code));
  return code;
}

async function withTableLock<T>(code: string, operation: () => Promise<T>): Promise<T> {
  const previous = tableLocks.get(code) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  tableLocks.set(code, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (tableLocks.get(code) === current) tableLocks.delete(code);
  }
}

function beginRound(table: Table): void {
  table.roundNumber += 1;
  table.status = "playing";
  table.winnerIds = [];
  table.lastAction = `${table.game === "rummy" ? "Rummy" : "Teen Patti"} round started.`;
  table.players.forEach((player) => {
    player.hand = [];
    player.seen = false;
    player.folded = false;
  });

  const deckCount = table.game === "rummy" && table.players.length > 3 ? 2 : 1;
  const deck = shuffle(createDeck(deckCount));
  if (table.game === "rummy") {
    const jokerCard = deck.pop()!;
    for (let card = 0; card < 13; card++) {
      for (const player of table.players) player.hand.push(deck.pop()!);
    }
    table.rummy = {
      stock: deck,
      discard: [deck.pop()!],
      phase: "draw",
      jokerCard,
      jokerRank: jokerCard.rank,
    };
    table.teenPatti = undefined;
  } else {
    for (let card = 0; card < 3; card++) {
      for (const player of table.players) player.hand.push(deck.pop()!);
    }
    table.teenPatti = { pot: 0 };
    table.rummy = undefined;
  }
  table.currentTurnPlayerId = table.players[0]!.id;
}

function snapshotFor(table: Table, player: Player): TableSnapshot {
  return {
    code: table.code,
    game: table.game,
    status: table.status,
    maxPlayers: table.maxPlayers,
    players: table.players.map((seat) => ({
      id: seat.id,
      name: seat.name,
      connected: seat.connected,
      cardCount: seat.hand.length,
      chips: seat.chips,
      seen: seat.seen,
      folded: seat.folded,
      revealedHand: table.status === "finished" && (
        table.game === "teen-patti"
          ? !seat.folded
          : table.winnerIds.includes(seat.id)
      )
        ? seat.hand
        : undefined,
    })),
    myPlayerId: player.id,
    myHand: player.hand,
    rummyJokerMode: table.rummyJokerMode,
    rummyJokerCard: table.rummy &&
      (table.rummyJokerMode === "open" || table.status === "finished")
      ? table.rummy.jokerCard
      : undefined,
    currentTurnPlayerId: table.currentTurnPlayerId,
    rummyPhase: table.rummy?.phase,
    stockCount: table.rummy?.stock.length,
    discardTop: table.rummy?.discard.at(-1),
    pot: table.teenPatti?.pot,
    winnerIds: table.winnerIds,
    lastAction: table.lastAction,
  };
}

function publish(io: Server<ClientToServerEvents, ServerToClientEvents>, table: Table): void {
  for (const player of table.players) {
    if (player.socketId) io.to(player.socketId).emit("table:update", snapshotFor(table, player));
  }
}

function publishChatHistory(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  table: Table,
): void {
  const history = tableChatHistory.get(table.code) ?? [];
  for (const player of table.players) {
    if (player.socketId) io.to(player.socketId).emit("table:chat:history", history);
  }
}

function publishLobby(io: Server<ClientToServerEvents, ServerToClientEvents>): void {
  io.emit("lobby:update", availableLobbyTables(tables.values()));
}

function reject(error: string): ActionResult {
  return { ok: false, error };
}

function nextPlayer(table: Table, fromId: string): Player | undefined {
  const index = table.players.findIndex((player) => player.id === fromId);
  for (let step = 1; step <= table.players.length; step++) {
    const player = table.players[(index + step) % table.players.length];
    if (player && !player.folded) return player;
  }
  return undefined;
}

function finishTeenPatti(table: Table, winnerIds: string[]): void {
  table.status = "finished";
  table.winnerIds = winnerIds;
  const pot = table.teenPatti?.pot ?? 0;
  const share = Math.floor(pot / winnerIds.length);
  let remainder = pot % winnerIds.length;
  for (const player of table.players) {
    if (winnerIds.includes(player.id)) player.chips += share + (remainder-- > 0 ? 1 : 0);
  }
  const winner = table.players.find((player) => player.id === winnerIds[0]);
  table.lastAction = winnerIds.length === 1
    ? `${winner?.name ?? "A player"} wins the ${pot}-chip pot.`
    : "The hand is a tie.";
}

function applyAction(table: Table, player: Player, action: GameAction): ActionResult {
  if (action.type === "new-round") {
    if (table.status !== "finished") return reject("The current round is not finished.");
    beginRound(table);
    return { ok: true };
  }
  if (table.status !== "playing") return reject("This table is not in an active round.");
  if (table.currentTurnPlayerId !== player.id) return reject("It is not your turn.");

  if (table.game === "rummy") {
    const round = table.rummy!;
    if (action.type === "rummy-draw") {
      if (round.phase !== "draw") return reject("Discard a card before drawing again.");
      if (action.source === "discard") {
        const card = round.discard.pop();
        if (!card) return reject("The discard pile is empty.");
        player.hand.push(card);
      } else {
        if (round.stock.length === 0 && round.discard.length > 1) {
          const top = round.discard.pop()!;
          round.stock = shuffle(round.discard);
          round.discard = [top];
        }
        const card = round.stock.pop();
        if (!card) return reject("The stock is empty. Draw from the discard pile.");
        player.hand.push(card);
      }
      round.phase = "discard";
      table.lastAction = `${player.name} drew a card.`;
      return { ok: true };
    }

    if (action.type === "rummy-discard") {
      if (round.phase !== "discard" || player.hand.length !== 14) {
        return reject("Draw a card before discarding.");
      }
      const cardIndex = player.hand.findIndex((card) => card.id === action.cardId);
      if (cardIndex < 0) return reject("Choose a card in your hand.");
      const [card] = player.hand.splice(cardIndex, 1);
      round.discard.push(card!);
      round.phase = "draw";
      table.currentTurnPlayerId = nextPlayer(table, player.id)?.id;
      table.lastAction = `${player.name} discarded a card.`;
      return { ok: true };
    }

    if (action.type === "rummy-declare") {
      if (round.phase !== "discard" || player.hand.length !== 14) {
        return reject("Draw a card before declaring.");
      }
      const cardIndex = player.hand.findIndex((card) => card.id === action.discardCardId);
      if (cardIndex < 0) return reject("Choose a card in your hand to discard.");
      const declaredHand = player.hand.filter((_, index) => index !== cardIndex);
      if (isValidRummyHand(declaredHand, round.jokerRank)) {
        player.hand = declaredHand;
        table.status = "finished";
        table.winnerIds = [player.id];
        table.lastAction = `${player.name} declared a valid hand and wins!`;
        return { ok: true };
      }
      const [card] = player.hand.splice(cardIndex, 1);
      round.discard.push(card!);
      round.phase = "draw";
      table.currentTurnPlayerId = nextPlayer(table, player.id)?.id;
      table.lastAction = `${player.name} made an invalid declaration. The turn passes.`;
      return { ok: true };
    }
    return reject("That action is not available in Rummy.");
  }

  const round = table.teenPatti!;
  if (action.type === "teen-pack") {
    player.folded = true;
    const remaining = table.players.filter((seat) => !seat.folded);
    if (remaining.length === 1) {
      finishTeenPatti(table, [remaining[0]!.id]);
    } else {
      table.currentTurnPlayerId = nextPlayer(table, player.id)?.id;
      table.lastAction = `${player.name} packed.`;
    }
    return { ok: true };
  }
  if (action.type === "teen-bet") {
    if (action.mode === "blind" && !canPlaceBlindBet(player.seen)) {
      return reject("You have seen your cards and can no longer bet blind.");
    }
    const amount = action.mode === "blind" ? 10 : 20;
    if (player.chips < amount) return reject("Not enough virtual chips to make that bet.");
    if (action.mode === "seen") player.seen = true;
    player.chips -= amount;
    round.pot += amount;
    table.currentTurnPlayerId = nextPlayer(table, player.id)?.id;
    table.lastAction = `${player.name} bet ${amount} ${action.mode === "blind" ? "blind" : "seen"}.`;
    return { ok: true };
  }
  if (action.type === "teen-show") {
    const contenders = table.players.filter((seat) => !seat.folded);
    if (contenders.length !== 2) return reject("Show is available when two players remain.");
    const comparison = compareTeenPattiHands(contenders[0]!.hand, contenders[1]!.hand);
    const winners = comparison === 0
      ? contenders.map((seat) => seat.id)
      : [comparison > 0 ? contenders[0]!.id : contenders[1]!.id];
    finishTeenPatti(table, winners);
    return { ok: true };
  }
  return reject("That action is not available in Teen Patti.");
}

async function removePlayer(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  socketId: string,
): Promise<ActionResult> {
  const code = tableForSocket.get(socketId);
  if (!code) return { ok: true };
  return withTableLock(code, async () => {
    const table = tables.get(code);
    if (!table) {
      tableForSocket.delete(socketId);
      return { ok: true };
    }
    const leaving = table.players.find((player) => player.socketId === socketId);
    if (!leaving) {
      tableForSocket.delete(socketId);
      return { ok: true };
    }
    const previous = structuredClone(table);
    tableForSocket.delete(socketId);
    table.players = table.players.filter((player) => player.id !== leaving.id);
    if (table.status !== "waiting") {
      table.status = "waiting";
      table.currentTurnPlayerId = undefined;
      table.rummy = undefined;
      table.teenPatti = undefined;
      table.winnerIds = [];
      table.players.forEach((player) => {
        player.hand = [];
        player.folded = false;
        player.seen = false;
      });
      table.lastAction = `${leaving.name} left. The round was reset; waiting for a replacement seat.`;
    } else {
      table.lastAction = `${leaving.name} left the table.`;
    }
    if (table.players.length === 0) {
      table.status = "finished";
      table.lastAction = "Table closed because everyone left.";
    }
    try {
      await database.saveTable(table, undefined, table.players.length > 0);
    } catch (error) {
      Object.assign(table, previous);
      tableForSocket.set(socketId, code);
      console.error(`Could not persist player leaving table ${code}.`, error);
      return reject("Could not save your request to leave the table.");
    }
    if (table.players.length === 0) {
      tables.delete(code);
      tableChatHistory.delete(code);
      publishLobby(io);
      return { ok: true };
    }
    if (previous.status === "playing") {
      tableChatHistory.delete(code);
      publishChatHistory(io, table);
    }
    publish(io, table);
    publishLobby(io);
    return { ok: true };
  });
}

async function disconnectPlayer(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  socketId: string,
): Promise<void> {
  const code = tableForSocket.get(socketId);
  if (!code) return;
  await withTableLock(code, async () => {
    tableForSocket.delete(socketId);
    const table = tables.get(code);
    const player = table?.players.find((seat) => seat.socketId === socketId);
    if (!table || !player) return;
    player.socketId = undefined;
    player.connected = false;
    table.lastAction = `${player.name} disconnected. Their seat is saved for reconnection.`;
    try {
      await database.saveTable(table);
    } catch (error) {
      console.error(`Could not persist disconnect from table ${code}.`, error);
    }
    publish(io, table);
  });
}

const app = express();
const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: { origin: true },
});
const clientBuild = resolve(serverDirectory, "../dist");

app.use(express.static(clientBuild));
app.get("*", (_request, response) => {
  response.sendFile(resolve(clientBuild, "index.html"));
});

io.on("connection", (socket: GameSocket) => {
  socket.on("lobby:list", () => {
    socket.emit("lobby:update", availableLobbyTables(tables.values()));
  });

  socket.on("table:create", async (request, callback) => {
    if (!request || typeof request !== "object") {
      return callback?.(reject("Choose a name and a game."));
    }
    const name = cleanName(request.name);
    if (!name) return callback?.(reject("Enter a player name."));
    if (request.game !== "rummy" && request.game !== "teen-patti") {
      return callback?.(reject("Choose a valid game."));
    }
    if (request.game === "rummy" && request.rummyJokerMode !== "open" && request.rummyJokerMode !== "closed") {
      return callback?.(reject("Choose an open or closed joker."));
    }
    const maxPlayers = request.maxPlayers ?? MIN_PLAYERS;
    if (!Number.isInteger(maxPlayers) || maxPlayers < MIN_PLAYERS || maxPlayers > MAX_PLAYERS) {
      return callback?.(reject(`Choose between ${MIN_PLAYERS} and ${MAX_PLAYERS} players.`));
    }
    if (tableForSocket.has(socket.id)) return callback?.(reject("Leave your current table first."));

    const resumeToken = randomBytes(32).toString("hex");
    const player: Player = {
      id: randomUUID(),
      resumeTokenHash: hashResumeToken(resumeToken),
      socketId: socket.id,
      name,
      joinedAt: new Date().toISOString(),
      connected: true,
      hand: [],
      chips: 1000,
      seen: false,
      folded: false,
    };
    const table: Table = {
      code: createCode(),
      game: request.game,
      maxPlayers,
      rummyJokerMode: request.game === "rummy" ? request.rummyJokerMode : undefined,
      status: "waiting",
      players: [player],
      winnerIds: [],
      lastAction: `Waiting for ${maxPlayers - 1} more players to join.`,
      roundNumber: 0,
    };
    await withTableLock(table.code, async () => {
      if (tableForSocket.has(socket.id)) return callback?.(reject("Leave your current table first."));
      tables.set(table.code, table);
      tableForSocket.set(socket.id, table.code);
      socket.join(table.code);
      try {
        await database.saveTable(table);
      } catch (error) {
        tables.delete(table.code);
        tableForSocket.delete(socket.id);
        socket.leave(table.code);
        console.error(`Could not persist new table ${table.code}.`, error);
        return callback?.(reject("Could not save the new table. Please try again."));
      }
      callback?.({ ok: true, code: table.code, resumeToken });
      publish(io, table);
      publishLobby(io);
    });
  });

  socket.on("table:join", async (request, callback) => {
    if (!request || typeof request !== "object") {
      return callback?.(reject("Enter a name and table code."));
    }
    const name = cleanName(request.name);
    const code = typeof request.code === "string" ? request.code.trim().toUpperCase() : "";
    if (!name) return callback?.(reject("Enter a player name."));
    if (!code) return callback?.(reject("Enter a table code."));
    if (tableForSocket.has(socket.id)) return callback?.(reject("Leave your current table first."));
    await withTableLock(code, async () => {
      if (tableForSocket.has(socket.id)) return callback?.(reject("Leave your current table first."));
      const table = tables.get(code);
      if (!table) return callback?.(reject("Table not found. Check the code and try again."));
      if (table.status !== "waiting") return callback?.(reject("This table has already started."));
      if (table.players.length >= table.maxPlayers) return callback?.(reject("This table is full."));

      const previous = structuredClone(table);
      const resumeToken = randomBytes(32).toString("hex");
      const player: Player = {
        id: randomUUID(),
        resumeTokenHash: hashResumeToken(resumeToken),
        socketId: socket.id,
        name,
        joinedAt: new Date().toISOString(),
        connected: true,
        hand: [],
        chips: 1000,
        seen: false,
        folded: false,
      };
      table.players.push(player);
      tableForSocket.set(socket.id, code);
      socket.join(code);
      const startsRound = table.players.length === table.maxPlayers;
      if (startsRound) beginRound(table);
      try {
        await database.saveTable(table);
      } catch (error) {
        Object.assign(table, previous);
        tableForSocket.delete(socket.id);
        socket.leave(code);
        console.error(`Could not persist player joining table ${code}.`, error);
        return callback?.(reject("Could not save your seat. Please try again."));
      }
      callback?.({ ok: true, code, resumeToken });
      if (startsRound) {
        tableChatHistory.set(code, []);
        publishChatHistory(io, table);
      }
      publish(io, table);
      publishLobby(io);
    });
  });

  socket.on("table:resume", async (request, callback) => {
    const resumeToken = request && typeof request.resumeToken === "string"
      ? request.resumeToken
      : "";
    if (!resumeToken) return callback?.(reject("No saved table session was found."));
    if (tableForSocket.has(socket.id)) return callback?.(reject("Leave your current table first."));

    const tokenHash = hashResumeToken(resumeToken);
    for (const table of tables.values()) {
      if (!table.players.some((seat) => seat.resumeTokenHash === tokenHash)) continue;
      return withTableLock(table.code, async () => {
        if (tableForSocket.has(socket.id)) {
          return callback?.(reject("Leave your current table first."));
        }
        const player = table.players.find((seat) => seat.resumeTokenHash === tokenHash);
        if (!player) return callback?.(reject("The saved table is no longer available."));

        const previousSocketId = player.socketId;
        const wasConnected = player.connected;
        if (previousSocketId) tableForSocket.delete(previousSocketId);
        player.socketId = socket.id;
        player.connected = true;
        tableForSocket.set(socket.id, table.code);
        socket.join(table.code);
        try {
          await database.saveTable(table);
        } catch (error) {
          tableForSocket.delete(socket.id);
          socket.leave(table.code);
          player.socketId = previousSocketId;
          player.connected = wasConnected;
          if (previousSocketId) tableForSocket.set(previousSocketId, table.code);
          console.error(`Could not persist player reconnecting to table ${table.code}.`, error);
          return callback?.(reject("Could not restore your saved table. Please try again."));
        }
        callback?.({ ok: true, code: table.code });
        socket.emit("table:chat:history", tableChatHistory.get(table.code) ?? []);
        publish(io, table);
      });
    }

    callback?.(reject("The saved table is no longer available."));
  });

  socket.on("table:action", async (action, callback) => {
    if (!isGameAction(action)) return callback?.(reject("Invalid game action."));
    const code = tableForSocket.get(socket.id);
    if (!code) return callback?.(reject("Join a table before playing."));
    await withTableLock(code, async () => {
      const table = tables.get(code);
      const player = table?.players.find((seat) => seat.socketId === socket.id);
      if (!table || !player) return callback?.(reject("Join a table before playing."));
      const previous = structuredClone(table);
      const result = applyAction(table, player, action);
      const move: GameMove = { playerId: player.id, action, result };
      try {
        await database.saveTable(table, move);
      } catch (error) {
        Object.assign(table, previous);
        console.error(`Could not persist move for table ${table.code}.`, error);
        return callback?.(reject("Could not save that move. It was not applied; please retry."));
      }
      if (result.ok) {
        if (action.type === "new-round") {
          tableChatHistory.set(table.code, []);
          publishChatHistory(io, table);
        }
        publish(io, table);
      }
      callback?.(result);
    });
  });

  socket.on("table:chat:send", async (request, callback) => {
    const code = tableForSocket.get(socket.id);
    if (!code) return callback?.(reject("Join a table before chatting."));
    await withTableLock(code, async () => {
      const table = tables.get(code);
      const player = table?.players.find((seat) => seat.socketId === socket.id);
      if (!table || !player) return callback?.(reject("Join a table before chatting."));
      if (table.status !== "playing") {
        return callback?.(reject("Table chat is available while a game is in progress."));
      }
      const content = normalizeChatContent(request);
      if (!content) {
        return callback?.(reject("Enter a message of 1–300 characters."));
      }

      const message: TableChatMessage = {
        id: randomUUID(),
        playerId: player.id,
        playerName: player.name,
        sentAt: new Date().toISOString(),
        ...content,
      };
      try {
        await database.saveChatMessage(code, table.roundNumber, message);
      } catch (error) {
        console.error(`Could not persist chat message for table ${code}.`, error);
        return callback?.(reject("Could not save your message. Please try again."));
      }
      const history = appendChatMessage(tableChatHistory.get(code) ?? [], message);
      tableChatHistory.set(code, history);
      for (const recipient of table.players) {
        if (recipient.socketId) io.to(recipient.socketId).emit("table:chat:message", message);
      }
      callback?.({ ok: true });
    });
  });

  socket.on("table:leave", async (callback) => {
    const code = tableForSocket.get(socket.id);
    const result = await removePlayer(io, socket.id);
    if (result.ok && code) socket.leave(code);
    callback?.(result);
  });

  socket.on("disconnect", async () => disconnectPlayer(io, socket.id));
});

const port = Number(process.env.PORT ?? 3001);

function logErrorDetails(label: string, error: unknown): void {
  console.error(label);

  const loggedErrors = new Set<object>();
  const logNestedError = (value: unknown, context: string): void => {
    if (!(value instanceof Error)) {
      console.error(`${context}:`, value);
      return;
    }
    if (loggedErrors.has(value)) {
      console.error(`${context}: already logged`);
      return;
    }
    loggedErrors.add(value);

    console.error(`${context}: ${value.stack ?? `${value.name}: ${value.message}`}`);
    for (const field of [
      "code",
      "errno",
      "syscall",
      "address",
      "port",
      "severity",
      "detail",
      "hint",
      "routine",
    ]) {
      const fieldValue: unknown = Reflect.get(value, field);
      if (typeof fieldValue === "string" || typeof fieldValue === "number") {
        console.error(`  ${field}: ${fieldValue}`);
      }
    }

    if (value.cause !== undefined) {
      logNestedError(value.cause, `${context} cause`);
    }
    if (value instanceof AggregateError) {
      value.errors.forEach((nestedError, index) => {
        logNestedError(nestedError, `${context} aggregate error ${index + 1}`);
      });
    }
  };

  logNestedError(error, "Startup error");
}

async function start(): Promise<void> {
  await database.initialize();
  for (const table of await database.loadActiveTables()) {
    tables.set(table.code, table);
    if (table.status === "playing") {
      tableChatHistory.set(
        table.code,
        await database.loadChatMessages(table.code, table.roundNumber),
      );
    }
  }
  httpServer.listen(port, () => {
    console.log(`Cardroom server listening on http://localhost:${port}`);
  });
}

void start().catch(async (error: unknown) => {
  logErrorDetails("Could not start the Cardroom server.", error);
  console.error(
    `Database connection settings (credentials omitted): ${JSON.stringify(database.getConnectionDiagnostics())}`,
  );
  console.error(
    `Database environment (secrets redacted): ${JSON.stringify(database.getEnvironmentDiagnostics())}`,
  );
  try {
    await database.close();
  } catch (closeError) {
    logErrorDetails("Could not close the PostgreSQL connection pool.", closeError);
  }
  process.exitCode = 1;
});
