// Supabase Edge Function: shopping-list-telegram
// Multimodal AI Agent (Text + Voice Notes) for managing the shared Shopping List via Telegram.
// Deployed with `--no-verify-jwt`; authenticates Telegram via `X-Telegram-Bot-Api-Secret-Token`
// and authorizes Telegram users once via the shared Shopping List passcode.

const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB safety cap for voice/audio notes
const PER_CALL_TIMEOUT_MS = 12000;
const DEFAULT_GEMINI_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash"
];

interface ShoppingItem {
  id: string;
  name: string;
  purchased: boolean;
  created_at?: string;
}

interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
}

interface TelegramVoiceOrAudio {
  file_id: string;
  mime_type?: string;
  file_size?: number;
  duration?: number;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  voice?: TelegramVoiceOrAudio;
  audio?: TelegramVoiceOrAudio;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...sub));
  }
  return btoa(chunks.join(""));
}

function formatListText(items: ShoppingItem[]): string {
  if (items.length === 0) {
    return "🛒 Your shopping list is empty.";
  }

  const toBuy = items.filter((item) => !item.purchased);
  const purchased = items.filter((item) => item.purchased);
  const lines: string[] = [];

  if (toBuy.length > 0) {
    lines.push(`🛒 To buy (${toBuy.length}):`);
    for (const item of toBuy) {
      lines.push(`⬜ ${item.name}`);
    }
  } else {
    lines.push("🎉 Everything on your list is purchased!");
  }

  if (purchased.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`✅ Purchased (${purchased.length}):`);
    for (const item of purchased) {
      lines.push(`☑️ ${item.name}`);
    }
  }

  return lines.join("\n");
}

async function callDbRpc<T>(
  supabaseUrl: string,
  serviceRoleKey: string,
  fnName: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(params)
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`RPC ${fnName} failed (${res.status}): ${text}`);
  }
  return text ? (JSON.parse(text) as T) : (null as T);
}

async function telegramApi(
  botToken: string,
  method: string,
  body: Record<string, unknown>
): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json().catch(() => null);
}

async function sendTelegramMessage(
  botToken: string,
  chatId: number,
  text: string
): Promise<void> {
  const trimmed = text.length > 4000 ? `${text.slice(0, 3997)}...` : text;
  await telegramApi(botToken, "sendMessage", {
    chat_id: chatId,
    text: trimmed
  });
}

