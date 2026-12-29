import { readJsonFile, stateFile, writeJsonFile } from '../../shared/index.js';

export function getTokenURL(tokenAddress: string): string {
  return 'https://etherscan.io/token/' + tokenAddress;
}

export function getBlockUrlEtherscan(blockNumber: number): string {
  return 'https://etherscan.io/block/' + blockNumber;
}

export function getBlockLinkEtherscan(blockNumber: number): string {
  const url = getBlockUrlEtherscan(blockNumber);
  const link = hyperlink(url, blockNumber.toString());
  return link;
}

export function getAddressURL(address: string) {
  return 'https://etherscan.io/address/' + address;
}

export function getTxHashURLfromEtherscan(txHash: string) {
  return 'https://etherscan.io/tx/' + txHash;
}

export function getTxHashURLfromEigenPhi(txHash: string) {
  return 'https://eigenphi.io/mev/eigentx/' + txHash;
}

export function formatForPrint(someNumber: any) {
  if (typeof someNumber === 'string' && someNumber.includes(',')) return someNumber;
  if (someNumber > 100) {
    someNumber = Number(Number(someNumber).toFixed(0)).toLocaleString();
  } else {
    someNumber = Number(Number(someNumber).toFixed(2)).toLocaleString();
  }
  return someNumber;
}

export function hyperlink(link: string, name: string): string {
  return "<a href='" + link + "/'> " + name + '</a>';
}

// ---------------------------------------------------------------------------------------------------------------
// ENS names
//
// What a lookup returns is unchanged (reverse record, verified by resolving the name forward again). What changed
// is how often the node is asked:
//  - `ethers` is only loaded when the first name has to be looked up, and one provider is shared by all lookups
//    (it used to be a new provider, with its own chain-id detection, for every single address);
//  - an address that was looked up a moment ago (same transaction, same block, same user acting again) is
//    answered from memory, and across restarts from state/ens.json.
//
// An ENS name is not an immutable fact, so an answer is only reused for ENS_CACHE_TTL_MS = one hour. Why one hour:
// over six weeks of this bot's postable events (about 13 name lookups a day), 55% of the lookups asked for an
// address that had already been looked up within the hour before; six hours would add one more percent, so a
// longer life buys nothing. The file is what carries that hour across restarts. The cost side: a
// primary name set, changed or removed within the last hour may still show in its previous form (the name is
// only the text of a link, which always points to the right address). Setting the constant to 0 turns reuse off.
// Failed lookups are never remembered. A missing or damaged file just means every address is looked up again.
// ---------------------------------------------------------------------------------------------------------------
const ENS_CACHE_TTL_MS = 60 * 60 * 1000;
const ENS_CACHE_MAX_ENTRIES = 2000;
const ENS_CACHE_VERSION = 1;

type EnsEntry = { name: string | null; at: number };
type EnsLookup = { ok: boolean; name: string | null };

let ensCache: Map<string, EnsEntry> | null = null;
const ensLookupsInFlight = new Map<string, Promise<EnsLookup>>();

function isFreshEnsEntry(entry: EnsEntry, now: number): boolean {
  // An entry stamped in the future (clock change) is not trusted.
  return entry.at <= now && now - entry.at <= ENS_CACHE_TTL_MS;
}

function getEnsCache(): Map<string, EnsEntry> {
  if (ensCache) return ensCache;
  const cache = new Map<string, EnsEntry>();
  try {
    const stored = readJsonFile<any>(stateFile('ens.json'), null);
    const now = Date.now();
    if (stored && stored.version === ENS_CACHE_VERSION && stored.names && typeof stored.names === 'object') {
      for (const [address, entry] of Object.entries<any>(stored.names)) {
        if (!entry || typeof entry !== 'object' || typeof entry.at !== 'number') continue;
        if (!(entry.name === null || (typeof entry.name === 'string' && entry.name.length > 0))) continue;
        const usable = { name: entry.name as string | null, at: entry.at as number };
        if (isFreshEnsEntry(usable, now)) cache.set(address.toLowerCase(), usable);
      }
    }
  } catch (err) {
    console.log('ENS cache unreadable, starting empty:', err);
  }
  ensCache = cache;
  return cache;
}

