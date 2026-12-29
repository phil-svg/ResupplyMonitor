import { getContract_FraxlendMarket } from '../../../frax/FraxlendMarket.js';
import { getContract_CurveLendingMarket } from '../../../getters/curve/LendingMarket.js';
import { getContract_ResupplyPair } from '../../../getters/resupply/ResupplyPair.js';
import { web3CallAtBlock } from '../../../web3/Web3Basics.js';
import {
  getUser,
  hyperlink_CRV,
  hyperlink_crvUSD,
  hyperlink_CVX,
  hyperlink_frxUSD,
  hyperlink_ResupplyPair,
  hyperlink_reUSD,
  hyperlink_RSUP,
} from '../Hyperlinks.js';
import { getLastLine } from '../ResupplyGenericFormatting.js';
import { formatForPrint, getTokenURL, hyperlink } from '../TelegramFormatting.js';
import { extractPairName } from '../../../resupply/LoadAllMarkets.js';
import { getContract_Utilities2 } from '../../../getters/resupply/Utilities2.js';
import {
  threshold_ResupplyPair_AddCollateral,
  threshold_ResupplyPair_Borrow,
  threshold_ResupplyPair_Liquidate,
  threshold_ResupplyPair_Redeemed,
  threshold_ResupplyPair_RemoveCollateral,
  threshold_ResupplyPair_Repay,
  threshold_ResupplyPair_RepayWithCollateral,
  threshold_ResupplyPair_RewardPaid,
} from '../../../Thresholds.js';

function getCollateral(name: string) {
  if (name.includes('CurveLend')) {
    return hyperlink_crvUSD();
  }
  if (name.includes('Fraxlend')) {
    return hyperlink_frxUSD();
  }
}

function getRewardToken(tokenAddress: string) {
  if (tokenAddress.toLowerCase() === '0x4e3FBD56CD56c3e72c1403e103b45Db9da5B9D2B'.toLowerCase()) {
    return `${hyperlink_CVX()}`;
  }
  if (tokenAddress.toLowerCase() === '0xD533a949740bb3306d119CC777fa900bA034cd52'.toLowerCase()) {
    return `${hyperlink_CRV()}`;
  }
  if (tokenAddress.toLowerCase() === '0x419905009e4656fdC02418C7Df35B1E61Ed5F726'.toLowerCase()) {
    return `${hyperlink_RSUP()}`;
  }
  return `${hyperlink(getTokenURL(tokenAddress), 'Token')}`;
}

async function getResupplyPairAggregatedInfo(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
) {
  // All reads below are at the event's block, so events of the same block share them (web3CallAtBlock).
  const utilities2 = getContract_Utilities2();
  const currentRateInfo = await web3CallAtBlock(utilities2, 'getPairInterestRate', [pairAddress], event.blockNumber);
  const borrowRateReUSD = (100 * (currentRateInfo * 365 * 86400)) / 1e18;

  const contract = getContract_ResupplyPair(pairAddress);
  const pairAccounting = await web3CallAtBlock(contract, 'getPairAccounting', [], event.blockNumber);
  const totalCollateralShares = pairAccounting._totalCollateral / 1e18;
  const totalBorrowAmount = pairAccounting._totalBorrowAmount / 1e18;
  const totalCollateral = await convertSharesToAmount(event, pairName, collateralAddress, totalCollateralShares);

  return `Total Borrowed ${formatForPrint(totalBorrowAmount)}${hyperlink_reUSD()} | Total Supplied ${formatForPrint(
    totalCollateral
  )}${getCollateral(pairName)} | Cost ${formatForPrint(borrowRateReUSD)}%`;
}

async function convertSharesToAmount(event: any, name: string, contractAddress: string, sharesAmount: number) {
  if (name.includes('CurveLend')) {
    const contract = getContract_CurveLendingMarket(contractAddress);
    const pricePerShare = await web3CallAtBlock(contract, 'pricePerShare', [], event.blockNumber);
    return sharesAmount * (pricePerShare / 1e18);
  }
  if (name.includes('Fraxlend')) {
    const contract = getContract_FraxlendMarket(contractAddress);
    const pricePerShare = await web3CallAtBlock(contract, 'pricePerShare', [], event.blockNumber);
    return sharesAmount * (pricePerShare / 1e18);
  }
}

