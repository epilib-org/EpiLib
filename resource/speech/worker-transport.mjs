/**
 * Shared privileged worker broker. It owns correlation, queue bounds, failures
 * and shutdown; engine adapters must validate/sanitize payloads before calling
 * request(). No document text is included in broker-generated diagnostics.
 */
export class WorkerTransport {
	constructor({ workerFactory, maxPending = 8 }) {
		this.workerFactory = workerFactory; this.maxPending = maxPending;
		this.workers = new Map(); this.pending = new Map(); this.sequence = 0; this.closed = false;
	}
	/** Reject all work for one failed endpoint, leaving other engines untouched. */
	fail(key, worker, error) {
		if (this.workers.get(key) !== worker) return;
		for (const [id, pending] of this.pending) if (pending.engine === key) {
			pending.reject(error); this.pending.delete(id);
		}
		this.workers.delete(key); worker.terminate();
	}
	/** Create a lazy endpoint and correlate replies with both ID and worker owner. */
	async request(key, payload) {
		if (this.closed) throw new Error('Reader closed');
		if (this.pending.size >= this.maxPending) throw new Error('Native speech queue is full');
		if (!this.workers.has(key)) {
			const worker = this.workerFactory(key); this.workers.set(key, worker);
			worker.onmessage = ({ data }) => {
				const pending = this.pending.get(data.id);
				if (this.workers.get(key) !== worker || !pending || pending.engine !== key) return;
				this.pending.delete(data.id);
				if (data.error) pending.reject(new Error(data.error)); else pending.resolve(data.result);
			};
			worker.onerror = event => {
				event.preventDefault(); this.fail(key, worker, new Error('Native speech worker failed'));
			};
			worker.onmessageerror = () => this.fail(key, worker, new Error('Invalid native speech response'));
		}
		const id = ++this.sequence, worker = this.workers.get(key);
		return new Promise((resolve, reject) => {
			this.pending.set(id, { engine: key, resolve, reject });
			try { worker.postMessage({ ...payload, id }); }
			catch (error) { this.fail(key, worker, error); }
		});
	}
	/** Native workers cancel/join generation before unloading model libraries. */
	close() {
		if (this.closed) return;
		this.closed = true;
		for (const pending of this.pending.values()) pending.reject(new Error('Reader closed'));
		this.pending.clear();
		for (const worker of this.workers.values()) {
			try { worker.postMessage({ operation: 'close' }); }
			catch { worker.terminate(); }
		}
		this.workers.clear();
	}
}
