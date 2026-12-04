# Shopping List

A clean, mobile-friendly **Shopping List** web app and **Telegram AI Agent** (supporting text and voice messages) backed by a shared cloud PostgreSQL database (**Supabase**).

## Features

- **Shared Cloud Database:** Items are stored in PostgreSQL (not in browser storage), so changes made on the web app or in Telegram appear across all your devices.
- **Telegram AI & Voice Agent:** Send natural-language text or 🎤 voice messages in any language (e.g. *"Aggiungi latte e uova e segna preso il detersivo piatti"*) to add, check off, uncheck, or delete items hands-free.
- **Passcode Protected:** Protected server-side with a bcrypt-hashed shared passcode (`pgcrypto` + `SECURITY DEFINER` RPC functions in [`supabase/schema.sql`](./supabase/schema.sql)). Enter the passcode once per web browser or Telegram account to unlock.
- **Preserves item names:** Keeps the exact language, casing, accents, and spelling you enter, while trimming leading/trailing whitespace and ignoring blank input.
- **Mobile-friendly controls:** Responsive layout with comfortable touch targets and readable text on narrow phone screens, plus one-tap **Sync**, **Change code**, and **Lock** controls.

## Run Web App Locally

```bash
python3 -m http.server 8080
```

Then open <http://localhost:8080> in your browser and enter your shared passcode.

## Telegram Bot Setup

The serverless Telegram webhook agent lives in [`supabase/functions/shopping-list-telegram/index.ts`](./supabase/functions/shopping-list-telegram/index.ts).

1. Create a bot with [`@BotFather`](https://t.me/BotFather) (`/newbot`) to get your `TELEGRAM_BOT_TOKEN`.
2. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/apikey) (`GEMINI_API_KEY`).
3. Run the setup script to validate both keys, push Edge Function secrets, and register the Telegram webhook:

```bash
TELEGRAM_BOT_TOKEN="your-telegram-token" \
GEMINI_API_KEY="your-gemini-key" \
node scripts/setup-telegram-bot.mjs
```

4. Open your bot in Telegram and send your shared passcode once to link your Telegram account.
