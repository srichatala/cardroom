import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { io, type Socket } from "socket.io-client";
import {
  MAX_TABLE_CHAT_HISTORY,
  MAX_TABLE_CHAT_MESSAGE_LENGTH,
  TABLE_CHAT_STICKERS,
} from "../shared/protocol.js";
import type {
  ActionResult,
  Card,
  ClientToServerEvents,
  GameAction,
  GameType,
  LobbyTableSummary,
  ServerToClientEvents,
  TableChatMessage,
  TableChatStickerId,
  TableSnapshot,
} from "../shared/protocol.js";

const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io();
const savedSessionKey = "cardroom-saved-table-tab-v1";
const legacySavedSessionKey = "cardroom-saved-table";

interface SavedTableSession {
  name: string;
  code: string;
  resumeToken: string;
}

function readSavedSession(): SavedTableSession | null {
  localStorage.removeItem(legacySavedSessionKey);
  const saved = sessionStorage.getItem(savedSessionKey);
  if (!saved) return null;
  try {
    const value: unknown = JSON.parse(saved);
    if (
      typeof value === "object" &&
      value !== null &&
      "name" in value &&
      typeof value.name === "string" &&
      "code" in value &&
      typeof value.code === "string" &&
      "resumeToken" in value &&
      typeof value.resumeToken === "string"
    ) {
      return { name: value.name, code: value.code, resumeToken: value.resumeToken };
    }
  } catch {
    sessionStorage.removeItem(savedSessionKey);
    return null;
  }
  sessionStorage.removeItem(savedSessionKey);
  return null;
}

const gameNames: Record<GameType, string> = {
  rummy: "Rummy",
  "teen-patti": "Teen Patti",
};

const suitIcons: Record<Card["suit"], string> = {
  clubs: "♣",
  diamonds: "♦",
  hearts: "♥",
  spades: "♠",
};

function cardLabel(card: Card): string {
  const rank = card.rank <= 10
    ? String(card.rank)
    : ({ 11: "J", 12: "Q", 13: "K", 14: "A" } as const)[card.rank as 11 | 12 | 13 | 14];
  return `${rank}${suitIcons[card.suit]}`;
}

function mergeHandOrder(currentOrder: string[], cards: Card[]): string[] {
  const cardIds = new Set(cards.map((card) => card.id));
  const nextOrder = currentOrder.filter((cardId, index) =>
    cardIds.has(cardId) && currentOrder.indexOf(cardId) === index,
  );
  for (const card of cards) {
    if (!nextOrder.includes(card.id)) nextOrder.push(card.id);
  }
  return nextOrder;
}

function handOrderStorageKey(table: TableSnapshot): string {
  return `cardroom-hand-order:${table.code}:${table.myPlayerId}:${table.game}`;
}

