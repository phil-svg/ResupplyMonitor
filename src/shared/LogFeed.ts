// This file is the same in every monitor bot repository that uses it (GeneralCurveSwapMonitor, scrvUSDbot,
// crvUSD_Monitor, ResupplyMonitor, yieldbasis_monitor, CurveProposalNotify, VoteMonitorCustom).
// Each repository keeps its own copy and depends on none of the others; when you fix something here,
// apply the same fix to the other copies.

import { BlockBloom } from './Bloom.js';
import { BlockHead, startHeadTracker } from './HeadTracker.js';
import { RpcError, rpcRequest, sleep, toHex } from './Rpc.js';
import { readJsonFile, writeJsonFile } from './StateFile.js';

/** A log in the shape web3 1.x returns from getPastLogs (numbers parsed, address checksummed). */
export interface EvmLogEntry {
  address: string;
  topics: string[];
  data: string;
  blockNumber: number;
  transactionHash: string;
  transactionIndex: number;
  blockHash: string;
  logIndex: number;
  removed: boolean;
}

export interface LogFeedOptions {
  /** Shown in log lines. */
  name: string;
  /** Where the last fully processed block is remembered across restarts. */
  cursorFile: string;
  toChecksumAddress: (address: string) => string;
  /** Called once per block, in order, with that block's logs of the watched contracts (often none). */
  onBlock: (blockNumber: number, logs: EvmLogEntry[]) => Promise<void>;
  /** Called after a block is completely handled and the cursor moved past it. */
  afterBlock?: (blockNumber: number) => Promise<void> | void;
  /** After a restart or outage, at most this many missed blocks are replayed; beyond that the feed starts at the head. */
  maxCatchUpBlocks?: number;
  /** HTTP nodes import a block a moment after the head notification; the first request waits this long. */
  settleMs?: number;
  /** A block whose handling keeps failing is given up on after this many attempts, so it cannot stall the bot. */
  maxAttemptsPerBlock?: number;
}

interface RawLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  transactionIndex: string;
  blockHash: string;
  logIndex: string;
  removed?: boolean;
}

/**
 * Delivers the logs of a set of contracts block by block.
 *
 * - It follows the head through one subscription (with an HTTP fallback) instead of guessing with a timer.
 * - It asks the node only for the watched addresses, and not at all when the block header's filter
 *   shows that none of them emitted anything.
 * - It remembers the last processed block on disk, so a restart continues where the previous process stopped.
 *
 * Contracts are added with watch(). An address that is first watched while a block is being handled
 * still gets that block's logs: they are fetched right after and handed to onBlock in a second call.
 */
export class LogFeed {
  private readonly watched = new Set<string>();
  private cursor: number | null = null;
  private queue: Promise<void> = Promise.resolve();
  private started = false;
  private failingBlock = 0;
  private failedAttempts = 0;
  private stopped = false;
  /** Wall-clock time of the last block that was handled completely; watchdogs read this. */
  lastProgressAt = Date.now();
  /** Node requests saved by the header filter since start. */
  skippedByBloom = 0;

  constructor(private readonly options: LogFeedOptions) {}

  watch(address: string): void {
    if (address) this.watched.add(address.toLowerCase());
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    startHeadTracker((head) => {
      if (this.stopped) return;
      const receivedAt = Date.now();
      this.queue = this.queue
        .then(() => this.advanceTo(head, receivedAt))
        .catch((err) => console.error(`[${this.options.name}] failed to process up to block ${head.number}:`, err));
    });
  }

  /**
   * Handles one block outside the normal sequence (backfilling a gap, or replaying a block by hand).
   * The cursor is not touched.
   */
  async processBlock(blockNumber: number): Promise<void> {
    await this.handleBlock(blockNumber, null, undefined);
  }

