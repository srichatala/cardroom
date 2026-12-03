import type { LobbyTableSummary } from "../shared/protocol.js";
import type { Table } from "./types.js";

export function availableLobbyTables(tables: Iterable<Table>): LobbyTableSummary[] {
  return Array.from(tables)
    .filter((table) => table.status === "waiting" && table.players.length < table.maxPlayers)
    .map((table) => ({
      code: table.code,
      game: table.game,
      maxPlayers: table.maxPlayers,
      playerCount: table.players.length,
      rummyJokerMode: table.rummyJokerMode,
    }))
    .sort((left, right) => left.code.localeCompare(right.code));
}