async function downloadTelegramAudio(
  botToken: string,
  media: TelegramVoiceOrAudio
): Promise<{ base64: string; mimeType: string }> {
  if (media.file_size && media.file_size > MAX_AUDIO_BYTES) {
    throw new Error("Audio file is too large (max 15 MB).");
  }

  const fileMetaRes = await fetch(
    `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(media.file_id)}`
  );
  const fileMeta = await fileMetaRes.json();
  const filePath: string | undefined = fileMeta?.result?.file_path;
  if (!fileMeta?.ok || !filePath) {
    throw new Error("Could not retrieve audio file path from Telegram.");
  }

  const fileRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`);
  if (!fileRes.ok) {
    throw new Error(`Failed to download audio from Telegram (${fileRes.status}).`);
  }

  const arrayBuffer = await fileRes.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_AUDIO_BYTES) {
    throw new Error("Audio file is too large (max 15 MB).");
  }

  const base64 = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
  const rawMime = media.mime_type || "audio/ogg";
  const mimeType = rawMime.split(";")[0].trim() || "audio/ogg";
  return { base64, mimeType };
}

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "get_shopping_list",
        description:
          "Fetch the latest items on the shared shopping list, including each item's UUID, exact name, and purchased status.",
        parameters: {
          type: "OBJECT",
          properties: {}
        }
      },
      {
        name: "add_items",
        description:
          "Add one or more items to the shopping list (unchecked / to-buy). Preserve the exact language and spelling of each item name as requested by the user.",
        parameters: {
          type: "OBJECT",
          properties: {
            names: {
              type: "ARRAY",
              description: "Item names to add, trimmed of extra whitespace.",
              items: { type: "STRING" }
            }
          },
          required: ["names"]
        }
      },
      {
        name: "set_items_purchased",
        description:
          "Mark one or more existing items as purchased (purchased=true) or move them back to the to-buy list (purchased=false) using their exact UUIDs.",
        parameters: {
          type: "OBJECT",
          properties: {
            ids: {
              type: "ARRAY",
              description: "UUIDs of the items to update.",
              items: { type: "STRING" }
            },
            purchased: {
              type: "BOOLEAN",
              description: "true to mark as purchased, false to move back to to-buy."
            }
          },
          required: ["ids", "purchased"]
        }
      },
      {
        name: "delete_items",
        description: "Delete one or more items permanently from the shopping list using their exact UUIDs.",
        parameters: {
          type: "OBJECT",
          properties: {
            ids: {
              type: "ARRAY",
              description: "UUIDs of the items to delete.",
              items: { type: "STRING" }
            }
          },
          required: ["ids"]
        }
      }
    ]
  }
];

const RETRYABLE_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

async function callGeminiGenerateContent(
  apiKey: string,
  models: string[],
  requestBody: Record<string, unknown>
): Promise<{ data: Record<string, unknown>; usedModel: string }> {
  let lastError = "Unknown Gemini error";

  for (const model of models) {
    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json"
          },
          signal: AbortSignal.timeout(PER_CALL_TIMEOUT_MS),
          body: JSON.stringify(requestBody)
        }
      );
    } catch (fetchErr) {
      lastError = `Model ${model} timed out or failed: ${
        fetchErr instanceof Error ? fetchErr.message : String(fetchErr)
      }`;
      continue;
    }

    const text = await res.text();
    if (res.ok) {
      return {
        data: JSON.parse(text) as Record<string, unknown>,
        usedModel: model
      };
    }

    lastError = `Model ${model} returned ${res.status}: ${text}`;
    if (!RETRYABLE_STATUSES.has(res.status)) {
      break;
    }
  }

  throw new Error(lastError);
}

async function runShoppingListAgent(opts: {
  geminiApiKey: string;
  preferredModel?: string;
  supabaseUrl: string;
  serviceRoleKey: string;
  userText?: string;
  audio?: { base64: string; mimeType: string };
  userFirstName?: string;
}): Promise<string> {
  const {
    geminiApiKey,
    preferredModel,
    supabaseUrl,
    serviceRoleKey,
    userText,
    audio,
    userFirstName
  } = opts;

  const models = preferredModel
    ? [preferredModel, ...DEFAULT_GEMINI_MODELS.filter((m) => m !== preferredModel)]
    : DEFAULT_GEMINI_MODELS;

  const initialItems =
    (await callDbRpc<ShoppingItem[]>(
      supabaseUrl,
      serviceRoleKey,
      "shopping_list_tg_list_items"
    )) ?? [];

  const systemInstruction = {
    parts: [
      {
        text: [
          "You are a fast, friendly, accurate Shopping List AI agent inside Telegram, connected directly to the user's live shared PostgreSQL shopping list.",
          userFirstName ? `The user's first name is ${userFirstName}.` : "",
          "",
          "Rules:",
          "1. Reply in the SAME language the user spoke or wrote in (e.g., Italian if they spoke/wrote in Italian, English if they spoke/wrote in English).",
          "2. When adding items, preserve the item names in the exact language and natural spelling requested by the user (do not translate item names unless explicitly asked). Avoid adding duplicate unchecked items that are already on the to-buy list unless the user asks for another one.",
          "3. Use the provided tools (`add_items`, `set_items_purchased`, `delete_items`, `get_shopping_list`) whenever the user wants to add, check/mark as bought, uncheck, or remove items. Match spoken or typed item names smartly to the existing items' UUIDs below.",
          "4. If the input is a voice message, carefully listen to every item or action mentioned (even multiple requests in one sentence) and execute all of them.",
          "5. Format your reply as clean PLAIN TEXT (no Markdown asterisks `**` or HTML tags) using crisp icons like 🛒, ⬜, ✅, 🗑️. Briefly confirm what you changed and show the updated To Buy list so the user can verify at a glance.",
          "",
          "Current shopping list snapshot (JSON with UUIDs):",
          JSON.stringify(initialItems)
        ]
          .filter(Boolean)
          .join("\n")
      }
    ]
  };

  const userParts: Record<string, unknown>[] = [];
  if (audio) {
    userParts.push({
      inlineData: {
        mimeType: audio.mimeType,
        data: audio.base64
      }
    });
  }
  if (userText && userText.trim()) {
    userParts.push({ text: userText.trim() });
  } else if (audio) {
    userParts.push({
      text: "Listen to this voice message from the user and carry out their shopping list request."
    });
  }

  const contents: Record<string, unknown>[] = [
    {
      role: "user",
      parts: userParts
    }
  ];

  let lockedModel: string | null = null;

  for (let step = 0; step < 5; step++) {
    const candidateModels = lockedModel ? [lockedModel, lockedModel] : models;
    const { data, usedModel } = await callGeminiGenerateContent(
      geminiApiKey,
      candidateModels,
      {
        systemInstruction,
        contents,
        tools: GEMINI_TOOLS,
        generationConfig: {
          temperature: 0.2
        }
      }
    );
    lockedModel = usedModel;

    const candidates = (data.candidates as Array<Record<string, unknown>>) || [];
    const firstCandidate = candidates[0];
    const modelContent = firstCandidate?.content as
      | { role?: string; parts?: Array<Record<string, unknown>> }
      | undefined;
    const parts = modelContent?.parts ?? [];

    const functionCalls = parts
      .map(
        (p) =>
          p.functionCall as
            | { id?: string; name: string; args?: Record<string, unknown> }
            | undefined
      )
      .filter(
        (fc): fc is { id?: string; name: string; args?: Record<string, unknown> } =>
          Boolean(fc)
      );

    if (functionCalls.length === 0) {
      const replyText = parts
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("")
        .trim();

      if (replyText) {
        return replyText;
      }

      const current =
        (await callDbRpc<ShoppingItem[]>(
          supabaseUrl,
          serviceRoleKey,
          "shopping_list_tg_list_items"
        )) ?? [];
      return formatListText(current);
    }

    // Preserve modelContent verbatim (retains thoughtSignature for Gemini 2.5/3 thinking models)
    contents.push({
      role: modelContent?.role || "model",
      parts
    });

    const functionResponseParts: Array<Record<string, unknown>> = [];

    for (const call of functionCalls) {
      const args = call.args ?? {};
      let result: unknown;

      try {
        if (call.name === "get_shopping_list") {
          const rows =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_list_items"
            )) ?? [];
          result = { items: rows };
        } else if (call.name === "add_items") {
          const names = Array.isArray(args.names)
            ? args.names.map((n) => String(n)).filter((n) => n.trim().length > 0)
            : [];
          const added =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_add_items",
              { p_names: names }
            )) ?? [];
          const allItems =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_list_items"
            )) ?? [];
          result = { added, current_list: allItems };
        } else if (call.name === "set_items_purchased") {
          const ids = Array.isArray(args.ids) ? args.ids.map((id) => String(id)) : [];
          const purchased = Boolean(args.purchased);
          const updated =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_set_purchased_bulk",
              { p_ids: ids, p_purchased: purchased }
            )) ?? [];
          const allItems =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_list_items"
            )) ?? [];
          result = { updated, current_list: allItems };
        } else if (call.name === "delete_items") {
          const ids = Array.isArray(args.ids) ? args.ids.map((id) => String(id)) : [];
          const deletedCount = await callDbRpc<number>(
            supabaseUrl,
            serviceRoleKey,
            "shopping_list_tg_delete_items_bulk",
            { p_ids: ids }
          );
          const allItems =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_list_items"
            )) ?? [];
          result = { deleted_count: deletedCount, current_list: allItems };
        } else {
          result = { error: `Unknown tool: ${call.name}` };
        }
      } catch (toolError) {
        result = {
          error: toolError instanceof Error ? toolError.message : String(toolError)
        };
      }

      functionResponseParts.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: result as Record<string, unknown>
        }
      });
    }

    contents.push({
      role: "user",
      parts: functionResponseParts
    });
  }

  const finalItems =
    (await callDbRpc<ShoppingItem[]>(
      supabaseUrl,
      serviceRoleKey,
      "shopping_list_tg_list_items"
    )) ?? [];
  return `✅ Updated!\n\n${formatListText(finalItems)}`;
}

