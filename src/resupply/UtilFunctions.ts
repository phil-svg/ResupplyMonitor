import { getContract_ResupplyPair } from '../getters/resupply/ResupplyPair.js';
import { web3Call, web3HttpProvider } from '../web3/Web3Basics.js';
import { allMarketsInfoPromise, extractPairName } from './LoadAllMarkets.js';

type FeeTotals = {
  totalBorrowFees: number;
  totalRedemptionFees: number;
  totalFees: number;
};

type Pair = { resupplyPairAddress: string; resupplyPairName: string };

// ---------------------------------------------------------------------------------------------------------------
// The "Total Claimable Fees" figure in the last line of most messages is the sum of two numbers of every pair,
// read at the current head block. That used to be two calls per pair for every message (44 calls with 22 pairs).
//
// Now: all pairs are read in ONE call through Multicall3 at the same block, and the result is remembered for
// that block number, so further messages written while the head has not moved reuse it.
//
// Nothing about the result changes: same block, same per-pair values, summed in the same order. Whenever the
// combined read does not deliver every single value, the original pair-by-pair reading below runs instead,
// with its retries, its per-pair error handling and its outcome exactly as before.
// ---------------------------------------------------------------------------------------------------------------

// Multicall3: same address on every chain, not upgradeable, on mainnet since block 14,353,601.
const address_Multicall3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const abi_Multicall3 = [
  {
    inputs: [
      { internalType: 'bool', name: 'requireSuccess', type: 'bool' },
      {
        components: [
          { internalType: 'address', name: 'target', type: 'address' },
          { internalType: 'bytes', name: 'callData', type: 'bytes' },
        ],
        internalType: 'struct Multicall3.Call[]',
        name: 'calls',
        type: 'tuple[]',
      },
    ],
    name: 'tryAggregate',
    outputs: [
      {
        components: [
          { internalType: 'bool', name: 'success', type: 'bool' },
          { internalType: 'bytes', name: 'returnData', type: 'bytes' },
        ],
        internalType: 'struct Multicall3.Result[]',
        name: 'returnData',
        type: 'tuple[]',
      },
    ],
    stateMutability: 'payable',
    type: 'function',
  },
];

let multicall: any;
let selector_claimableFees: string | undefined;
let selector_claimableOtherFees: string | undefined;

/** One uint256 out of a Multicall3 result entry, as the decimal string web3 returns for a direct call. */
function uintAnswer(answer: any): string | null {
  if (!answer || answer.success !== true) return null;
  const data = answer.returnData;
  if (typeof data !== 'string' || data.length !== 66) return null;
  const value = web3HttpProvider.eth.abi.decodeParameter('uint256', data) as unknown;
  return typeof value === 'string' && /^\d+$/.test(value) ? value : null;
}

/** All pairs in one call. Returns null unless every single value arrived; the caller then reads pair by pair. */
async function readFeesInOneCall(pairs: Pair[], blockNumber: number): Promise<FeeTotals | null> {
  try {
    if (!multicall) multicall = new web3HttpProvider.eth.Contract(abi_Multicall3 as any, address_Multicall3);
    if (!selector_claimableFees) {
      selector_claimableFees = web3HttpProvider.eth.abi.encodeFunctionSignature('claimableFees()');
      selector_claimableOtherFees = web3HttpProvider.eth.abi.encodeFunctionSignature('claimableOtherFees()');
    }

    const calls: [string, string][] = [];
    for (const pair of pairs) {
      calls.push([pair.resupplyPairAddress, selector_claimableFees!]);
      calls.push([pair.resupplyPairAddress, selector_claimableOtherFees!]);
    }

    const answers = await web3Call(multicall, 'tryAggregate', [false, calls], blockNumber);
    if (!answers || answers.length !== calls.length) return null;

    let totalBorrowFees = 0;
    let totalRedemptionFees = 0;
    for (let i = 0; i < pairs.length; i++) {
      const borrowFees = uintAnswer(answers[2 * i]);
      const redemptionFees = uintAnswer(answers[2 * i + 1]);
      if (borrowFees === null || redemptionFees === null) return null;
      // Same arithmetic, in the same order, as the pair-by-pair reading.
      totalBorrowFees += Number(borrowFees) / 1e18;
      totalRedemptionFees += Number(redemptionFees) / 1e18;
    }

    return { totalBorrowFees, totalRedemptionFees, totalFees: totalBorrowFees + totalRedemptionFees };
  } catch (error) {
    return null;
  }
}

/** The original reading: two calls per pair, one pair after the other. */
async function readFeesPairByPair(pairs: Pair[], blockNumber: number): Promise<FeeTotals> {
  let totalBorrowFees = 0;
  let totalRedemptionFees = 0;

  for (const pair of pairs) {
    try {
      const contract = getContract_ResupplyPair(pair.resupplyPairAddress);
      const claimableBorrowFees = (await web3Call(contract, 'claimableFees', [], blockNumber)) / 1e18;
      const claimableRedemptionFees = (await web3Call(contract, 'claimableOtherFees', [], blockNumber)) / 1e18;

      totalBorrowFees += claimableBorrowFees;
      totalRedemptionFees += claimableRedemptionFees;
    } catch (error) {
      console.error(`Error getting fees for ${extractPairName(pair.resupplyPairName)}:`, error);
    }
  }

  const totalFees = totalBorrowFees + totalRedemptionFees;

  return {
    totalBorrowFees,
    totalRedemptionFees,
    totalFees,
  };
}

async function readFees(pairs: Pair[], blockNumber: number): Promise<FeeTotals> {
  if (pairs.length === 0) return { totalBorrowFees: 0, totalRedemptionFees: 0, totalFees: 0 };
  return (await readFeesInOneCall(pairs, blockNumber)) ?? (await readFeesPairByPair(pairs, blockNumber));
}

// The totals of the most recent head block. Only a complete result is kept; a reading that failed (it shows up
// as NaN, which keeps the message from being sent) is never reused, so the next message reads again as before.
let lastFees: { blockNumber: number; totals: Promise<FeeTotals> } | null = null;

export async function getTotalFeesOngoingEpoch(): Promise<FeeTotals> {
  const allMarketsInfo = await allMarketsInfoPromise;
  const blockNumber = await web3HttpProvider.eth.getBlockNumber();

  if (!allMarketsInfo) return { totalBorrowFees: 0, totalRedemptionFees: 0, totalFees: 0 };

  const known = lastFees;
  if (known && known.blockNumber === blockNumber) {
    const totals = await known.totals.catch(() => null);
    if (totals && Number.isFinite(totals.totalFees)) return totals;
  }

  const entry = { blockNumber, totals: readFees(allMarketsInfo, blockNumber) };
  lastFees = entry;
  const forget = () => {
    if (lastFees === entry) lastFees = null;
  };
  entry.totals.then((totals) => {
    if (!Number.isFinite(totals.totalFees)) forget();
  }, forget);
  return entry.totals;
}
