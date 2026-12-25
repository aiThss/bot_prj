export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function getAdminChatIds(env) {
  return [...new Set(
    [env.ADMIN_CHAT_ID, env.ADMIN_CHAT_IDS]
      .filter(Boolean)
      .join(',')
      .split(/[,;\s]+/)
      .map((value) => value.trim())
      .filter((value) => /^-?\d+$/.test(value))
  )];
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function telegramApi(env, method, payload = {}, timeoutMs = 60000) {
  const isFormData = payload instanceof FormData;
  const res = await fetchWithTimeout(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    isFormData
      ? { method: 'POST', body: payload }
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        },
    timeoutMs
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.description || `Telegram API ${method} HTTP ${res.status}`);
  }
  return data.result;
}

export function sendMessage(env, chatId, text, extra = {}) {
  return telegramApi(env, 'sendMessage', { chat_id: chatId, text, ...extra });
}

export function deleteMessage(env, chatId, messageId) {
  return telegramApi(env, 'deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});
}

export function answerCallbackQuery(env, callbackQueryId, text, extra = {}) {
  const payload = { callback_query_id: callbackQueryId, ...extra };
  if (text !== undefined) payload.text = text;
  return telegramApi(env, 'answerCallbackQuery', payload).catch(() => {});
}

export function editMessageText(env, chatId, messageId, text, extra = {}) {
  return telegramApi(env, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...extra
  });
}

export function editMessageReplyMarkup(env, chatId, messageId, replyMarkup) {
  return telegramApi(env, 'editMessageReplyMarkup', {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: replyMarkup
  });
}
