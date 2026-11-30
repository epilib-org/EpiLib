import { WorkerTransport } from '../speech/worker-transport.mjs';
import { KokoroNativeAdapter } from '../speech/native-adapters.mjs';

/** Compatibility host; native validation and lifecycle are reusable components. */
export class KokoroNativeHost {
 constructor({ workerFactory, configuration, configurationForModel }) {
  this._configuration = configuration;
  this.configurationForModel = configurationForModel;
  this.adapter = new KokoroNativeAdapter();
  this.transport = new WorkerTransport({ workerFactory, maxPending: 2 });
 }
 /** Read-only diagnostics preserve the host contract while resolving late installs. */
 get configuration() { return this.configurationForModel?.() || this._configuration; }
 get worker() { return this.transport.workers.get(this.adapter.id) || null; }
 get pending() { return this.transport.pending; }
 get closed() { return this.transport.closed; }
 /** Construct the payload through the trusted adapter; never spread content. */
 async request(input) {
  if (this.closed) throw new Error('Reader closed');
  return this.transport.request(this.adapter.id, { ...this.adapter.validate(input), configuration: this.configuration });
 }
 close() { this.transport.close(); }
}
