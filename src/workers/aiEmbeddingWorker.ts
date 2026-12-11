/**
 * Dedicated Web Worker for opt-in Neural Multilingual ONNX Embeddings.
 * Dynamically loads `@huggingface/transformers` from CDN at runtime ONLY when
 * the user enables neural embeddings—keeping Vite's production JS bundle at 0 KB overhead.
 * Runs `Xenova/multilingual-e5-small` (384-dim, Bangla + English + 90+ languages)
 * with WebGPU acceleration when available and WASM fallback everywhere else.
 */

export interface AiEmbeddingWorkerRequest {
    id: number;
    type: 'init' | 'embed';
    modelId?: string;
    texts?: string[];
    kind?: 'query' | 'passage';
}

export interface AiEmbeddingWorkerResponse {
    id: number;
    type: 'progress' | 'ready' | 'embeddings' | 'error';
    progress?: number;
    status?: string;
    modelId?: string;
    embeddings?: number[][];
    error?: string;
}

type FeatureExtractionPipeline = (
    inputs: string | string[],
    options?: { pooling?: string; normalize?: boolean }
) => Promise<{ tolist?: () => number[][] | number[]; data?: Float32Array; dims?: number[] }>;

const DEFAULT_NEURAL_MODEL = 'Xenova/multilingual-e5-small';
const TRANSFORMERS_CDN_URL =
    'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js';

let pipelineInstance: FeatureExtractionPipeline | null = null;
let loadedModelId: string | null = null;
let initPromise: Promise<FeatureExtractionPipeline> | null = null;

async function ensurePipeline(
    modelId: string,
    requestId: number
): Promise<FeatureExtractionPipeline> {
    if (pipelineInstance && loadedModelId === modelId) {
        return pipelineInstance;
    }
    if (initPromise && loadedModelId === modelId) {
        return initPromise;
    }

    loadedModelId = modelId;
    initPromise = (async () => {
        // Dynamic runtime ESM import ignored by Vite bundler via computed specifier
        const dynamicImport = new Function('u', 'return import(u)') as (
            url: string
        ) => Promise<{
            pipeline: (
                task: string,
                model: string,
                options?: Record<string, unknown>
            ) => Promise<FeatureExtractionPipeline>;
            env?: { allowLocalModels?: boolean; useBrowserCache?: boolean };
        }>;

        const mod = await dynamicImport(TRANSFORMERS_CDN_URL);
        if (mod.env) {
            mod.env.allowLocalModels = false;
            mod.env.useBrowserCache = true;
        }

        const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;

        const createPipe = (device: 'webgpu' | 'wasm') =>
            mod.pipeline('feature-extraction', modelId, {
                device,
                dtype: 'q8',
                progress_callback: (info: { progress?: number; status?: string }) => {
                    const msg: AiEmbeddingWorkerResponse = {
                        id: requestId,
                        type: 'progress',
                        progress: typeof info?.progress === 'number' ? Math.round(info.progress) : undefined,
                        status: info?.status || 'downloading',
                        modelId,
                    };
                    self.postMessage(msg);
                },
            });

        try {
            pipelineInstance = await createPipe(hasWebGpu ? 'webgpu' : 'wasm');
        } catch {
            // Fallback cleanly to WASM if WebGPU adapter initialization fails
            pipelineInstance = await createPipe('wasm');
        }
        return pipelineInstance;
    })();

    try {
        return await initPromise;
    } catch (err) {
        initPromise = null;
        loadedModelId = null;
        throw err;
    }
}

function extractVectors(output: {
    tolist?: () => number[][] | number[];
    data?: Float32Array;
    dims?: number[];
}): number[][] {
    if (typeof output.tolist === 'function') {
        const list = output.tolist();
        if (Array.isArray(list) && list.length > 0) {
            if (Array.isArray(list[0])) {
                return list as number[][];
            }
            return [list as number[]];
        }
    }
    if (output.data && output.dims && output.dims.length === 2) {
        const [rows, cols] = output.dims;
        const result: number[][] = [];
        for (let r = 0; r < rows; r++) {
            result.push(Array.from(output.data.subarray(r * cols, (r + 1) * cols)));
        }
        return result;
    }
    return [];
}

self.addEventListener('message', async (event: MessageEvent<AiEmbeddingWorkerRequest>) => {
    const req = event.data;
    const modelId = req.modelId || DEFAULT_NEURAL_MODEL;

    try {
        const pipe = await ensurePipeline(modelId, req.id);

        if (req.type === 'init') {
            const resp: AiEmbeddingWorkerResponse = {
                id: req.id,
                type: 'ready',
                modelId,
            };
            self.postMessage(resp);
            return;
        }

        if (req.type === 'embed') {
            const texts = req.texts || [];
            if (texts.length === 0) {
                self.postMessage({
                    id: req.id,
                    type: 'embeddings',
                    modelId,
                    embeddings: [],
                } satisfies AiEmbeddingWorkerResponse);
                return;
            }
            // E5 models expect "query: " or "passage: " prefixes for optimal multilingual retrieval
            const prefix = req.kind === 'query' ? 'query: ' : 'passage: ';
            const prefixed = texts.map((t) => `${prefix}${t.slice(0, 1000)}`);
            const output = await pipe(prefixed, { pooling: 'mean', normalize: true });
            const embeddings = extractVectors(output);
            self.postMessage({
                id: req.id,
                type: 'embeddings',
                modelId,
                embeddings,
            } satisfies AiEmbeddingWorkerResponse);
        }
    } catch (err) {
        const resp: AiEmbeddingWorkerResponse = {
            id: req.id,
            type: 'error',
            modelId,
            error: err instanceof Error ? err.message : String(err),
        };
        self.postMessage(resp);
    }
});
