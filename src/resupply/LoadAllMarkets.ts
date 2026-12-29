import { readJsonFile, stateFile, writeJsonFile } from '../shared/index.js';
import { getContract_ResupplyPair } from '../getters/resupply/ResupplyPair.js';
import { getContract_ResupplyRegistry } from '../getters/resupply/ResupplyRegistry.js';
import { web3Call, web3HttpProvider } from '../web3/Web3Basics.js';

type MarketInfo = {
  resupplyPairAddress: string;
  resupplyPairName: string;
  writeOffTokenAddress: string;
  collateralAddress: string;
};

// ---------------------------------------------------------------------------------------------------------------
// Disk cache of the per-pair facts (state/markets.json).
//
// The bot is restarted every few minutes on purpose, and each start used to ask every pair for its name,
// write-off token and collateral (3 calls per pair). All three are fixed when a pair is deployed: `collateral`
// and `redemptionWriteOff` are immutables, `name` is set in the constructor and the pair has no setter for it,
// and pairs are plain contracts, not upgradeable proxies. So they are kept without expiry.
//
// The list of pairs itself is NOT cached: the registry is asked on every start, so a newly added pair is picked
// up at the next restart exactly as before, and only that new pair is fetched.
//
// A missing, damaged or outdated file simply means "nothing cached": everything is fetched again.
// ---------------------------------------------------------------------------------------------------------------
const MARKETS_CACHE_VERSION = 1;

type CachedPair = { name: string; writeOffToken: string; collateral: string };
type MarketsCache = { version: number; pairs: Record<string, CachedPair> };

function isUsableEntry(entry: any): entry is CachedPair {
  return (
    !!entry &&
    typeof entry === 'object' &&
    typeof entry.name === 'string' &&
    entry.name.length > 0 &&
    typeof entry.writeOffToken === 'string' &&
    web3HttpProvider.utils.isAddress(entry.writeOffToken) &&
    typeof entry.collateral === 'string' &&
    web3HttpProvider.utils.isAddress(entry.collateral)
  );
}

function readMarketsCache(): Record<string, CachedPair> {
  const pairs: Record<string, CachedPair> = {};
  try {
    const stored = readJsonFile<Partial<MarketsCache> | null>(stateFile('markets.json'), null);
    if (!stored || stored.version !== MARKETS_CACHE_VERSION || !stored.pairs || typeof stored.pairs !== 'object') {
      return pairs;
    }
    for (const [address, entry] of Object.entries(stored.pairs)) {
      if (isUsableEntry(entry)) pairs[address.toLowerCase()] = entry;
    }
  } catch (err) {
    console.log('markets cache unreadable, loading all pairs from the node:', err);
  }
  return pairs;
}

function writeMarketsCache(pairs: Record<string, CachedPair>): void {
  try {
    const cache: MarketsCache = { version: MARKETS_CACHE_VERSION, pairs };
    writeJsonFile(stateFile('markets.json'), cache);
  } catch (err) {
    // The cache is only a shortcut: without it the next start fetches everything again.
    console.log('markets cache could not be written:', err);
  }
}

export const allMarketsInfoPromise = loadMarkets();

/*
Returns all PairAddresses with their resupplyPairNames
*/
async function loadMarkets(): Promise<MarketInfo[] | null> {
  try {
    const registry = getContract_ResupplyRegistry();
    const allPairAddresses: string[] = await web3Call(registry, 'getAllPairAddresses', []);

    const cached = readMarketsCache();
    const fresh: Record<string, CachedPair> = {};
    const rememberFresh = () => {
      if (Object.keys(fresh).length === 0) return;
      // Written only when something new was learned, and only for pairs the registry lists.
      const next: Record<string, CachedPair> = {};
      for (const pairAddress of allPairAddresses) {
        const key = String(pairAddress).toLowerCase();
        const entry = fresh[key] ?? cached[key];
        if (entry) next[key] = entry;
      }
      writeMarketsCache(next);
    };

    const batchSize = 10;
    const results: MarketInfo[] = [];

    for (let i = 0; i < allPairAddresses.length; i += batchSize) {
      const batch = allPairAddresses.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(async (resupplyPairAddress: string) => {
          try {
            const known = cached[String(resupplyPairAddress).toLowerCase()];
            if (known) {
              return {
                resupplyPairAddress,
                resupplyPairName: known.name,
                writeOffTokenAddress: known.writeOffToken,
                collateralAddress: known.collateral,
              };
            }

            const contract = getContract_ResupplyPair(resupplyPairAddress);
            const resupplyPairName = await web3Call(contract, 'name', []);
            const writeOffTokenAddress = await web3Call(contract, 'redemptionWriteOff', []);
            const collateralAddress = await web3Call(contract, 'collateral', []);

            // Only complete, well-formed answers are remembered; a failed call is asked again at the next start.
            const entry = {
              name: resupplyPairName,
              writeOffToken: writeOffTokenAddress,
              collateral: collateralAddress,
            };
            if (isUsableEntry(entry)) fresh[String(resupplyPairAddress).toLowerCase()] = entry;

            return { resupplyPairAddress, resupplyPairName, writeOffTokenAddress, collateralAddress };
          } catch {
            return null;
          }
        })
      );

      if (batchResults.includes(null)) {
        rememberFresh();
        return null;
      }
      results.push(...batchResults.filter((res): res is MarketInfo => res !== null));
    }

    rememberFresh();

    return results;
  } catch {
    return null;
  }
}

export function extractPairName(fullName: string): string {
  const match = fullName.match(/Resupply Pair \((.*?): (.*?)\)/);
  if (match && match[2]) {
    return match[2];
  }
  return fullName;
}
