# Cardroom

A real-time, browser-based Rummy and Teen Patti app. Tables can be created for 3–6 players and are synchronized by a Socket.IO server. Rummy uses two decks for tables with more than three players. Games use no real money or prizes; Teen Patti uses free virtual chips.

## Run locally

```sh
npm install
npm run dev
```

Set `CARDROOM_DATABASE_URL` to a PostgreSQL connection string before starting the app, for example `postgresql://user:password@host:5432/cardroom`. Alternatively, provide `CARDROOM_DATABASE_HOST`, `CARDROOM_DATABASE_PORT`, `CARDROOM_DATABASE_NAME`, `CARDROOM_DATABASE_USER`, and `CARDROOM_DATABASE_PASSWORD`. For TLS, set `CARDROOM_DATABASE_SSL=true`; optionally set `CARDROOM_DATABASE_CA_CERT` to a PEM CA-bundle path. TLS certificate verification remains enabled. Open the Vite URL shown in the terminal (usually `http://localhost:5173`). The app server listens on port `3001`; Vite proxies its Socket.IO connection.

For AWS RDS, use the RDS endpoint as `CARDROOM_DATABASE_HOST`, set the database name, user, and password in their corresponding environment variables, and point `CARDROOM_DATABASE_CA_CERT` to the downloaded RDS CA bundle (for example, `C:\certs\global-bundle.pem`). SSL is enabled automatically for recognized RDS endpoints, whether configured with separate settings or `CARDROOM_DATABASE_URL`. In PowerShell, set the variables in the same terminal before starting the app. If `CARDROOM_DATABASE_URL` is also set, it takes precedence over the separate settings. Never commit database credentials or disable certificate verification.

## Play

- Create a table, choose a game and table size, and share the six-character code with enough players to fill it.
- Rummy deals 13 cards. Draw and discard to form sequences and sets; a valid 13-card declaration needs at least one pure sequence.
- Teen Patti deals three private cards. Bet blind or seen with virtual chips, pack, or show when two players remain.
- If a player disconnects, their seat and game state remain saved for reconnection.

The server validates turns and moves and keeps each player's cards private until a showdown. PostgreSQL persists table settings, player state, active rounds, and move history, so active games can be restored after a server restart. Move history records each action, its result, and the state after the move. Resume tokens are stored as hashes.

The database has four main tables: `game_tables` stores table settings and the current serialized state; `game_players` stores seat and player details; `game_rounds` stores round status and state snapshots; and `game_moves` stores ordered actions, outcomes, and post-move snapshots for both game types. The database contains private card data and should not be exposed or shared. Configure the PostgreSQL connection using `CARDROOM_DATABASE_URL` or the separate `CARDROOM_DATABASE_*` variables before starting the server. TLS certificate validation remains enabled. The server applies versioned schema migrations at startup.

## Checks

```sh
npm test
npm run build
```

The database integration tests are skipped unless `CARDROOM_TEST_DATABASE_URL` is set. For a TLS-enabled test database, also set `CARDROOM_TEST_DATABASE_SSL=true`.
