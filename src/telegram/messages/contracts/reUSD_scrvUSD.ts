import {
  threshold_reUSD_scrvUSD_AddLiquidity,
  threshold_reUSD_scrvUSD_RemoveLiquidity,
  threshold_reUSD_scrvUSD_RemoveLiquidityOne,
} from '../../../Thresholds.js';
import { getUser, hyperlink_reUSD, hyperlink_reUSD_scrvUSD, hyperlink_scrvUSD } from '../Hyperlinks.js';
import { getLastLine } from '../ResupplyGenericFormatting.js';
import { formatForPrint } from '../TelegramFormatting.js';

export async function getMessage_reUSD_scrvUSD_AddLiquidity(event: any): Promise<string | null> {
  const reUSD = Number(event.returnValues.token_amounts[0]) / 1e18;
  const scrvUSD = Number(event.returnValues.token_amounts[1]) / 1e18;

  // Size check first: the last line (protocol totals and fees) is only fetched for messages that are posted.
  if (reUSD + scrvUSD <= threshold_reUSD_scrvUSD_AddLiquidity) return null;

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  const parts = [];
  if (reUSD > 0) parts.push(`${formatForPrint(reUSD)}${hyperlink_reUSD()}`);
  if (scrvUSD > 0) parts.push(`${formatForPrint(scrvUSD)}${hyperlink_scrvUSD()}`);

  const provided = parts.join(' + ');

  return `
💧${await getUser(event.returnValues.provider)} added ${provided} to${hyperlink_reUSD_scrvUSD()}
${lastLine}  
  `;
}

export async function getMessage_reUSD_scrvUSD_RemoveLiquidity(event: any): Promise<string | null> {
  const reUSD = Number(event.returnValues.token_amounts[0]) / 1e18;
  const scrvUSD = Number(event.returnValues.token_amounts[1]) / 1e18;

  // Size check first: the last line (protocol totals and fees) is only fetched for messages that are posted.
  if (reUSD + scrvUSD <= threshold_reUSD_scrvUSD_RemoveLiquidity) return null;

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  const parts = [];
  if (reUSD > 0) parts.push(`${formatForPrint(reUSD)}${hyperlink_reUSD()}`);
  if (scrvUSD > 0) parts.push(`${formatForPrint(scrvUSD)}${hyperlink_scrvUSD()}`);

  const withdrawn = parts.join(' + ');

  return `
💨${await getUser(event.returnValues.provider)} removed ${withdrawn} from${hyperlink_reUSD_scrvUSD()}
${lastLine}  
  `;
}

export async function getMessage_reUSD_scrvUSD_RemoveLiquidityOne(event: any): Promise<string | null> {
  const tokenId = Number(event.returnValues.token_id);
  const coinAmount = Number(event.returnValues.coin_amount) / 1e18;

  // Size check first: the last line (protocol totals and fees) is only fetched for messages that are posted.
  if (coinAmount <= threshold_reUSD_scrvUSD_RemoveLiquidityOne) return null;

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  const tokenName = tokenId === 0 ? hyperlink_reUSD() : hyperlink_scrvUSD();

  return `
💨${await getUser(event.returnValues.provider)} withdrew ${formatForPrint(
    coinAmount
  )}${tokenName} from${hyperlink_reUSD_scrvUSD()}
${lastLine}  
  `;
}