function extractPasscodeCandidate(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const commandMatch = trimmed.match(/^\/(?:start|unlock)(?:@\S+)?(?:\s+(.+))?$/i);
  if (commandMatch) {
    return commandMatch[1] ? commandMatch[1].trim() : null;
  }

  if (trimmed.startsWith("/")) {
    return null;
  }

  // Allow pasting the passcode directly when locked
  return trimmed;
}

Deno.serve(async (req: Request) => {
  if (req.method === "GET") {
    return new Response(
      JSON.stringify({ ok: true, service: "shopping-list-telegram" }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "";
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
  const preferredModel = Deno.env.get("GEMINI_MODEL") ?? undefined;
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!webhookSecret || !botToken || !supabaseUrl || !serviceRoleKey) {
    console.error("Missing required environment secrets for shopping-list-telegram.");
    return new Response("Service not configured", { status: 503 });
  }

  const incomingSecret = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!incomingSecret || !timingSafeEqual(incomingSecret, webhookSecret)) {
    return new Response("Unauthorized", { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await req.json()) as TelegramUpdate;
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  const message = update.message;
  const from = message?.from;
  if (!message || !from) {
    return new Response("OK", { status: 200 });
  }

  const chatId = message.chat.id;

  try {
    // Idempotency guard so webhook retries never run duplicate actions
    const claimed = await callDbRpc<boolean>(
      supabaseUrl,
      serviceRoleKey,
      "shopping_list_tg_claim_update",
      { p_update_id: update.update_id }
    );
    if (!claimed) {
      return new Response("OK", { status: 200 });
    }

    const isAuthorized = await callDbRpc<boolean>(
      supabaseUrl,
      serviceRoleKey,
      "shopping_list_tg_is_authorized",
      { p_telegram_user_id: from.id }
    );

    if (!isAuthorized) {
      const candidate = message.text ? extractPasscodeCandidate(message.text) : null;
      if (candidate) {
        const unlocked = await callDbRpc<boolean>(
          supabaseUrl,
          serviceRoleKey,
          "shopping_list_tg_authorize",
          {
            p_telegram_user_id: from.id,
            p_chat_id: chatId,
            p_username: from.username ?? null,
            p_first_name: from.first_name ?? null,
            p_passcode: candidate
          }
        );

        if (unlocked) {
          // Best-effort delete of the passcode message so it doesn't stay in chat history
          await telegramApi(botToken, "deleteMessage", {
            chat_id: chatId,
            message_id: message.message_id
          });

          const currentItems =
            (await callDbRpc<ShoppingItem[]>(
              supabaseUrl,
              serviceRoleKey,
              "shopping_list_tg_list_items"
            )) ?? [];

          await sendTelegramMessage(
            botToken,
            chatId,
            [
              "✅ Shopping List unlocked for your Telegram account!",
              "",
              "You can send text or voice messages in any language (e.g. \"Add milk and eggs\" or \"Ho preso il detersivo piatti\").",
              "Commands: /list · /lock · /help",
              "",
              formatListText(currentItems)
            ].join("\n")
          );
          return new Response("OK", { status: 200 });
        }

        await sendTelegramMessage(
          botToken,
          chatId,
          "❌ Incorrect passcode. Send your shared Shopping List passcode (or /unlock <passcode>) to authorize your Telegram account."
        );
        return new Response("OK", { status: 200 });
      }

      await sendTelegramMessage(
        botToken,
        chatId,
        "🔒 This Shopping List bot is protected.\n\nSend your shared passcode once in this chat (or /unlock <passcode>) to link your Telegram account."
      );
      return new Response("OK", { status: 200 });
    }

    // Handle quick slash commands for authorized users
    const rawText = (message.text ?? "").trim();
    if (/^\/list(?:@\S+)?$/i.test(rawText)) {
      const items =
        (await callDbRpc<ShoppingItem[]>(
          supabaseUrl,
          serviceRoleKey,
          "shopping_list_tg_list_items"
        )) ?? [];
      await sendTelegramMessage(botToken, chatId, formatListText(items));
      return new Response("OK", { status: 200 });
    }

    if (/^\/(?:lock|logout)(?:@\S+)?$/i.test(rawText)) {
      await callDbRpc<boolean>(supabaseUrl, serviceRoleKey, "shopping_list_tg_logout", {
        p_telegram_user_id: from.id
      });
      await sendTelegramMessage(
        botToken,
        chatId,
        "🔒 Your Telegram account has been unlinked. Send the shared passcode anytime to unlock again."
      );
      return new Response("OK", { status: 200 });
    }

    if (/^\/(?:start|help)(?:@\S+)?$/i.test(rawText)) {
      const items =
        (await callDbRpc<ShoppingItem[]>(
          supabaseUrl,
          serviceRoleKey,
          "shopping_list_tg_list_items"
        )) ?? [];
      await sendTelegramMessage(
        botToken,
        chatId,
        [
          "🛒 Shopping List AI Agent",
          "",
          "• Send any text or 🎤 voice message to add, check off, uncheck, or delete items.",
          "• /list — View current shopping list",
          "• /lock — Unlink this Telegram account",
          "",
          formatListText(items)
        ].join("\n")
      );
      return new Response("OK", { status: 200 });
    }

    if (!geminiApiKey) {
      await sendTelegramMessage(
        botToken,
        chatId,
        "⚠️ GEMINI_API_KEY is not configured yet on the Edge Function. Use /list in the meantime."
      );
      return new Response("OK", { status: 200 });
    }

    const media = message.voice ?? message.audio;
    const textContent = message.text ?? message.caption ?? "";

    if (!media && !textContent.trim()) {
      await sendTelegramMessage(
        botToken,
        chatId,
        "Send me a text message or a 🎤 voice note telling me how to update your shopping list, or tap /list."
      );
      return new Response("OK", { status: 200 });
    }

    // Show "typing..." while downloading voice audio / running Gemini agent
    await telegramApi(botToken, "sendChatAction", {
      chat_id: chatId,
      action: "typing"
    });

    const audio = media ? await downloadTelegramAudio(botToken, media) : undefined;

    const agentReply = await runShoppingListAgent({
      geminiApiKey,
      preferredModel,
      supabaseUrl,
      serviceRoleKey,
      userText: textContent,
      audio,
      userFirstName: from.first_name
    });

    await sendTelegramMessage(botToken, chatId, agentReply);
    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("Error handling Telegram update:", error);
    const errMsg = error instanceof Error ? error.message : "Unexpected error";
    await sendTelegramMessage(
      botToken,
      chatId,
      `⚠️ Sorry, I ran into an error processing that request: ${errMsg}`
    ).catch(() => {});
    return new Response("OK", { status: 200 });
  }
});
