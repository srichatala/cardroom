export type GameType = "rummy" | "teen-patti";
export type RummyJokerMode = "open" | "closed";
export type Suit = "clubs" | "diamonds" | "hearts" | "spades";
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  id: string;
  suit: Suit;
  rank: Rank;
}

export interface PublicPlayer {
  id: string;
  name: string;
  connected: boolean;
  cardCount: number;
  chips: number;
  seen: boolean;
  folded: boolean;
  revealedHand?: Card[];
}

export interface TableSnapshot {
  code: string;
  game: GameType;
  status: "waiting" | "playing" | "finished";
  maxPlayers: number;
  players: PublicPlayer[];
  myPlayerId: string;
  myHand: Card[];
  rummyJokerMode?: RummyJokerMode;
  rummyJokerCard?: Card;
  currentTurnPlayerId?: string;
  rummyPhase?: "draw" | "discard";
  stockCount?: number;
  discardTop?: Card;
  pot?: number;
  winnerIds: string[];
  lastAction?: string;
}

export interface LobbyTableSummary {
  code: string;
  game: GameType;
  maxPlayers: number;
  playerCount: number;
  rummyJokerMode?: RummyJokerMode;
}

export type GameAction =
  | { type: "rummy-draw"; source: "stock" | "discard" }
  | { type: "rummy-discard"; cardId: string }
  | { type: "rummy-declare"; discardCardId: string }
  | { type: "teen-bet"; mode: "blind" | "seen" }
  | { type: "teen-pack" }
  | { type: "teen-show" }
  | { type: "new-round" };

export type ActionResult =
  | { ok: true }
  | { ok: false; error: string };

export interface ClientToServerEvents {
  "lobby:list": () => void;
  "table:create": (
    request: {
      name: string;
      game: GameType;
      maxPlayers?: number;
      rummyJokerMode?: RummyJokerMode;
    },
    callback?: (result: ActionResult & { code?: string; resumeToken?: string }) => void,
  ) => void;
  "table:join": (
    request: { name: string; code: string },
    callback?: (result: ActionResult & { code?: string; resumeToken?: string }) => void,
  ) => void;
  "table:resume": (
    request: { resumeToken: string },
    callback?: (result: ActionResult & { code?: string }) => void,
  ) => void;
  "table:action": (
    request: GameAction,
    callback?: (result: ActionResult) => void,
  ) => void;
  "table:leave": (callback?: (result: ActionResult) => void) => void;
}

export interface ServerToClientEvents {
  "lobby:update": (tables: LobbyTableSummary[]) => void;
  "table:update": (snapshot: TableSnapshot) => void;
  "table:error": (message: string) => void;
}
