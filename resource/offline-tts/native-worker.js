/* global ctypes */
/**
 * A privileged worker polls the native PCM queue. It never fetches a model and
 * never runs inference on the UI thread. Keeping one session per worker retains
 * neural weights and Pocket voice conditioning across pauses and voice changes.
 */
let library, api, session, backend, configuration, engineID, lastInput, deliveredSamples = 0;

/** Bind our C ABI once, and select a genuinely available inference provider. */
function initialize(options, engine) {
	configuration = options; engineID = options.engineID;
	library = ctypes.open(configuration.libraryPath);
	const bind = (name, result, ...args) => library.declare(`epilib_tts_${name}`, ctypes.default_abi, result, ...args);
	api = {
		create: bind('create', ctypes.voidptr_t, ctypes.int, ctypes.char.ptr, ctypes.int, ctypes.char.ptr),
		start: bind('start', ctypes.int, ctypes.voidptr_t, ctypes.char.ptr, ctypes.int, ctypes.int32_t.ptr, ctypes.int),
		read: bind('read', ctypes.int, ctypes.voidptr_t, ctypes.float.ptr.ptr, ctypes.int.ptr),
		cancel: bind('cancel', ctypes.void_t, ctypes.voidptr_t), destroy: bind('destroy', ctypes.void_t, ctypes.voidptr_t),
		free: bind('free', ctypes.void_t, ctypes.voidptr_t), error: bind('error', ctypes.char.ptr),
		coreml: bind('has_coreml', ctypes.int)
	};
	// Core ML selects supported ANE/GPU/CPU graph partitions automatically in
	// this runtime. Its label must not imply exclusive Neural Engine execution.
	const providers = api.coreml() ? ['coreml', 'cpu'] : ['cpu'];
	for (const provider of providers) {
		session = api.create(engineID, configuration.root, configuration.threads, provider);
		if (!session.isNull()) { backend = provider === 'coreml' ? 'coreml-automatic' : 'native-cpu'; return; }
	}
	throw new Error(api.error().readString());
}

/** Copy one owned native chunk and release its allocator's storage in finally. */
function readChunk() {
	const audio = ctypes.float.ptr(), count = ctypes.int();
	const state = api.read(session, audio.address(), count.address());
	if (state < 0) {
		// Dynamic Core ML graphs can load successfully yet reject their first
		// real inputs. Retry only before any PCM was delivered, avoiding a
		// duplicate spoken prefix when a later chunk fails.
		if (backend === 'coreml-automatic' && !deliveredSamples && lastInput) {
			api.destroy(session);
			session = api.create(engineID, configuration.root, configuration.threads, 'cpu');
			if (session.isNull()) throw new Error(api.error().readString());
			backend = 'native-cpu'; startInput(lastInput);
			return { waiting: true, backend };
		}
		throw new Error(api.error().readString());
	}
	if (state !== 1) return { done: state === 0, waiting: state === 2, backend };
	try {
		if (count.value < 1 || count.value > 24000 * 120) throw new Error('Invalid offline PCM length');
		const values = ctypes.cast(audio, ctypes.float.array(count.value).ptr).contents;
		const pcm = new Float32Array(count.value);
		for (let i = 0; i < pcm.length; i++) pcm[i] = values[i];
		deliveredSamples += pcm.length;
		return { audio: pcm, sampleRate: 24000, backend };
	}
	finally { api.free(audio); }
}

/** Keep borrowed ctypes inputs alive for the synchronous native start/copy. */
function startInput(input) {
	const points = input.points || [];
	const array = points.length ? ctypes.int32_t.array(points.length)(points) : null;
	if (api.start(session, input.text, input.voice, array, points.length) !== 0) throw new Error(api.error().readString());
}

/** Operations stay short; native generation runs separately behind a bounded queue. */
self.onmessage = ({ data }) => {
	try {
		if (data.operation === 'close') {
			if (session && !session.isNull()) api.destroy(session);
			library?.close(); self.close(); return;
		}
		if (!session || session.isNull()) initialize(data.configuration, data.engine);
		let result = { backend, threads: data.configuration.threads };
		if (data.operation === 'start') {
			lastInput = data; deliveredSamples = 0; startInput(data);
		}
		else if (data.operation === 'read') result = readChunk();
		else if (data.operation === 'cancel') api.cancel(session);
		self.postMessage({ id: data.id, result });
	}
	catch (error) { self.postMessage({ id: data.id, error: error.message || 'Offline speech failed' }); }
};
