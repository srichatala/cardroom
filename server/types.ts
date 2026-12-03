import type {
  ActionResult,
  Card,
  GameAction,
  GameType,
  RummyJokerMode,
  TableSnapshot,
} from "../shared/protocol.js";

export interface Player {
  id: string;
  resumeTokenHash: string;
  socketId?: string;
  name: string;
  joinedAt: string;
  connected: boolean;
  hand: Card[];
  chips: number;
  seen: boolean;
  folded: boolean;
}

export interface RummyRound {
  stock: Card[];
  discard: Card[];
  phase: "draw" | "discard";
  jokerCard: Card;
  jokerRank: Card["rank"];
}

export interface TeenPattiRound {
  pot: number;
}

export interface Table {
  code: string;
  game: GameType;
  maxPlayers: number;
  rummyJokerMode?: RummyJokerMode;
  status: TableSnapshot["status"];
  players: Player[];
  currentTurnPlayerId?: string;
  rummy?: RummyRound;
  teenPatti?: TeenPattiRound;
  winnerIds: string[];
  lastAction?: string;
  roundNumber: number;
}

export interface GameMove {
  playerId: string;
  action: GameAction;
  result: ActionResult;
}
