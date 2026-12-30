import TelegramBot from 'node-telegram-bot-api';
import { botEnv, sendTelegramMessage, telegramPolling } from '../shared/index.js';
import dotenv from 'dotenv';
import fs from 'fs';
import { EventEmitter } from 'events';
dotenv.config({ path: '../.env' });

let sentMessages: Record<string, boolean> = {};
export function send(bot: any, message: string, groupID: number) {
  const key = `${groupID}:${message}`;

  if (sentMessages[key]) {
    // console.log("This message has already been sent to this group in the past 30 seconds.");
    return;
  }

  if (!message) return;

  if (message.includes('undefined') || message.includes('NaN')) {
    console.log('Error: Invalid message content:', message);
    return;
  }

  // Test hook: with TELEGRAM_DRY_RUN_FILE set, the message is appended to that file as one JSON line
  // ({text, options}) instead of being sent to Telegram. Used to compare two builds on replayed blocks.
  const options = { parse_mode: 'HTML', disable_web_page_preview: 'true' };
  if (process.env.TELEGRAM_DRY_RUN_FILE) {
    fs.appendFileSync(process.env.TELEGRAM_DRY_RUN_FILE, JSON.stringify({ text: message, options }) + '\n');
  } else {
    sendTelegramMessage(bot, groupID, message, options).catch((err) => console.error('telegram send failed:', err?.message ?? err));
  }

  if (!message.startsWith('last seen')) {
    // Track the message as sent
    sentMessages[key] = true;

    // Delete the message from tracking after 30 seconds
    setTimeout(() => {
      delete sentMessages[key];
    }, 30000); // 30000 ms = 30 seconds
  }
}

export async function telegramBotMain(env: string, eventEmitter: EventEmitter) {
  eventEmitter.on('newMessage', (message: string) => {
    if (groupID) {
      send(bot, message, parseInt(groupID));
    }
  });

  let telegramGroupToken: string | undefined;
  let groupID: string | undefined;

  if (env == 'prod') {
    telegramGroupToken = process.env.TELEGRAM_RESUPPLY_PROD_KEY!;
    groupID = process.env.TELEGRAM_PROD_GROUP_ID!;
  }
  if (env == 'test') {
    telegramGroupToken = process.env.TELEGRAM_RESUPPLY_TEST_KEY!;
    groupID = process.env.TELEGRAM_TEST_GROUP_ID!;
  }

  const bot = new TelegramBot(telegramGroupToken!, { polling: telegramPolling() });

  bot.on('message', async (msg: any) => {
    if (msg && msg.text && msg.text.toLowerCase() === 'bot u with us') {
      await new Promise((resolve) => setTimeout(resolve, 950));
      sendTelegramMessage(bot, msg.chat.id, 'with you').catch((err) => console.error('telegram send failed:', err?.message ?? err));
    }
  });
}
