import { getContract_sreUSD } from '../../../getters/resupply/sreUSD.js';
import { getContract_sreUSDUtility } from '../../../getters/resupply/sreUSDUtility.js';
import { threshold_sreUSD_Deposit, threshold_sreUSD_Withdraw } from '../../../Thresholds.js';
import { web3CallAtBlock } from '../../../web3/Web3Basics.js';
import { getUser, hyperlink_reUSD, hyperlink_sreUSD } from '../Hyperlinks.js';
import { getLastLine } from '../ResupplyGenericFormatting.js';
import { formatForPrint } from '../TelegramFormatting.js';

async function getApr_sreUSD(blockNumber: number): Promise<string> {
  const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;
  const raw = await web3CallAtBlock(getContract_sreUSDUtility(), 'sreusdRates', [], blockNumber);
  const ratePerSec = Number(Array.isArray(raw) ? raw[0] : raw) / 1e18;
  let apr = ratePerSec * SECONDS_PER_YEAR;

  if (!isFinite(apr) || apr < 0) apr = 0;
  return `${(apr * 100).toFixed(2)}%`;
}

async function getTotalAssets_sreUSD(event: any) {
  return await web3CallAtBlock(getContract_sreUSD(), 'storedTotalAssets', [], event.blockNumber);
}

export async function getMessage_sreUSD_Deposit(event: any): Promise<string | null> {
  if (Number(event.returnValues.assets) / 1e18 <= threshold_sreUSD_Deposit) return null;
  const totalAssets = await getTotalAssets_sreUSD(event);
  const apr = await getApr_sreUSD(event.blockNumber);

  const owner = await getUser(event.returnValues.owner);
  const assets = Number(event.returnValues.assets) / 1e18;

  // The caller is only named when it is not the owner, so only then is it looked up.
  const callerNote =
    event.returnValues.caller?.toLowerCase() !== event.returnValues.owner?.toLowerCase()
      ? ` (by ${await getUser(event.returnValues.caller)})`
      : '';

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🚀${owner}${callerNote} deposited ${formatForPrint(assets)}${hyperlink_reUSD()} into${hyperlink_sreUSD()}
sreUSD Total Assets: ${formatForPrint(Number(totalAssets) / 1e18)}${hyperlink_reUSD()} | APR: ${apr}
${lastLine}  
  `;
}

export async function getMessage_sreUSD_Withdraw(event: any): Promise<string | null> {
  if (Number(event.returnValues.assets) / 1e18 <= threshold_sreUSD_Withdraw) return null;
  const totalAssets = await getTotalAssets_sreUSD(event);
  const apr = await getApr_sreUSD(event.blockNumber);

  const owner = await getUser(event.returnValues.owner);
  const assets = Number(event.returnValues.assets) / 1e18;

  // Caller and receiver are only named when they are not the owner, so only then are they looked up.
  const callerNote =
    event.returnValues.caller?.toLowerCase() !== event.returnValues.owner?.toLowerCase()
      ? ` (by ${await getUser(event.returnValues.caller)})`
      : '';

  const receiverNote =
    event.returnValues.receiver?.toLowerCase() !== event.returnValues.owner?.toLowerCase()
      ? ` to ${await getUser(event.returnValues.receiver)}`
      : '';

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
User${owner}${callerNote} withdrew ${formatForPrint(
    assets
  )}${hyperlink_reUSD()} from${hyperlink_sreUSD()}${receiverNote}
sreUSD Total Assets: ${formatForPrint(Number(totalAssets) / 1e18)}${hyperlink_reUSD()} | APR: ${apr}
${lastLine}  
  `;
}