function rememberEnsName(address: string, name: string | null): void {
  try {
    const cache = getEnsCache();
    const now = Date.now();
    cache.set(address.toLowerCase(), { name, at: now });
    for (const [key, entry] of cache) {
      if (!isFreshEnsEntry(entry, now)) cache.delete(key);
    }
    while (cache.size > ENS_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    writeJsonFile(stateFile('ens.json'), { version: ENS_CACHE_VERSION, names: Object.fromEntries(cache) });
  } catch (err) {
    // The cache is only a shortcut: without it the address is looked up again next time.
    console.log('ENS cache could not be written:', err);
  }
}

type Ethers = typeof import('ethers');
let ethersLoading: Promise<Ethers> | null = null;
let ensProvider: import('ethers').JsonRpcProvider | null = null;

async function getEnsTools(): Promise<{ ethers: Ethers['ethers']; provider: import('ethers').JsonRpcProvider }> {
  if (!ethersLoading) {
    const loading = import('ethers');
    ethersLoading = loading;
    loading.catch(() => {
      if (ethersLoading === loading) ethersLoading = null;
    });
  }
  const { ethers } = await ethersLoading;
  if (!ensProvider) {
    // The network is fixed (this bot only knows mainnet contracts), so the provider does not have to ask the
    // node for its chain id before every lookup.
    ensProvider = new ethers.JsonRpcProvider(process.env.WEB3_HTTP_MAINNET, 'mainnet', { staticNetwork: true });
  }
  return { ethers, provider: ensProvider };
}

async function lookUpEnsName(address: string): Promise<EnsLookup> {
  try {
    const { ethers, provider } = await getEnsTools();

    // Validate the input address
    if (!ethers.isAddress(address)) {
      throw new Error('Invalid Ethereum address.');
    }

    // Resolve the ENS name for the given address
    const ensName = await provider.lookupAddress(address);

    let name: string | null = null; // no ENS name is associated with the address
    if (ensName) {
      // Verify reverse resolution (optional but recommended)
      const resolvedAddress = await provider.resolveName(ensName);
      if (resolvedAddress && resolvedAddress.toLowerCase() === address.toLowerCase()) {
        name = ensName;
      }
    }

    rememberEnsName(address, name);
    return { ok: true, name };
  } catch (error) {
    console.error(`Error resolving ENS name for address ${address}:`, error);
    return { ok: false, name: null };
  }
}

export async function resolveEnsName(address: string): Promise<string | null> {
  const key = String(address).toLowerCase();

  const cached = getEnsCache().get(key);
  if (cached && isFreshEnsEntry(cached, Date.now())) return cached.name;

  // Several events of one block often name the same address: they share one lookup. If that lookup failed,
  // each of them still makes its own attempt, as it always did.
  const running = ensLookupsInFlight.get(key);
  if (running) {
    const shared = await running;
    if (shared.ok) return shared.name;
  }

  const lookup = lookUpEnsName(address);
  ensLookupsInFlight.set(key, lookup);
  const settled = () => {
    if (ensLookupsInFlight.get(key) === lookup) ensLookupsInFlight.delete(key);
  };
  lookup.then(settled, settled);
  return (await lookup).name;
}

const LABELS: Record<string, string> = {
  '0x3451B6b219478037a1AC572706627FC2BDa1e812': '1Inch',
  '0xB28Ca7e465C452cE4252598e0Bc96Aeba553CF82': 'Odos Router',
  '0x9008D19f58AAbD9eD0D60971565AA8510560ab41': 'Cow Swap',
  '0x45312ea0eFf7E09C83CBE249fa1d7598c4C8cd4e': 'Curve Router v1.2',
  '0x12341234B35c8a48908c716266db79CAeA0100E8': 'Yearn PermaStaker',
  '0xCCCCCccc94bFeCDd365b4Ee6B86108fC91848901': 'Convex PermaStaker',
};
const LABEL_BY_LOWERCASE_ADDRESS = new Map(
  Object.entries(LABELS).map(([address, label]) => [address.toLowerCase(), label])
);

export async function shortenAddress(address: string): Promise<string> {
  const addressLower = address.toLowerCase();

  // A labelled address is always shown by its label, whatever its ENS name, so it needs no lookup.
  const label = LABEL_BY_LOWERCASE_ADDRESS.get(addressLower);
  if (label !== undefined) return label;

  const ensName = await resolveEnsName(address);
  if (ensName) {
    return ensName.length > 20 ? ensName.slice(0, 18) + '...' : ensName;
  }
  return address.slice(0, 7) + '..' + address.slice(-2);
}

export async function shortenTxHash(address: string): Promise<string> {
  return address.slice(0, 7) + '..' + address.slice(-2);
}