export async function getMessage_ResupplyPair_RewardPaid(
  event: any,
  pairAddress: string,
  pairName: string
): Promise<string | null> {
  if (event.returnValues._rewardAmount / 1e18 <= threshold_ResupplyPair_RewardPaid) return null;
  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🎁${await getUser(event.returnValues._user)} received ${formatForPrint(
    event.returnValues._rewardAmount / 1e18
  )}${getRewardToken(event.returnValues._rewardToken)} from${hyperlink_ResupplyPair(
    pairAddress,
    extractPairName(pairName)
  )}
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_AddCollateral(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  // The size check needs only the share price (one read). It comes first, so the pair totals, the protocol
  // totals and the fee figures are no longer fetched for deposits that are too small to be posted.
  const collateral = getCollateral(pairName);

  const collateralAmount = await convertSharesToAmount(
    event,
    pairName,
    collateralAddress,
    event.returnValues.collateralAmount / 1e18
  );

  if (collateralAmount && collateralAmount <= threshold_ResupplyPair_AddCollateral) return null;

  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🏦${await getUser(event.returnValues.borrower)} added ${formatForPrint(
    collateralAmount
  )}${collateral} to${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_Borrow(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  if (event.returnValues._borrowAmount / 1e18 <= threshold_ResupplyPair_Borrow) return null;
  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );
  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
💸${await getUser(event.returnValues._borrower)} borrowed ${formatForPrint(
    event.returnValues._borrowAmount / 1e18
  )}${hyperlink_reUSD()} from${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_LeveragedPosition(
  event: any,
  pairAddress: string,
  pairName: string
): Promise<string | null> {
  return null;
}

export async function getMessage_ResupplyPair_RemoveCollateral(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  const collateral = getCollateral(pairName);

  const collateralAmount = await convertSharesToAmount(
    event,
    pairName,
    collateralAddress,
    event.returnValues._collateralAmount / 1e18
  );

  if (collateralAmount && collateralAmount <= threshold_ResupplyPair_RemoveCollateral) return null;

  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🏚️${await getUser(event.returnValues._borrower)} removed ${formatForPrint(
    collateralAmount
  )}${collateral} from${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_Repay(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  if (event.returnValues.amountToRepay / 1e18 <= threshold_ResupplyPair_Repay) return null;
  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
💵${await getUser(event.returnValues.borrower)} repaid ${formatForPrint(
    event.returnValues.amountToRepay / 1e18
  )}${hyperlink_reUSD()} to${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_Redeemed(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  if (event.returnValues._amount / 1e18 <= threshold_ResupplyPair_Redeemed) return null;
  const collateral = getCollateral(pairName);

  const collateralAmount = await convertSharesToAmount(
    event,
    pairName,
    collateralAddress,
    event.returnValues._collateralFreed / 1e18
  );

  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🔓${await getUser(event.returnValues._caller)} redeemed ${formatForPrint(
    event.returnValues._amount / 1e18
  )}${hyperlink_reUSD()} and freed ${formatForPrint(collateralAmount)}${collateral}
Protocol Fee: ${formatForPrint(
    event.returnValues._protocolFee / 1e18
  )}${hyperlink_reUSD()} | Market:${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_Liquidate(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  const repayAmount = Number(event.returnValues._amountLiquidatorToRepay) / 1e18;
  const collateralShares = Number(event.returnValues._collateralForLiquidator) / 1e18;

  if (repayAmount <= threshold_ResupplyPair_Liquidate) return null;
  const borrower = await getUser(event.returnValues._borrower); // looked up only once the message is certain
  const unlockedCollateral = await convertSharesToAmount(event, pairName, collateralAddress, collateralShares);

  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🧹 Position of${borrower} was liquidated
Liquidator repaid ${formatForPrint(repayAmount)}${hyperlink_reUSD()} and received ${formatForPrint(
    unlockedCollateral
  )}${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}

export async function getMessage_ResupplyPair_RepayWithCollateral(
  event: any,
  pairAddress: string,
  pairName: string,
  collateralAddress: string
): Promise<string | null> {
  const borrower = await getUser(event.returnValues._borrower);
  const collateral = getCollateral(pairName);

  const collateralShares = Number(event.returnValues._collateralToSwap) / 1e18;
  const repaidAmount = Number(event.returnValues._amountAssetOut) / 1e18;

  if (repaidAmount <= threshold_ResupplyPair_RepayWithCollateral) return null;
  const unlockedCollateral = await convertSharesToAmount(event, pairName, collateralAddress, collateralShares);

  const lineResupplyPairAggregatedInfo = await getResupplyPairAggregatedInfo(
    event,
    pairAddress,
    pairName,
    collateralAddress
  );

  const lastLine = await getLastLine(event.transactionHash, event.blockNumber);

  return `
🔁${borrower} repaid ${formatForPrint(repaidAmount)}${hyperlink_reUSD()} by swapping ${formatForPrint(
    unlockedCollateral
  )}${collateral}
Market: ${hyperlink_ResupplyPair(pairAddress, extractPairName(pairName))}
${lineResupplyPairAggregatedInfo}  
${lastLine}  
  `;
}
