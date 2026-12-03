# Cardroom

A real-time, browser-based Rummy and Teen Patti app. Tables can be created for 3–6 players and are synchronized by a Socket.IO server. Rummy uses two decks for tables with more than three players. Games use no real money or prizes; Teen Patti uses free virtual chips.

## Run locally

```sh
npm install
npm run dev
```

For local development, set `CARDROOM_DATABASE_URL` to your PostgreSQL connection string before starting the app, for example `postgresql://user:password@localhost:5432/cardroom`. It takes precedence over the separate `PG*` variables. Alternatively, configure `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` (`PGPORT` defaults to `5432`). For TLS, set `PGSSLMODE=require` or `PGSSLMODE=verify-full`; optionally set `PGSSLROOTCERT` to a PEM CA-bundle path. TLS certificate verification remains enabled. Open the Vite URL shown in the terminal (usually `http://localhost:5173`). The app server listens on port `3001`; Vite proxies its Socket.IO connection.

For AWS RDS, use the RDS endpoint as `PGHOST` (or in `CARDROOM_DATABASE_URL`), set the database name, user, and password in the corresponding variables, and point `PGSSLROOTCERT` to the downloaded RDS CA bundle (for example, `C:\certs\global-bundle.pem`). SSL is enabled automatically for recognized RDS endpoints. Set the variables in the same environment that starts the app. Never commit database credentials or disable certificate verification.

## Play

- Create a table, choose a game and table size, and share the six-character code with enough players to fill it.
- Rummy deals 13 cards. Draw and discard to form sequences and sets; a valid 13-card declaration needs at least one pure sequence.
- Teen Patti deals three private cards. Bet blind or seen with virtual chips, pack, or show when two players remain.
- If a player disconnects, their seat and game state remain saved for reconnection.

The server validates turns and moves and keeps each player's cards private until a showdown. PostgreSQL persists table settings, player state, active rounds, move history, and chat messages, so active games and their current-round chat can be restored after a server restart. Move history records each action, its result, and the state after the move. Table chat supports text and built-in meme stickers, retaining the most recent 100 messages per round. Resume tokens are stored as hashes.

The database has five main tables: `game_tables` stores table settings and the current serialized state; `game_players` stores seat and player details; `game_rounds` stores round status and state snapshots; `game_moves` stores ordered actions, outcomes, and post-move snapshots for both game types; and `game_chat_messages` stores chat history by table and round. The database contains private card data and player chat and should not be exposed or shared. Configure the PostgreSQL connection using `CARDROOM_DATABASE_URL` or the separate `PG*` variables before starting the server. TLS certificate validation remains enabled. The server applies versioned schema migrations at startup.

## Checks

```sh
npm test
npm run build
```

The database integration tests are skipped unless `CARDROOM_DATABASE_URL` or `PGHOST`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` are set. For a TLS-enabled test database, set `PGSSLMODE=require` or `PGSSLMODE=verify-full`.
