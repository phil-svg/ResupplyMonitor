import { address_Voter, getABI_Voter } from '../../../getters/resupply/Voter.js';
import { getMessage_primitiveEvent } from '../../../telegram/messages/ResupplyGenericFormatting.js';
import { fetchEventsRealTime, registerHandler } from '../../../web3/AllEvents.js';

export async function plugTo_Voter(eventEmitter: any) {
  const abi = getABI_Voter(); // built once, not again for every block

  registerHandler(async (logs) => {
    const events = await fetchEventsRealTime(logs, address_Voter, abi, 'AllEvents');
    if (events.length > 0) {
      events.forEach(async (event: any) => {
        const contractAddress = address_Voter;
        const eventName = event.event;
        const contractName = 'Voter';
        const txHash = event.transactionHash;
        const message = await getMessage_primitiveEvent(contractAddress, eventName, contractName, txHash);
        eventEmitter.emit('newMessage', message);
      });
    }
  });
}
