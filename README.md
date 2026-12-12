# SolanaPro Multi-Chain Bot

A Trojan-style Telegram trading terminal for **Solana, Ethereum, Base and BNB Smart Chain**, built with Node.js (>= 22.12) and [Telegraf](https://telegraf.js.org).

> **Execution mode: simulated.** Quotes, prices, PnL, limit orders and DCA are live, but this build does **not** sign or broadcast on-chain transactions, so no funds can move. Real wallets are generated/imported and real balances are read from RPC. Live swap broadcast (Jupiter on Solana, a DEX router on EVM) is the next step and needs a funded wallet plus a reliable RPC. The UI says this clearly on every trade screen.

## Features

| Area | What it does |
| --- | --- |
| 🌐 Networks | 🟣 Solana · 🔷 Ethereum · 🔵 Base · 🟡 BSC. Switch any time; wallet, positions, orders, watchlist and settings are kept per chain. RPC overrides via env. |
| 💼 Wallets | Real key generation, private-key import, address validation and live native balances. Solana uses `@solana/web3.js` + `bs58`; EVM uses `ethers` v6 (one EVM wallet serves Ethereum, Base and BSC). Export key (with warning), replace and reset. |
| 🔍 Scanner | Paste any Solana (base58) or EVM (0x…) address: price, 24h change, liquidity, market cap, volume, DEX, explorer link. EVM chain is auto-detected (active network preferred). Data: DexScreener. |
| 🔥 Trending | Live per-chain trending tokens (DexScreener boosts + volume), tap to analyze/trade. |
| 🟢 Buy / 🔴 Sell | Chain-specific presets (SOL / ETH / BNB), custom amounts, live quote preview (Jupiter on Solana, DexScreener on EVM), slippage from Settings, confirm step, sell 25/50/100%. |
| 📊 Positions | Per-chain positions with live PnL and quick sell. |
| ⏳ Limit Orders | Price or market-cap triggers (buy ≤ target, sell ≥ target), checked every 30s. |
| 🔄 DCA Orders | Amount, interval and count; runs on a schedule. |
| 🎯 Copy Trade | Per-chain target wallets with validation (Solana base58 vs EVM 0x), toggle and remove. Targets are stored; automatic mirroring of their swaps is not active yet. |
| ⭐ Watchlist | Per-chain list with live prices; quick-add from any token card. |
| ⚙️ Settings | Per-chain slippage, priority fee / gas preset (Standard / Fast / Turbo), auto-buy, MEV protection toggles. |
| ❤️ Health | HTTP health check on `PORT` (default 3000) at `/` and `/health`. |
| 🛠 Admin | `/admin` stats for admin IDs (defaults `7689513854`, `6484892531`, merged with `ADMIN_CHAT_IDS` / `ADMIN_ID`). |

Wallet and key screens only work in **private chats**.

## Setup

~~~bash
npm install
cp .env.example .env   # set BOT_TOKEN from @BotFather
npm start
npm test
~~~

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `BOT_TOKEN` | yes | Telegram bot token from @BotFather. Use a token that is not used by any other running bot. |
| `PORT` | no | Health-check port (default `3000`). |
| `ADMIN_CHAT_IDS` / `ADMIN_ID` | no | Extra admin Telegram IDs, merged with the defaults. |
| `SOLANA_RPC_URL`, `ETH_RPC_URL`, `BASE_RPC_URL`, `BSC_RPC_URL` | no | RPC overrides (defaults: Solana mainnet-beta, publicnode for ETH/Base/BSC). |
| `WALLET_ENCRYPTION_KEY` | no | If set, wallet keys are saved AES-256-GCM encrypted in `DATA_FILE`. If unset, keys live in memory only and are never written to disk. |
| `DATA_FILE` | no | Persistence file (default `data/store.json`). |

## Deploy on Render

1. Create a **Web Service** from this repo (Node runtime).
2. Build command: `npm install` · Start command: `npm start`.
3. Environment: set `BOT_TOKEN` (new BotFather token), `WALLET_ENCRYPTION_KEY` (long random string), optional RPC URLs and admin IDs. Node 22+ (this repo's `engines` field).
4. Health check path: `/health`.
5. Render's free disk is ephemeral; attach a persistent disk and point `DATA_FILE` at it (e.g. `/var/data/store.json`) to keep state across deploys.

Only run **one** instance per bot token.

## Layout

~~~
bot.js            Telegraf wiring, callbacks, input flows, entrypoint
src/networks.js   chain config, RPC overrides, explorers, admin IDs
src/wallets.js    Solana + EVM wallets, validation, live balances
src/market.js     DexScreener scanner/trending, Jupiter + DEX quotes
src/trading.js    simulated execution, PnL
src/store.js      per-user state (positions, orders, DCA, copy, watchlist, settings)
src/engine.js     limit-order / DCA worker
src/keyboards.js  inline keyboards     src/screens.js  message text
src/health.js     health-check server
test/             node:test suite
~~~

Not financial advice. Memecoins are extremely risky.
