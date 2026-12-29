import { address_ResupplyRegistry, getABI_ResupplyRegistry } from '../../../getters/resupply/ResupplyRegistry.js';
import { getMessage_primitiveEvent } from '../../../telegram/messages/ResupplyGenericFormatting.js';
import { fetchEventsRealTime, registerHandler } from '../../../web3/AllEvents.js';

export async function plugTo_ResupplyRegistry(eventEmitter: any) {
  const abi = getABI_ResupplyRegistry(); // built once, not again for every block

  registerHandler(async (logs) => {
    const events = await fetchEventsRealTime(logs, address_ResupplyRegistry, abi, 'AllEvents');
    if (events.length > 0) {
      events.forEach(async (event: any) => {
        const contractAddress = address_ResupplyRegistry;
        const eventName = event.event;
        const contractName = 'ResupplyRegistry';
        const txHash = event.transactionHash;
        const message = await getMessage_primitiveEvent(contractAddress, eventName, contractName, txHash);
        eventEmitter.emit('newMessage', message);
      });
    }
  });
}
