/* global ctypes */
/**
 * Privileged, dedicated worker for bundled native inference. This worker has no
 * fetch path: it opens only the host-selected runtime and model. Synchronous C
 * inference stays off the application thread. Sessions survive pause/skip/idle.
 */
let library, api, session, configuration, modes, backend;

/** Bind the small C ABI once; never expose js-ctypes or paths to reader content. */
function openRuntime(options) {
	configuration = options;
	library = ctypes.open(options.libraryPath);
	const declare = (name, result, ...args) => library.declare(`epilib_kokoro_${name}`, ctypes.default_abi, result, ...args);
	api = {
		create: declare('create', ctypes.voidptr_t, ctypes.char.ptr, ctypes.int, ctypes.int),
		destroy: declare('destroy', ctypes.void_t, ctypes.voidptr_t),
		run: declare('run', ctypes.int, ctypes.voidptr_t, ctypes.int64_t.ptr, ctypes.int,
			ctypes.float.ptr, ctypes.float.ptr.ptr, ctypes.int.ptr),
		free: declare('free', ctypes.void_t, ctypes.voidptr_t),
		error: declare('error', ctypes.char.ptr)
	};
	// Intel Macs have no Neural Engine. Core ML GPU is still worth trying;
	// unsupported providers are removed permanently for this reader session.
	modes = options.appleSilicon ? [1, 2, 0] : [2, 0];
	selectNextBackend();
}

/** Try ANE, then GPU, then the bounded multi-threaded native CPU pool. */
function selectNextBackend() {
	if (session && !session.isNull()) api.destroy(session);
	session = null;
	let error = 'No usable native inference backend';
	while (modes.length) {
		const mode = modes.shift();
		session = api.create(configuration.modelPath, mode, configuration.threads);
		if (!session.isNull()) {
			backend = ['native-cpu', 'coreml-neural-engine', 'coreml-gpu'][mode];
			return;
		}
		error = api.error().readString();
	}
	throw new Error(error);
}

/** Copy bounded numeric arrays to native tensors and always free output memory. */
function infer(input) {
	if (!Array.isArray(input.ids) || input.ids.length < 2 || input.ids.length > 512
		|| input.ids.some(id => !Number.isInteger(id) || id < 0 || id > 177)
		|| !(input.style instanceof Float32Array) || input.style.length !== 256
		|| !input.style.every(Number.isFinite)) throw new Error('Invalid native speech tensors');
	const ids = ctypes.int64_t.array(input.ids.length)(input.ids);
	const style = ctypes.float.array(256)(Array.from(input.style));
	// Some providers accept the graph but fail at the first dynamic-shape run.
	// Retrying the same chunk on the next backend avoids losing spoken words.
	while (true) {
		const output = ctypes.float.ptr(), count = ctypes.int();
		if (api.run(session, ids, ids.length, style, output.address(), count.address()) === 0) {
			try {
				if (count.value < 1 || count.value > 24000 * 600) throw new Error('Invalid native audio length');
				const view = ctypes.cast(output, ctypes.float.array(count.value).ptr).contents;
				const audio = new Float32Array(count.value);
				for (let i = 0; i < audio.length; i++) audio[i] = view[i];
				return { audio, backend, threads: configuration.threads };
			}
			finally { api.free(output); }
		}
		if (!modes.length) throw new Error(api.error().readString());
		selectNextBackend();
	}
}

/** Requests arrive serially; close releases native allocations before exiting. */
self.onmessage = ({ data }) => {
	const { id, operation } = data;
	try {
		if (operation === 'close') {
			if (session && !session.isNull()) api.destroy(session);
			library?.close(); self.close(); return;
		}
		let result;
		if (operation === 'initialize') {
			if (!session) openRuntime(data.configuration);
			result = { backend, threads: configuration.threads };
		}
		else if (operation === 'run') result = infer(data);
		else throw new Error('Unknown native speech operation');
		self.postMessage({ id, result }, result.audio ? [result.audio.buffer] : []);
	}
	catch (error) { self.postMessage({ id, error: error.message || 'Native speech failed' }); }
};