function CardFace({
  card,
  selected,
  disabled,
  draggable,
  onClick,
  onDragStart,
  onDragOver,
  onDrop,
}: {
  card: Card;
  selected?: boolean;
  disabled?: boolean;
  draggable?: boolean;
  onClick?: () => void;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onDragOver?: (event: DragEvent<HTMLButtonElement>) => void;
  onDrop?: (event: DragEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      className={`playing-card ${card.suit === "hearts" || card.suit === "diamonds" ? "red" : ""} ${selected ? "selected" : ""} ${disabled ? "action-disabled" : ""}`}
      type="button"
      aria-pressed={selected}
      aria-disabled={disabled}
      draggable={draggable}
      disabled={disabled && !draggable}
      onClick={() => { if (!disabled) onClick?.(); }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <span>{cardLabel(card)}</span>
    </button>
  );
}

function App() {
  const [connected, setConnected] = useState(socket.connected);
  const [savedSession, setSavedSession] = useState(readSavedSession);
  const [name, setName] = useState(() => savedSession?.name ?? localStorage.getItem("cardroom-name") ?? "");
  const [tableCode, setTableCode] = useState(() => savedSession?.code ?? "");
  const [game, setGame] = useState<GameType>("rummy");
  const [maxPlayers, setMaxPlayers] = useState(3);
  const [jokerMode, setJokerMode] = useState<"open" | "closed">("open");
  const [table, setTable] = useState<TableSnapshot | null>(null);
  const [availableTables, setAvailableTables] = useState<LobbyTableSummary[]>([]);
  const [lobbyLoaded, setLobbyLoaded] = useState(false);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [handOrder, setHandOrder] = useState<string[]>([]);
  const [chatMessages, setChatMessages] = useState<TableChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatExpanded, setChatExpanded] = useState(true);
  const [stickerPickerOpen, setStickerPickerOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const chatLogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onConnect = () => setConnected(true);
    const onDisconnect = () => {
      setConnected(false);
      setLobbyLoaded(false);
      setAvailableTables([]);
      setChatMessages([]);
    };
    const refreshLobby = () => {
      setLobbyLoaded(false);
      socket.emit("lobby:list");
    };
    const onLobbyUpdate = (summaries: LobbyTableSummary[]) => {
      setAvailableTables(summaries);
      setLobbyLoaded(true);
    };
    const resumeSavedTable = () => {
      const saved = readSavedSession();
      if (!saved) return;
      socket.emit("table:resume", { resumeToken: saved.resumeToken }, (result) => {
        if (!result.ok) {
          sessionStorage.removeItem(savedSessionKey);
          setSavedSession(null);
          setTableCode("");
          setNotice(`Could not restore your saved table: ${result.error}`);
          return;
        }
        setSavedSession(saved);
        setName(saved.name);
        setTableCode(result.code ?? saved.code);
      });
    };
    const onUpdate = (snapshot: TableSnapshot) => {
      setTable(snapshot);
      if (snapshot.status !== "playing") {
        setChatMessages([]);
        setChatDraft("");
        setStickerPickerOpen(false);
      }
      setSelectedCardId(null);
      setHandOrder((currentOrder) => {
        let savedOrder: string[] = [];
        if (typeof localStorage !== "undefined") {
          try {
            const saved = JSON.parse(localStorage.getItem(handOrderStorageKey(snapshot)) ?? "[]");
            if (Array.isArray(saved) && saved.every((cardId) => typeof cardId === "string")) {
              savedOrder = saved;
            }
          } catch {
            savedOrder = [];
          }
        }
        return mergeHandOrder([...currentOrder, ...savedOrder], snapshot.myHand);
      });
    };
    const onChatHistory = (messages: TableChatMessage[]) => setChatMessages(messages);
    const onChatMessage = (message: TableChatMessage) => {
      setChatMessages((currentMessages) =>
        [...currentMessages, message].slice(-MAX_TABLE_CHAT_HISTORY),
      );
    };
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("lobby:update", onLobbyUpdate);
    socket.on("table:update", onUpdate);
    socket.on("table:chat:history", onChatHistory);
    socket.on("table:chat:message", onChatMessage);
    socket.on("connect", refreshLobby);
    socket.on("connect", resumeSavedTable);
    if (socket.connected) {
      refreshLobby();
      resumeSavedTable();
    }
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("lobby:update", onLobbyUpdate);
      socket.off("table:update", onUpdate);
      socket.off("table:chat:history", onChatHistory);
      socket.off("table:chat:message", onChatMessage);
      socket.off("connect", refreshLobby);
      socket.off("connect", resumeSavedTable);
    };
  }, []);

  useEffect(() => {
    const chatLog = chatLogRef.current;
    if (chatLog) chatLog.scrollTop = chatLog.scrollHeight;
  }, [chatMessages, chatExpanded]);

  useEffect(() => {
    if (!table) return;
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(handOrderStorageKey(table), JSON.stringify(handOrder));
    }
  }, [table, handOrder]);

  function rememberName(): string {
    const value = name.trim();
    if (value) localStorage.setItem("cardroom-name", value);
    return value;
  }

  function rememberTableSession(playerName: string, code: string, resumeToken: string): void {
    const session = { name: playerName, code, resumeToken };
    sessionStorage.setItem(savedSessionKey, JSON.stringify(session));
    setSavedSession(session);
    setTableCode(code);
  }

  function showResult(result: ActionResult): void {
    setNotice(result.ok ? "" : result.error);
  }

  function createTable(): void {
    const playerName = rememberName();
    if (!playerName) return setNotice("Enter your name to create a table.");
    socket.emit("table:create", {
      name: playerName,
      game,
      maxPlayers,
      rummyJokerMode: game === "rummy" ? jokerMode : undefined,
    }, (result) => {
      if (!result.ok) return showResult(result);
      if (!result.code || !result.resumeToken) {
        return setNotice("The table was created, but its session could not be saved.");
      }
      setNotice("");
      rememberTableSession(playerName, result.code, result.resumeToken);
    });
  }

  function joinTable(code = tableCode): void {
    const playerName = rememberName();
    if (!playerName) return setNotice("Enter your name to join a table.");
    if (!code.trim()) return setNotice("Enter a table code.");
    socket.emit("table:join", { name: playerName, code }, (result) => {
      if (!result.ok) return showResult(result);
      if (!result.code || !result.resumeToken) {
        return setNotice("You joined the table, but its session could not be saved.");
      }
      setNotice("");
      rememberTableSession(playerName, result.code, result.resumeToken);
    });
  }

  function act(action: GameAction): void {
    socket.emit("table:action", action, showResult);
  }

  function sendChatMessage(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = chatDraft.trim();
    if (!text || !connected) return;
    socket.emit("table:chat:send", { type: "text", text }, (result) => {
      if (!result.ok) return showResult(result);
      setChatDraft("");
      setNotice("");
    });
  }

  function sendChatSticker(stickerId: TableChatStickerId): void {
    if (!connected) return;
    socket.emit("table:chat:send", { type: "sticker", stickerId }, (result) => {
      if (!result.ok) return showResult(result);
      setStickerPickerOpen(false);
      setNotice("");
    });
  }

  function moveHandCard(draggedId: string, targetId: string): void {
    if (!draggedId || draggedId === targetId) return;
    const nextOrder = orderedHand.map((card) => card.id);
    const from = nextOrder.indexOf(draggedId);
    const to = nextOrder.indexOf(targetId);
    if (from < 0 || to < 0) return;
    nextOrder.splice(to, 0, ...nextOrder.splice(from, 1));
    setHandOrder(nextOrder);
  }

  function moveSelectedCard(offset: number): void {
    if (!selectedCardId) return;
    const nextOrder = orderedHand.map((card) => card.id);
    const from = nextOrder.indexOf(selectedCardId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= nextOrder.length) return;
    nextOrder.splice(to, 0, ...nextOrder.splice(from, 1));
    setHandOrder(nextOrder);
  }

  function cardDragHandlers(cardId: string) {
    return {
      onDragStart: (event: DragEvent<HTMLButtonElement>) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", cardId);
      },
      onDragOver: (event: DragEvent<HTMLButtonElement>) => event.preventDefault(),
      onDrop: (event: DragEvent<HTMLButtonElement>) => {
        event.preventDefault();
        moveHandCard(event.dataTransfer.getData("text/plain"), cardId);
      },
    };
  }

  function leaveTable(): void {
    socket.emit("table:leave", (result) => {
      showResult(result);
      if (result.ok) {
        setTable(null);
        setTableCode("");
        setSelectedCardId(null);
        setSavedSession(null);
        setChatMessages([]);
        setChatDraft("");
        setStickerPickerOpen(false);
        sessionStorage.removeItem(savedSessionKey);
      }
    });
  }

  async function copyTableCode(): Promise<void> {
    if (!navigator.clipboard) {
      setNotice("Clipboard access is unavailable. Share the code manually.");
      return;
    }
    try {
      await navigator.clipboard.writeText(table?.code ?? "");
      setNotice("Table code copied.");
    } catch {
      setNotice("Could not copy the table code. Share it manually.");
    }
  }

  const me = table ? table.players.find((player) => player.id === table.myPlayerId) : undefined;
  const isMyTurn = Boolean(table && table.currentTurnPlayerId === table.myPlayerId);
  const selectedCard = table?.myHand.find((card) => card.id === selectedCardId);
  const orderedHand = table
    ? [...table.myHand].sort((a, b) => {
      const aIndex = handOrder.indexOf(a.id);
      const bIndex = handOrder.indexOf(b.id);
      return (aIndex < 0 ? table.myHand.indexOf(a) : aIndex) -
        (bIndex < 0 ? table.myHand.indexOf(b) : bIndex);
    })
    : [];
  const activePlayers = table?.players.filter((player) => !player.folded) ?? [];
  const playerHandVisible = table?.game === "teen-patti" && me?.seen;

  if (!table) {
    return (
      <main className="page-shell lobby-shell">
        <header className="topbar">
          <a className="brand" href="/" aria-label="Cardroom home">
            <span className="brand-mark">C</span>
            <span>CARDROOM</span>
          </a>
          <span className={`connection ${connected ? "online" : ""}`}>
            <span className="connection-dot" />
            {connected ? "Server connected" : "Connecting to server"}
          </span>
        </header>

        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow"><span className="sparkle">✦</span> YOUR TABLE IS WAITING</span>
            <h1>Good games.<br /><span>Great company.</span></h1>
            <p>Pull up a chair for a friendly hand of Rummy or Teen Patti. Invite friends and play together, wherever they are.</p>
            <div className="hero-notes">
              <span><b>03–06</b> seats per table</span>
              <span><b>00</b> real-money stakes</span>
            </div>
          </div>
          <div className="hero-art" aria-hidden="true">
            <div className="art-glow" />
            <div className="art-card art-card-back"><span>♣</span></div>
            <div className="art-card art-card-left"><b>9</b><span>♥</span><i>♥</i></div>
            <div className="art-card art-card-front"><b>A</b><span>♠</span><i>♠</i></div>
            <div className="art-spark spark-one">✦</div>
            <div className="art-spark spark-two">✧</div>
          </div>
        </section>

        <section className="lobby-panel">
          <div className="panel-intro">
            <span className="eyebrow">START PLAYING</span>
            <h2>Find your table</h2>
            <p>Create a room for your friends or join with a table code.</p>
          </div>
          <label className="field-label" htmlFor="player-name">YOUR NAME</label>
          <input
            id="player-name"
            className="text-field"
            maxLength={18}
            placeholder="What should we call you?"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <label className="field-label game-label">CHOOSE A GAME</label>
          <div className="game-picker">
            {(["rummy", "teen-patti"] as const).map((option) => (
              <button
                type="button"
                key={option}
                className={`game-option ${game === option ? "chosen" : ""}`}
                onClick={() => setGame(option)}
              >
                <span className={`game-icon ${option}`}>{option === "rummy" ? "▤" : "♠"}</span>
                <span className="game-option-text"><b>{gameNames[option]}</b><small>{option === "rummy" ? "13 cards · Make your sequences" : "3 cards · Bet, pack or show"}</small></span>
                <span className="radio-dot" />
              </button>
            ))}
          </div>
          {game === "rummy" && (
            <>
              <label className="field-label game-label">RUMMY JOKER</label>
              <div className="game-picker">
                {(["open", "closed"] as const).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    className={`game-option ${jokerMode === mode ? "chosen" : ""}`}
                    aria-pressed={jokerMode === mode}
                    onClick={() => setJokerMode(mode)}
                  >
                    <span className="game-option-text">
                      <b>{mode === "open" ? "Open joker" : "Closed joker"}</b>
                      <small>{mode === "open" ? "Visible · rank is wild" : "Hidden · rank is wild"}</small>
                    </span>
                    <span className="radio-dot" />
                  </button>
                ))}
              </div>
            </>
          )}
          <label className="field-label game-label" htmlFor="table-player-count">PLAYERS PER TABLE</label>
          <select
            id="table-player-count"
            className="text-field"
            value={maxPlayers}
            onChange={(event) => setMaxPlayers(Number(event.target.value))}
          >
            {[3, 4, 5, 6].map((count) => (
              <option key={count} value={count}>{count} players</option>
            ))}
          </select>
          <p className="player-count-hint">The game starts when all selected seats are filled.</p>
          <button className="primary-button create-button" type="button" disabled={!connected} onClick={createTable}>
            Create a table <span>↗</span>
          </button>
          <div className="divider"><span>OR JOIN FRIENDS</span></div>
          <div className="join-row">
            <input
              aria-label="Table code"
              className="text-field code-field"
              maxLength={6}
              placeholder="ENTER TABLE CODE"
              value={tableCode}
              onChange={(event) => setTableCode(event.target.value.toUpperCase())}
            />
            <button className="secondary-button" type="button" disabled={!connected} onClick={() => joinTable()}>Join table</button>
          </div>
          <div className="available-tables">
            <div className="available-tables-heading">
              <span className="field-label">OPEN TABLES</span>
              <button className="refresh-tables" type="button" disabled={!connected} onClick={() => socket.emit("lobby:list")}>Refresh</button>
            </div>
            {!connected ? (
              <p className="available-tables-empty">Connect to the server to see open tables.</p>
            ) : !lobbyLoaded ? (
              <p className="available-tables-empty">Loading open tables…</p>
            ) : availableTables.length === 0 ? (
              <p className="available-tables-empty">No open tables right now. Create one to get started.</p>
            ) : (
              <ul className="available-table-list">
                {availableTables.map((openTable) => (
                  <li className="available-table" key={openTable.code}>
                    <div className="available-table-info">
                      <b>{gameNames[openTable.game]}</b>
                      <span>{openTable.playerCount}/{openTable.maxPlayers} seats · {openTable.code}</span>
                      {openTable.game === "rummy" && openTable.rummyJokerMode && (
                        <small>{openTable.rummyJokerMode === "open" ? "Open joker" : "Closed joker"}</small>
                      )}
                    </div>
                    <button className="secondary-button" type="button" disabled={!connected} onClick={() => joinTable(openTable.code)}>Join</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {notice && <p className="notice" role="alert">{notice}</p>}
        </section>
        <footer className="site-footer"><span>Made for friends, not for stakes.</span><span>Up to six players. One table. Good times.</span></footer>
      </main>
    );
  }

  return (
    <main className="page-shell table-shell">
      <header className="topbar">
        <a className="brand" href="/" onClick={(event) => { event.preventDefault(); leaveTable(); }}>
          <span className="brand-mark">C</span><span>CARDROOM</span>
        </a>
        <div className="table-header-actions">
          <span className={`connection ${connected ? "online" : ""}`}><span className="connection-dot" />{connected ? "Live table" : "Reconnecting"}</span>
          <button className="leave-button" type="button" onClick={leaveTable}>Leave table</button>
        </div>
      </header>

      {table.status === "playing" && !chatExpanded && (
        <form className="chat-minimized-bar" onSubmit={sendChatMessage}>
          <button
            className="chat-toggle"
            type="button"
            aria-expanded="false"
            aria-label="Expand chat"
            title="Expand chat"
            onClick={() => setChatExpanded(true)}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="1" /></svg>
          </button>
          <input
            aria-label="Chat message"
            className="text-field"
            maxLength={MAX_TABLE_CHAT_MESSAGE_LENGTH}
            placeholder="Message your table"
            value={chatDraft}
            onChange={(event) => setChatDraft(event.target.value)}
            disabled={!connected}
          />
          <button className="primary-button" type="submit" disabled={!connected || !chatDraft.trim()}>
            Send
          </button>
        </form>
      )}

      <div className="table-heading">
        <div><span className="eyebrow">{gameNames[table.game]} TABLE</span><h1>Table <span className="code-highlight">{table.code}</span></h1></div>
        <button className="copy-button" type="button" onClick={() => { void copyTableCode(); }}>Copy invite code</button>
      </div>

      <section className="felt-table">
        <div className="felt-inner">
          <div className="seats">
            {table.players.map((player, index) => {
              const isTurn = table.currentTurnPlayerId === player.id && table.status === "playing";
              const isWinner = table.winnerIds.includes(player.id);
              return (
                <div className={`seat seat-${index + 1} ${isTurn ? "active-seat" : ""} ${isWinner ? "winner-seat" : ""}`} key={player.id}>
                  <div className="seat-avatar">{player.name.slice(0, 1).toUpperCase()}</div>
                  <div className="seat-meta"><b>{player.name}{player.id === table.myPlayerId ? " (you)" : ""}</b><span>{isWinner ? "Winner" : isTurn ? "Playing now" : player.folded ? "Packed" : player.connected ? "At the table" : "Disconnected"}</span></div>
                  {table.game === "teen-patti" && <span className="chip-count">{player.chips} chips</span>}
                  {player.id !== table.myPlayerId && table.status === "playing" && (
                    <div className="opponent-cards" aria-label={`${player.cardCount} hidden cards`}>
                      {Array.from({ length: Math.min(player.cardCount, 3) }, (_, cardIndex) => <span className="mini-card" key={cardIndex} />)}
                    </div>
                  )}
                  {player.folded && <span className="folded-tag">PACKED</span>}
                </div>
              );
            })}
            {Array.from({ length: Math.max(0, table.maxPlayers - table.players.length) }, (_, index) => (
              <div className={`seat empty-seat empty-${table.players.length + index + 1}`} key={`empty-${index}`}>
                <span className="empty-plus">+</span><b>Open seat</b><span>Share the code to invite a friend</span>
              </div>
            ))}
          </div>

          <div className="center-table">
            {table.status === "waiting" ? (
              <div className="waiting-message">
                <span className="waiting-icon">♧</span>
                <b>Waiting for players</b>
                <span>{table.players.length} of {table.maxPlayers} seats filled</span>
                <div className="seat-progress">{Array.from({ length: table.maxPlayers }, (_, seat) => <i className={seat < table.players.length ? "filled" : ""} key={seat} />)}</div>
                <span className="invite-hint">Share table code <strong>{table.code}</strong></span>
              </div>
            ) : table.status === "finished" ? (
              <div className="round-result">
                <span className="result-star">✦</span>
                <b>{table.winnerIds.includes(table.myPlayerId) ? "You won!" : table.winnerIds.length > 1 ? "It's a tie!" : `${table.players.find((player) => player.id === table.winnerIds[0])?.name ?? "A player"} won`}</b>
                <span>{table.lastAction}</span>
                {table.players.some((player) => player.revealedHand) && (
                  <div className="showdown-row">
                    {table.players.filter((player) => player.revealedHand).map((player) => (
                      <div className={`showdown-player ${table.game === "rummy" ? "rummy-showdown" : ""}`} key={player.id}>
                        <span>{table.game === "rummy" ? `${player.name}'s winning hand` : player.name}</span>
                        <div>{player.revealedHand!.map((card) => <CardFace key={card.id} card={card} disabled />)}</div>
                      </div>
                    ))}
                  </div>
                )}
                {table.game === "rummy" && table.rummyJokerCard && (
                  <div className="joker-summary">
                    <CardFace card={table.rummyJokerCard} disabled />
                    <small>JOKER REVEALED</small>
                  </div>
                )}
                <button className="primary-button" type="button" onClick={() => act({ type: "new-round" })}>Deal another round</button>
              </div>
            ) : table.game === "rummy" ? (
              <div className="rummy-center">
                <span className={`turn-pill ${isMyTurn ? "your-turn" : ""}`}>{isMyTurn ? "YOUR TURN" : `${table.players.find((player) => player.id === table.currentTurnPlayerId)?.name ?? "Player"}'S TURN`}</span>
                <div className="piles">
                  <button
                    className={`pile stock-pile ${isMyTurn && table.rummyPhase === "draw" ? "pile-ready" : ""}`}
                    type="button"
                    disabled={!isMyTurn || table.rummyPhase !== "draw"}
                    onClick={() => act({ type: "rummy-draw", source: "stock" })}
                  >
                    <span className="stack-back"><i /><i /><i /><b>CR</b></span><small>STOCK <b>{table.stockCount}</b></small>
                  </button>
                  <div className="pile discard-pile">
                    {table.discardTop ? <CardFace card={table.discardTop} disabled /> : <span className="empty-discard">—</span>}
                    <small>DISCARD</small>
                    <button className="take-discard" type="button" disabled={!isMyTurn || table.rummyPhase !== "draw" || !table.discardTop} onClick={() => act({ type: "rummy-draw", source: "discard" })}>Take top discard</button>
                  </div>
                  <div className="pile joker-pile">
                    {table.rummyJokerCard
                      ? <CardFace card={table.rummyJokerCard} disabled />
                      : <span className="joker-card-back">?</span>}
                    <small>{table.rummyJokerMode === "closed" ? "CLOSED JOKER" : "OPEN JOKER"}</small>
                  </div>
                </div>
                <span className="center-note">{table.lastAction}</span>
              </div>
            ) : (
              <div className="teen-center">
                <span className={`turn-pill ${isMyTurn ? "your-turn" : ""}`}>{isMyTurn ? "YOUR TURN" : `${table.players.find((player) => player.id === table.currentTurnPlayerId)?.name ?? "Player"}'S TURN`}</span>
                <div className="pot-display"><span>TABLE POT</span><b>{table.pot ?? 0}</b><small>virtual chips</small></div>
                <div className="teen-hand">
                  {orderedHand.map((card, index) => playerHandVisible
                    ? <CardFace key={card.id} card={card} disabled />
                    : <span className="mini-card own-card-back" key={card.id} style={{ transform: `rotate(${(index - 1) * 5}deg)` }} />)}
                </div>
                <span className="center-note">{table.lastAction}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {table.status === "playing" && (
        <section className="player-panel">
          <div className="hand-heading">
            <div><span className="eyebrow">YOUR HAND</span><h2>{table.game === "rummy" ? `${table.myHand.length} cards` : playerHandVisible ? "Your cards" : "Cards are face down"}</h2></div>
            {table.game === "rummy" && <span className="phase-label">{table.rummyPhase === "draw" ? "DRAW A CARD" : "DISCARD OR SHOW"}</span>}
            {table.game === "teen-patti" && <span className="phase-label">{activePlayers.length} PLAYERS IN</span>}
          </div>
          {table.game === "rummy" ? (
            <>
              <div className="hand-cards">
                {orderedHand.map((card) => (
                  <CardFace
                    key={card.id}
                    card={card}
                    selected={selectedCardId === card.id}
                    disabled={!isMyTurn || table.rummyPhase !== "discard"}
                    draggable
                    onClick={() => setSelectedCardId(selectedCardId === card.id ? null : card.id)}
                    {...cardDragHandlers(card.id)}
                  />
                ))}
              </div>
              <div className="hand-actions">
                <span className="action-hint">{table.rummyPhase === "draw" ? "Draw from stock or take the top discard (the initial open card on the first turn)." : "Select a card to discard, or select the extra card and show your valid hand."}</span>
                <div className="button-group">
                  <button className="secondary-button move-card-button" type="button" aria-label="Move selected card left" disabled={!selectedCard || orderedHand[0]?.id === selectedCardId} onClick={() => moveSelectedCard(-1)}>← Move left</button>
                  <button className="secondary-button move-card-button" type="button" aria-label="Move selected card right" disabled={!selectedCard || orderedHand.at(-1)?.id === selectedCardId} onClick={() => moveSelectedCard(1)}>Move right →</button>
                  <button className="secondary-button" type="button" disabled={!isMyTurn || table.rummyPhase !== "discard" || !selectedCard} onClick={() => selectedCard && act({ type: "rummy-discard", cardId: selectedCard.id })}>Discard selected</button>
                  <button className="primary-button" type="button" disabled={!isMyTurn || table.rummyPhase !== "discard" || !selectedCard} onClick={() => selectedCard && act({ type: "rummy-declare", discardCardId: selectedCard.id })}>Show hand</button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="teen-hand-summary">
                {playerHandVisible
                  ? <>{orderedHand.map((card) => <CardFace key={card.id} card={card} draggable {...cardDragHandlers(card.id)} />)}<span className="reorder-hint">Drag cards to arrange your hand.</span></>
                  : <span>Choose “Seen bet” to reveal your cards, or play blind.</span>}
              </div>
              <div className="hand-actions">
                <span className="action-hint">
                  {me?.seen
                    ? "You have seen your cards; blind betting is no longer available."
                    : activePlayers.length === 2
                      ? "Two players remain. You can show to settle the hand."
                      : "Place a virtual-chip bet or pack to leave this hand."}
                </span>
                <div className="button-group">
                  <button className="secondary-button" type="button" disabled={!isMyTurn} onClick={() => act({ type: "teen-pack" })}>Pack</button>
                  {activePlayers.length === 2 && <button className="secondary-button" type="button" disabled={!isMyTurn} onClick={() => act({ type: "teen-show" })}>Show</button>}
                  <button className="secondary-button" type="button" disabled={!isMyTurn || Boolean(me?.seen)} onClick={() => act({ type: "teen-bet", mode: "blind" })}>Blind · 10</button>
                  <button className="primary-button" type="button" disabled={!isMyTurn} onClick={() => act({ type: "teen-bet", mode: "seen" })}>Seen · 20</button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {table.status === "playing" && chatExpanded && (
        <section className="table-chat" id="table-chat-window" aria-labelledby="table-chat-heading">
          <div className="chat-heading">
            <div><span className="eyebrow">TABLE CHAT</span><h2 id="table-chat-heading">Messages</h2></div>
            <div className="chat-heading-actions">
              <span>{chatMessages.length}/{MAX_TABLE_CHAT_HISTORY}</span>
              <button
                className="chat-toggle"
                type="button"
                aria-expanded="true"
                aria-controls="table-chat-content"
                aria-label="Minimize chat"
                title="Minimize chat"
                onClick={() => setChatExpanded((expanded) => !expanded)}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14" /></svg>
              </button>
            </div>
          </div>
          <div id="table-chat-content">
            <div className="chat-log" ref={chatLogRef} role="log" aria-live="polite" aria-relevant="additions text">
              {chatMessages.length === 0 ? (
                <p className="chat-empty">No messages yet. Say hello to the table.</p>
              ) : (
                <ol className="chat-message-list">
                  {chatMessages.map((message) => {
                    const sticker = TABLE_CHAT_STICKERS.find(({ id }) => id === message.stickerId);
                    return (
                      <li
                        className={`chat-message ${message.playerId === table.myPlayerId ? "own-message" : ""}`}
                        key={message.id}
                      >
                        <div className="chat-message-meta">
                          <b>{message.playerId === table.myPlayerId ? "You" : message.playerName}</b>
                          <time dateTime={message.sentAt}>
                            {new Date(message.sentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                          </time>
                        </div>
                        {sticker ? (
                          <div className="chat-sticker-message" role="img" aria-label={`Sticker: ${sticker.label}`}>
                            <span aria-hidden="true">{sticker.emoji}</span>
                            <b>{sticker.label}</b>
                          </div>
                        ) : <p>{message.text}</p>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
            <div
              id="chat-sticker-picker"
              className="chat-sticker-picker"
              role="group"
              aria-label="Choose a meme sticker"
              hidden={!stickerPickerOpen}
            >
              {TABLE_CHAT_STICKERS.map((sticker) => (
                <button
                  className="chat-sticker-option"
                  type="button"
                  key={sticker.id}
                  aria-label={`Send ${sticker.label} sticker`}
                  onClick={() => sendChatSticker(sticker.id)}
                  disabled={!connected}
                >
                  <span aria-hidden="true">{sticker.emoji}</span>
                  <small>{sticker.label}</small>
                </button>
              ))}
            </div>
            <form className="chat-composer" onSubmit={sendChatMessage}>
              <button
                className="chat-sticker-toggle"
                type="button"
                aria-expanded={stickerPickerOpen}
                aria-controls="chat-sticker-picker"
                aria-label="Choose a meme sticker"
                title="Choose a meme sticker"
                onClick={() => setStickerPickerOpen((open) => !open)}
                disabled={!connected}
              >
                Memes
              </button>
              <input
                aria-label="Chat message"
                className="text-field"
                maxLength={MAX_TABLE_CHAT_MESSAGE_LENGTH}
                placeholder="Message your table"
                value={chatDraft}
                onChange={(event) => setChatDraft(event.target.value)}
                disabled={!connected}
              />
              <button className="primary-button" type="submit" disabled={!connected || !chatDraft.trim()}>
                Send
              </button>
            </form>
          </div>
        </section>
      )}

      {notice && <p className="table-notice" role="alert">{notice}</p>}
      <footer className="site-footer"><span>Friendly games, just for fun.</span><span>No real money or prizes.</span></footer>
    </main>
  );
}

export default App;
