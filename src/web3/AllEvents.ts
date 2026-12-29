import { createEventHub } from '../shared/index.js';
import type { EvmLogEntry } from '../shared/index.js';
import { web3HttpProvider } from './Web3Basics.js';

export type { EvmLogEntry };

// Follows the chain head and asks the node only for the logs of the contracts the handlers listen to
// (see src/shared/LogFeed.ts). Restarts continue after the last finished block.
const hub = createEventHub({ name: 'ResupplyBot', web3: web3HttpProvider });

export const registerHandler = hub.registerHandler;
export const startListeningToAllEvents = hub.startListeningToAllEvents;
export const getLogsForBlock = hub.getLogsForBlock;
export const fetchEventsRealTime = hub.fetchEventsRealTime;
