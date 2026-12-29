import { EventEmitter } from 'events';
import { botEnv, exitOnFatalError } from './shared/index.js';
import { telegramBotMain } from './telegram/TelegramBot.js';
import { getLogsForBlock, startListeningToAllEvents } from './web3/AllEvents.js';
import { allMarketsInfoPromise } from './resupply/LoadAllMarkets.js';
import { startListeningToAllContracts } from './resupply/plugging/Wrapper.js';
console.clear();

// A failed startup or an unhandled error ends the process (see src/shared/FatalErrors.ts).
exitOnFatalError('ResupplyBot');

// Telegram environment: the test groups unless BOT_ENV=prod is set (see src/shared/BotEnv.ts).
const ENV = botEnv();

const eventEmitter = new EventEmitter();

// runs the app for a specific block, once.
async function histo() {
  const blockNumber = 23467349; //22034863 lunch, 22335666;22337728
  await telegramBotMain(ENV, eventEmitter);
  await startListeningToAllContracts(eventEmitter);
  await getLogsForBlock(blockNumber);
}
// await histo();

async function main() {
  await telegramBotMain(ENV, eventEmitter);
  const boot = startListeningToAllContracts(eventEmitter);
  startListeningToAllEvents(boot); // starts once the handlers are registered
  await boot;
  const allMarketsInfo = await allMarketsInfoPromise;
  console.log('allMarketsInfo', allMarketsInfo);
}
await main();
