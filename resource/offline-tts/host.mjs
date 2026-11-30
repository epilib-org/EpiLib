import { WorkerTransport } from '../speech/worker-transport.mjs';
import { KittenNativeAdapter, PocketNativeAdapter } from '../speech/native-adapters.mjs';

/** A registry of trusted native adapters shares one bounded worker broker. */
export class OfflineSpeechHost {
 constructor({ configuration, workerFactory, configurationForEngine }) {
  this.configuration = configuration;
  this.configurationForEngine = configurationForEngine;
  this.adapters = new Map([new KittenNativeAdapter(), new PocketNativeAdapter()].map(adapter => [adapter.id, adapter]));
  this.transport = new WorkerTransport({ workerFactory });
 }
 get workers() { return this.transport.workers; }
 get pending() { return this.transport.pending; }
 get closed() { return this.transport.closed; }
 get hasModel() { return this.workers.size > 0; }
 /** Only trusted adapters choose native IDs; content cannot override paths. */
 async request(input) {
  if (this.closed) throw new Error('Reader closed');
  const adapter = this.adapters.get(input.engine);
  if (!adapter) throw new Error('Invalid offline speech operation');
  return this.transport.request(adapter.id, { ...adapter.validate(input),
   configuration: { ...(this.configurationForEngine?.(adapter.id) || this.configuration), engineID: adapter.nativeID } });
 }
 /** Reader closure, rather than pause/preview/voice change, owns disposal. */
 close() { this.transport.close(); }
}
