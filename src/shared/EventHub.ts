// This file is the same in every monitor bot repository that uses it (GeneralCurveSwapMonitor, scrvUSDbot,
// crvUSD_Monitor, ResupplyMonitor, yieldbasis_monitor, CurveProposalNotify, VoteMonitorCustom).
// Each repository keeps its own copy and depends on none of the others; when you fix something here,
// apply the same fix to the other copies.

import { stateFile } from './BotEnv.js';
import { EvmLogEntry, LogFeed } from './LogFeed.js';
import { logRpcUsage, sleep } from './Rpc.js';

type Handler = (logs: EvmLogEntry[]) => void | Promise<void>;

export interface EventHubOptions {
  /** Shown in log lines. */
  name: string;
  /** The bot's web3 1.x instance; only its ABI coder and address checksum are used. */
  web3: any;
  /**
   * true: a handler that throws fails the block, which is then retried (a few times) before moving on.
   * false: handler errors are logged and the block counts as done.
   */
  retryBlockOnHandlerError?: boolean;
  /** Runs after all handlers of a block (e.g. flushing a per-transaction digest). */
  afterHandlers?: () => void | Promise<void>;
  /** Runs after a block is completely done and remembered. */
  afterBlock?: (blockNumber: number) => void | Promise<void>;
}

// Handlers get this long per block; after that the feed moves on and they finish in the background,
// so one hanging lookup cannot stop the bot from seeing new blocks.
const HANDLER_TIMEOUT_MS = 90_000;
const STATUS_EVERY_MS = 5 * 60_000;

/**
 * The bots' block listener: handlers register themselves and pick their contract's events out of each block
 * with fetchEventsRealTime(). The addresses they ask for are what the node is queried for.
 */
export function createEventHub(options: EventHubOptions) {
  const { web3 } = options;
  const handlers: Handler[] = [];
  let blocksSeen = 0;
  let blocksWithLogs = 0;
  let lastLogsAt = 0;

  const runHandlers = async (blockNumber: number, logs: EvmLogEntry[]) => {
    if (logs.length > 0) {
      console.log(`Number of logs for block ${blockNumber}: ${logs.length}`);
      blocksWithLogs++;
      lastLogsAt = Date.now();
    }
    const work = (async () => {
      const results = await Promise.allSettled(handlers.map(async (handler) => handler(logs)));
      if (options.afterHandlers) await options.afterHandlers();
      const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      for (const failure of failed) console.error(`[${options.name}] handler failed in block ${blockNumber}:`, failure.reason);
      if (failed.length > 0 && options.retryBlockOnHandlerError) throw failed[0].reason;
    })();
    work.catch(() => {}); // reported through the race below, or after the timeout via the log lines above
    const timedOut = await Promise.race([work.then(() => false), sleep(HANDLER_TIMEOUT_MS).then(() => true)]);
    if (timedOut) console.warn(`[${options.name}] handlers still busy with block ${blockNumber} after ${HANDLER_TIMEOUT_MS / 1000}s, moving on.`);
  };

  const feed = new LogFeed({
    name: options.name,
    cursorFile: stateFile('cursor.json'),
    toChecksumAddress: (address) => web3.utils.toChecksumAddress(address),
    maxCatchUpBlocks: Number(process.env.MAX_CATCH_UP_BLOCKS) || 100,
    onBlock: runHandlers,
    afterBlock: async (blockNumber) => {
      blocksSeen++;
      if (options.afterBlock) await options.afterBlock(blockNumber);
    },
  });

  function registerHandler(handler: Handler): void {
    handlers.push(handler);
  }

  /**
   * Starts following the chain. Pass the promise of the boot work that registers the handlers: the feed starts
   * when it settles (or after `atLatestMs`, should it hang), so blocks arriving during boot are not handed to
   * a half-registered set of handlers. They are not lost either: the feed resumes after the last block the
   * previous process finished.
   */
  function startListeningToAllEvents(ready?: Promise<unknown>, atLatestMs = 120_000): void {
    const begin = async () => {
      // Every handler names its contracts once (with an empty block), so that the first request after a
      // restart already asks for all of them and missed blocks are caught up in a single range request.
      await Promise.allSettled(handlers.map(async (handler) => handler([])));
      feed.start();
    };
    if (!ready) begin();
    else Promise.race([ready.catch(() => {}), sleep(atLatestMs)]).then(begin);

    setInterval(() => {
      console.log(
        `[${options.name}] ${blocksSeen} blocks followed, ${blocksWithLogs} with events of the watched contracts, ` +
          `${feed.skippedByBloom} node requests avoided via the block header filter.`
      );
      logRpcUsage();
    }, STATUS_EVERY_MS).unref();

    // On a stop signal: finish the block in progress and give messages a moment to go out.
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await Promise.race([feed.stop(), sleep(6000)]);
      if (Date.now() - lastLogsAt < 20_000) await sleep(4000);
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }

  /** Runs the handlers for one block out of sequence (gap backfill, or replaying a block by hand). */
  async function getLogsForBlock(blockNumber: number): Promise<boolean> {
    await feed.processBlock(blockNumber);
    return true;
  }

  const signatureOf = new WeakMap<object, string>();

  async function fetchEventsRealTime(evmEventLogs: EvmLogEntry[], contractAddress: string, abi: any[], eventName: string) {
    feed.watch(contractAddress);

    let eventAbis: any[];
    if (eventName === 'AllEvents') {
      eventAbis = abi.filter((item) => item.type === 'event');
    } else {
      const eventAbi = abi.find((item) => item.type === 'event' && item.name === eventName);
      if (!eventAbi) {
        throw new Error(`Event ${eventName} not found in ABI`);
      }
      eventAbis = [eventAbi];
    }

    if (evmEventLogs.length === 0) return [];
    const address = contractAddress.toLowerCase();
    const ownLogs = evmEventLogs.filter((log) => log.address.toLowerCase() === address);
    if (ownLogs.length === 0) return [];
    let allFormattedEvents: any[] = [];

    for (const eventAbi of eventAbis) {
      let eventSignature = signatureOf.get(eventAbi);
      if (!eventSignature) {
        eventSignature = web3.eth.abi.encodeEventSignature(eventAbi) as string;
        signatureOf.set(eventAbi, eventSignature);
      }

      const filteredLogs = ownLogs.filter((log) => log.topics[0] === eventSignature);

      const formattedEvents = filteredLogs.map((log) => {
        const decoded = web3.eth.abi.decodeLog(eventAbi.inputs!, log.data, log.topics.slice(1));

        const returnValues = Object.entries(decoded)
          .filter(([key]) => isNaN(Number(key)) && key !== '__length__')
          .reduce((obj, [key, value]) => ({ ...obj, [key]: value }), {});

        return {
          address: log.address,
          event: eventAbi.name,
          returnValues,
          blockNumber: log.blockNumber,
          transactionHash: log.transactionHash,
          transactionIndex: log.transactionIndex,
          blockHash: log.blockHash,
          logIndex: log.logIndex,
          removed: log.removed,
        };
      });

      allFormattedEvents = allFormattedEvents.concat(formattedEvents);
    }

    return allFormattedEvents;
  }

  return { registerHandler, startListeningToAllEvents, getLogsForBlock, fetchEventsRealTime, feed };
}