  private async advanceTo(head: BlockHead, receivedAt: number): Promise<void> {
    const maxCatchUp = this.options.maxCatchUpBlocks ?? 100;
    if (this.cursor === null) {
      const stored = readJsonFile<{ block?: number }>(this.options.cursorFile, {}).block;
      const resumable = typeof stored === 'number' && stored < head.number && head.number - stored <= maxCatchUp;
      this.cursor = resumable ? stored! : head.number - 1;
      if (resumable && head.number - stored! > 1) {
        console.log(`[${this.options.name}] resuming after block ${stored}, ${head.number - stored!} blocks to catch up.`);
      } else if (!resumable && typeof stored === 'number' && stored < head.number) {
        console.warn(`[${this.options.name}] last run stopped at block ${stored}, too far back; starting at ${head.number}.`);
      }
    }
    if (this.stopped || head.number <= this.cursor) return;
    if (head.number - this.cursor > maxCatchUp) {
      console.warn(`[${this.options.name}] ${head.number - this.cursor} blocks behind, skipping ahead to ${head.number}.`);
      this.cursor = head.number - 1;
    }

    const settleFor = receivedAt + (this.options.settleMs ?? 2000) - Date.now();
    if (settleFor > 0) await sleep(settleFor);

    for (let cursor: number = this.cursor; cursor < head.number; cursor = this.cursor) {
      const from: number = cursor + 1;
      // Missed blocks are fetched in one range request; the head block itself is asked for by hash (see fetchLogs).
      const olderFor = new Set(this.watched);
      const older =
        from < head.number
          ? await this.fetchLogs(from, head.number - 1, undefined, [...olderFor], null)
          : new Map<number, EvmLogEntry[]>();

      for (let block: number = from; block <= head.number; block++) {
        if (this.stopped) return;
        const isHead = block === head.number;
        try {
          if (isHead) {
            await this.handleBlock(block, BlockBloom.from(head.logsBloom), head.hash);
          } else {
            await this.handleBlock(block, null, undefined, older.get(block) ?? [], olderFor);
          }
        } catch (err) {
          if (this.failingBlock !== block) {
            this.failingBlock = block;
            this.failedAttempts = 0;
          }
          this.failedAttempts++;
          if (this.failedAttempts < (this.options.maxAttemptsPerBlock ?? 5)) throw err; // retried with the next head
          console.error(`[${this.options.name}] giving up on block ${block} after ${this.failedAttempts} attempts:`, err);
        }
        this.cursor = block;
        this.lastProgressAt = Date.now();
        writeJsonFile(this.options.cursorFile, { block });
        if (this.options.afterBlock) {
          try {
            await this.options.afterBlock(block);
          } catch (err) {
            console.error(`[${this.options.name}] afterBlock failed for ${block}:`, err);
          }
        }
        // Contracts were added while this block was handled: the range fetched above does not cover them,
        // so the remaining missed blocks are fetched again, now for all addresses, in one request.
        if (!isHead && this.watched.size > olderFor.size) break;
      }
    }
  }

  /**
   * Hands one block to onBlock. `known` holds logs that were already fetched for the addresses in `knownFor`;
   * without it the block is fetched here. Addresses that get watched while onBlock runs are fetched afterwards
   * and delivered in a further onBlock call, until no new address appears.
   */
  private async handleBlock(
    block: number,
    bloom: BlockBloom | null,
    hash: string | undefined,
    known?: EvmLogEntry[],
    knownFor?: Set<string>
  ): Promise<void> {
    let covered = knownFor ? new Set(knownFor) : new Set(this.watched);
    let logs = known ?? (await this.fetchLogs(block, block, hash, [...covered], bloom)).get(block) ?? [];
    await this.options.onBlock(block, logs);

    for (let round = 0; round < 20; round++) {
      const added = [...this.watched].filter((address) => !covered.has(address));
      if (added.length === 0) return;
      covered = new Set(this.watched);
      logs = (await this.fetchLogs(block, block, hash, added, bloom)).get(block) ?? [];
      if (logs.length > 0) await this.options.onBlock(block, logs);
    }
  }

  private async fetchLogs(
    from: number,
    to: number,
    hashOfTo: string | undefined,
    addresses: string[],
    bloom: BlockBloom | null
  ): Promise<Map<number, EvmLogEntry[]>> {
    const byBlock = new Map<number, EvmLogEntry[]>();
    if (addresses.length === 0) return byBlock;

    if (bloom && from === to) {
      addresses = addresses.filter((address) => bloom.mayContain(address));
      if (addresses.length === 0) {
        this.skippedByBloom++;
        return byBlock;
      }
    }

    let raw: RawLog[];
    if (from === to && hashOfTo) {
      // Asking by hash makes a node that has not imported the block yet fail loudly instead of answering "no logs".
      raw = await rpcRequest<RawLog[]>('eth_getLogs', [{ blockHash: hashOfTo, address: addresses }], {
        retryRpcErrors: true,
      }).catch((err) => {
        if (!(err instanceof RpcError)) throw err;
        return this.fetchRange(from, to, addresses);
      });
    } else {
      raw = await this.fetchRange(from, to, addresses);
    }

    for (const log of raw) {
      if (log.removed) continue;
      const entry: EvmLogEntry = {
        address: this.options.toChecksumAddress(log.address),
        topics: log.topics,
        data: log.data,
        blockNumber: parseInt(log.blockNumber, 16),
        transactionHash: log.transactionHash,
        transactionIndex: parseInt(log.transactionIndex, 16),
        blockHash: log.blockHash,
        logIndex: parseInt(log.logIndex, 16),
        removed: false,
      };
      if (!byBlock.has(entry.blockNumber)) byBlock.set(entry.blockNumber, []);
      byBlock.get(entry.blockNumber)!.push(entry);
    }
    return byBlock;
  }

  /**
   * Range requests go by block number, and a node that has not imported `to` yet may answer with an incomplete
   * list instead of an error. So the node's own head is checked first; if it is behind, the request fails and
   * is retried with the next head.
   */
  private async fetchRange(from: number, to: number, addresses: string[]): Promise<RawLog[]> {
    const nodeHead = parseInt(await rpcRequest<string>('eth_blockNumber', []), 16);
    if (!(nodeHead >= to)) throw new RpcError(`node is at block ${nodeHead}, block ${to} is not available yet`);
    return rpcRequest<RawLog[]>(
      'eth_getLogs',
      [{ fromBlock: toHex(from), toBlock: toHex(to), address: addresses }],
      { retryRpcErrors: true }
    );
  }

  /** Stops taking new heads and resolves once the block in progress is finished. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.queue;
  }
}
