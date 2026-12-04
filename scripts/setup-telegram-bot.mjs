#!/usr/bin/env node
/**
 * Configures secrets and registers the Telegram webhook + native menu commands
 * for the `shopping-list-telegram` Supabase Edge Function.
 *
 * Usage:
 *   TELEGRAM_BOT_TOKEN="123456:ABC..." GEMINI_API_KEY="AIza..." node scripts/setup-telegram-bot.mjs
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const PROJECT_REF = process.env.SUPABASE_PROJECT_REF || "lztyljzjwsylgbmirevy";
const FUNCTION_URL = `https://${PROJECT_REF}.supabase.co/functions/v1/shopping-list-telegram`;

const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const geminiKey = (process.env.GEMINI_API_KEY || "").trim();

if (!botToken || !geminiKey) {
  console.error(
    "Usage:\n  TELEGRAM_BOT_TOKEN=\"...\" GEMINI_API_KEY=\"...\" node scripts/setup-telegram-bot.mjs"
  );
  process.exit(1);
}

async function main() {
  console.log("1. Verifying Telegram Bot Token...");
  const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`);
  const meJson = await meRes.json();
  if (!meRes.ok || !meJson.ok) {
    throw new Error(`Invalid TELEGRAM_BOT_TOKEN: ${JSON.stringify(meJson)}`);
  }
  const botUsername = meJson.result.username;
  console.log(`   ✓ Verified Telegram bot: @${botUsername}`);

  console.log("2. Verifying GEMINI_API_KEY...");
  const modelsRes = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=5", {
    headers: { "x-goog-api-key": geminiKey }
  });
  if (!modelsRes.ok) {
    const errText = await modelsRes.text();
    throw new Error(`Invalid GEMINI_API_KEY (${modelsRes.status}): ${errText}`);
  }
  console.log("   ✓ Verified Gemini API key");

  const webhookSecret = randomBytes(24).toString("hex");

  console.log(`3. Storing secrets on Supabase project (${PROJECT_REF})...`);
  execFileSync(
    "supabase",
    [
      "secrets",
      "set",
      "--project-ref",
      PROJECT_REF,
      `TELEGRAM_BOT_TOKEN=${botToken}`,
      `GEMINI_API_KEY=${geminiKey}`,
      `TELEGRAM_WEBHOOK_SECRET=${webhookSecret}`
    ],
    { stdio: "inherit" }
  );

  console.log("4. Registering Telegram webhook & bot menu commands...");
  const whRes = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: FUNCTION_URL,
      secret_token: webhookSecret,
      allowed_updates: ["message"],
      drop_pending_updates: true
    })
  });
  const whJson = await whRes.json();
  if (!whRes.ok || !whJson.ok) {
    throw new Error(`Failed to set Telegram webhook: ${JSON.stringify(whJson)}`);
  }

  await fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      commands: [
        { command: "list", description: "Show current shopping list" },
        { command: "help", description: "How to use voice & text commands" },
        { command: "lock", description: "Unlink this Telegram account" }
      ]
    })
  });

  console.log(`\n✅ All set! Open https://t.me/${botUsername} in Telegram and send your shared passcode once to start.`);
}

main().catch((err) => {
  console.error("\n❌ Setup failed:", err.message || err);
  process.exit(1);
});
