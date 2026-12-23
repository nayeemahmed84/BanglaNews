export type CaricatureStyleId = 'none' | 'caricature' | 'comic' | 'bobblehead';

export interface CaricatureStyleOption {
    id: Exclude<CaricatureStyleId, 'none'>;
    label: string;
    description: string;
}

export const CARICATURE_STYLES: CaricatureStyleOption[] = [
    { id: 'caricature', label: 'ক্যারিকেচার', description: 'রঙিন ব্যঙ্গচিত্র' },
    { id: 'comic', label: 'পত্রিকা কার্টুন', description: 'কালি ও হাফটোন' },
    { id: 'bobblehead', label: 'মজার বিকৃতি', description: 'বড় মাথা ও চোখ' }
];

export interface FaceRegion {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    detected: boolean;
}

export interface CaricatureOptions {
    style: Exclude<CaricatureStyleId, 'none'>;
    focalId?: string;
    maxDimension?: number;
}

interface RadialWarp {
    cx: number;
    cy: number;
    radiusX: number;
    radiusY: number;
    /** Positive = bulge outward (enlarge), Negative = pinch inward (shrink) */
    strength: number;
}

interface StyleParams {
    headBulge: number;
    eyeBulge: number;
    noseBulge: number;
    chinPinch: number;
    smoothPasses: number;
    colorLevels: number;
    saturationBoost: number;
    contrastBoost: number;
    edgeThreshold: number;
    edgeStrength: number;
    halftoneStrength: number;
    warmPaperTint: number;
}

const STYLE_PRESETS: Record<Exclude<CaricatureStyleId, 'none'>, StyleParams> = {
    caricature: {
        headBulge: 0.34,
        eyeBulge: 0.24,
        noseBulge: 0.22,
        chinPinch: -0.22,
        smoothPasses: 2,
        colorLevels: 6,
        saturationBoost: 1.38,
        contrastBoost: 1.14,
        edgeThreshold: 26,
        edgeStrength: 0.92,
        halftoneStrength: 0.14,
        warmPaperTint: 0.05
    },
    comic: {
        headBulge: 0.28,
        eyeBulge: 0.2,
        noseBulge: 0.18,
        chinPinch: -0.18,
        smoothPasses: 2,
        colorLevels: 5,
        saturationBoost: 1.12,
        contrastBoost: 1.24,
        edgeThreshold: 20,
        edgeStrength: 0.98,
        halftoneStrength: 0.34,
        warmPaperTint: 0.18
    },
    bobblehead: {
        headBulge: 0.52,
        eyeBulge: 0.34,
        noseBulge: 0.28,
        chinPinch: -0.32,
        smoothPasses: 1,
        colorLevels: 7,
        saturationBoost: 1.45,
        contrastBoost: 1.12,
        edgeThreshold: 30,
        edgeStrength: 0.85,
        halftoneStrength: 0.08,
        warmPaperTint: 0.0
    }
};

function clampByte(v: number): number {
    if (v <= 0) return 0;
    if (v >= 255) return 255;
    return v | 0;
}

function focalIdToYRatio(focalId?: string): number {
    if (focalId === 'top') return 0.32;
    if (focalId === 'bottom') return 0.62;
    return 0.42;
}

/**
 * Pure client-side skin-tone cluster detector in YCbCr color space.
 * Quickly locates the primary face/portrait region on news photos without
 * requiring external WASM models or network access.
 */
export function detectFaceRegionFromPixels(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    focalId?: string
): FaceRegion {
    const gridW = 32;
    const gridH = 32;
    const scores = new Float32Array(gridW * gridH);
    const cellW = width / gridW;
    const cellH = height / gridH;

    let totalSkinScore = 0;

    for (let gy = 0; gy < gridH; gy++) {
        const y0 = Math.floor(gy * cellH);
        const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * cellH));
        // News portraits usually place faces in the upper-middle 15%–68% of the frame
        const ny = (gy + 0.5) / gridH;
        const verticalPrior = ny < 0.06 || ny > 0.85 ? 0.25 : ny <= 0.65 ? 1.15 : 0.6;

        for (let gx = 0; gx < gridW; gx++) {
            const x0 = Math.floor(gx * cellW);
            const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * cellW));
            const nx = (gx + 0.5) / gridW;
            const horizPrior = 1 - 0.45 * Math.abs(nx - 0.5) * 2;

            let skinHits = 0;
            let samples = 0;
            const stepY = Math.max(1, Math.floor((y1 - y0) / 3));
            const stepX = Math.max(1, Math.floor((x1 - x0) / 3));

            for (let py = y0; py < y1; py += stepY) {
                const rowOffset = py * width * 4;
                for (let px = x0; px < x1; px += stepX) {
                    const idx = rowOffset + px * 4;
                    const r = data[idx];
                    const g = data[idx + 1];
                    const b = data[idx + 2];

                    // YCbCr skin-tone range (broad enough for South Asian & global skin tones under studio lighting)
                    const y = 0.299 * r + 0.587 * g + 0.114 * b;
                    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
                    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

                    if (
                        y > 45 &&
                        y < 245 &&
                        cb >= 77 &&
                        cb <= 128 &&
                        cr >= 132 &&
                        cr <= 176 &&
                        r > g * 0.96 &&
                        r > b * 1.05
                    ) {
                        skinHits++;
                    }
                    samples++;
                }
            }

            const ratio = samples > 0 ? skinHits / samples : 0;
            const weighted = ratio > 0.22 ? ratio * verticalPrior * horizPrior : 0;
            scores[gy * gridW + gx] = weighted;
            totalSkinScore += weighted;
        }
    }

    // Find peak 5x5 neighborhood to focus on the most prominent face
    let bestScore = 0;
    let bestGx = Math.floor(gridW / 2);
    let bestGy = Math.floor(gridH * focalIdToYRatio(focalId));

    for (let gy = 2; gy < gridH - 2; gy++) {
        for (let gx = 2; gx < gridW - 2; gx++) {
            let sum = 0;
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    sum += scores[(gy + dy) * gridW + (gx + dx)];
                }
            }
            if (sum > bestScore) {
                bestScore = sum;
                bestGx = gx;
                bestGy = gy;
            }
        }
    }

    // If not enough face-like skin density, fall back to focal-point cartoon exaggeration
    if (bestScore < 1.8 || totalSkinScore < 2.2) {
        const minDim = Math.min(width, height);
        return {
            cx: width * 0.5,
            cy: height * focalIdToYRatio(focalId),
            rx: minDim * 0.24,
            ry: minDim * 0.28,
            detected: false
        };
    }

    // Compute weighted centroid & spread around the peak face cluster
    let sumW = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = bestGx;
    let maxX = bestGx;
    let minY = bestGy;
    let maxY = bestGy;

    const searchR = 6;
    for (let gy = Math.max(0, bestGy - searchR); gy <= Math.min(gridH - 1, bestGy + searchR); gy++) {
        for (let gx = Math.max(0, bestGx - searchR); gx <= Math.min(gridW - 1, bestGx + searchR); gx++) {
            const w = scores[gy * gridW + gx];
            if (w > 0.12) {
                sumW += w;
                sumX += (gx + 0.5) * w;
                sumY += (gy + 0.5) * w;
                if (gx < minX) minX = gx;
                if (gx > maxX) maxX = gx;
                if (gy < minY) minY = gy;
                if (gy > maxY) maxY = gy;
            }
        }
    }

    const cx = sumW > 0 ? (sumX / sumW) * cellW : (bestGx + 0.5) * cellW;
    const cy = sumW > 0 ? (sumY / sumW) * cellH : (bestGy + 0.5) * cellH;
    const minDim = Math.min(width, height);
    const rawRx = ((maxX - minX + 2) * cellW) * 0.52;
    const rawRy = ((maxY - minY + 2) * cellH) * 0.56;

    return {
        cx,
        cy,
        rx: Math.max(minDim * 0.12, Math.min(minDim * 0.34, rawRx)),
        ry: Math.max(minDim * 0.15, Math.min(minDim * 0.38, rawRy)),
        detected: true
    };
}

/**
 * Optional native Chromium/WebView2 FaceDetector API enhancement (zero bundle bytes).
 */
async function tryNativeFaceDetector(source: CanvasImageSource): Promise<FaceRegion | null> {
    if (typeof window === 'undefined') return null;
    const FaceDetectorCtor = (
        window as Window & {
            FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
                detect: (
                    img: CanvasImageSource
                ) => Promise<Array<{ boundingBox: { x: number; y: number; width: number; height: number } }>>;
            };
        }
    ).FaceDetector;

    if (typeof FaceDetectorCtor !== 'function') return null;

    try {
        const detector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 3 });
        const faces = await detector.detect(source);
        if (!faces || faces.length === 0) return null;

        // Pick the largest detected face
        let largest = faces[0].boundingBox;
        for (let i = 1; i < faces.length; i++) {
            const box = faces[i].boundingBox;
            if (box.width * box.height > largest.width * largest.height) {
                largest = box;
            }
        }
        return {
            cx: largest.x + largest.width * 0.5,
            cy: largest.y + largest.height * 0.5,
            rx: largest.width * 0.58,
            ry: largest.height * 0.62,
            detected: true
        };
    } catch {
        return null;
    }
}

function buildCaricatureWarps(face: FaceRegion, params: StyleParams): RadialWarp[] {
    const warps: RadialWarp[] = [
        // 1. Classic editorial big-head bulge around the face
        {
            cx: face.cx,
            cy: face.cy - face.ry * 0.06,
            radiusX: face.rx * 1.65,
            radiusY: face.ry * 1.55,
            strength: params.headBulge
        },
        // 2. Expressive wide eyes (left & right)
        {
            cx: face.cx - face.rx * 0.34,
            cy: face.cy - face.ry * 0.16,
            radiusX: face.rx * 0.42,
            radiusY: face.ry * 0.36,
            strength: params.eyeBulge
        },
        {
            cx: face.cx + face.rx * 0.34,
            cy: face.cy - face.ry * 0.16,
            radiusX: face.rx * 0.42,
            radiusY: face.ry * 0.36,
            strength: params.eyeBulge
        },
        // 3. Comical nose / smile accent
        {
            cx: face.cx,
            cy: face.cy + face.ry * 0.14,
            radiusX: face.rx * 0.44,
            radiusY: face.ry * 0.38,
            strength: params.noseBulge
        },
        // 4. Pinched chin / neck to accentuate the big-head caricature silhouette
        {
            cx: face.cx,
            cy: face.cy + face.ry * 0.85,
            radiusX: face.rx * 0.95,
            radiusY: face.ry * 0.62,
            strength: params.chinPinch
        }
    ];
    return warps;
}

/**
 * Applies smooth inverse-mapped radial warps with bilinear interpolation.
 */
function warpPixels(
    src: Uint8ClampedArray,
    width: number,
    height: number,
    warps: RadialWarp[]
): Uint8ClampedArray {
    const out = new Uint8ClampedArray(src.length);
    const maxX = width - 1;
    const maxY = height - 1;

    for (let y = 0; y < height; y++) {
        const rowOffset = y * width * 4;
        for (let x = 0; x < width; x++) {
            let sx = x;
            let sy = y;

            for (let i = 0; i < warps.length; i++) {
                const w = warps[i];
                const dx = (sx - w.cx) / w.radiusX;
                const dy = (sy - w.cy) / w.radiusY;
                const r2 = dx * dx + dy * dy;

                if (r2 < 1 && r2 > 1e-6) {
                    const r = Math.sqrt(r2);
                    // Smooth falloff: zero displacement at center and at boundary r=1
                    const falloff = (1 - r) * (1 - r);
                    const factor = 1 - w.strength * falloff;
                    sx = w.cx + (sx - w.cx) * factor;
                    sy = w.cy + (sy - w.cy) * factor;
                }
            }

            // Clamp & bilinear sample
            const clampedX = Math.max(0, Math.min(maxX, sx));
            const clampedY = Math.max(0, Math.min(maxY, sy));

            const x0 = clampedX | 0;
            const y0 = clampedY | 0;
            const x1 = x0 < maxX ? x0 + 1 : maxX;
            const y1 = y0 < maxY ? y0 + 1 : maxY;
            const fx = clampedX - x0;
            const fy = clampedY - y0;

            const i00 = (y0 * width + x0) * 4;
            const i10 = (y0 * width + x1) * 4;
            const i01 = (y1 * width + x0) * 4;
            const i11 = (y1 * width + x1) * 4;

            const w00 = (1 - fx) * (1 - fy);
            const w10 = fx * (1 - fy);
            const w01 = (1 - fx) * fy;
            const w11 = fx * fy;

            const dstIdx = rowOffset + x * 4;
            out[dstIdx] = (src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11) | 0;
            out[dstIdx + 1] =
                (src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11) | 0;
            out[dstIdx + 2] =
                (src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11) | 0;
            out[dstIdx + 3] = 255;
        }
    }

    return out;
}

/**
 * Fast edge-preserving bilateral-approximation smoothing (3x3 range-weighted kernel).
 * Flattens photographic skin texture into clean painted comic regions while preserving edges.
 */
function smoothEdgePreserving(
    src: Uint8ClampedArray,
    width: number,
    height: number,
    passes: number
): Uint8ClampedArray {
    let current = src;
    const rangeThreshold = 42;

    for (let pass = 0; pass < passes; pass++) {
        const next = new Uint8ClampedArray(current.length);
        for (let y = 0; y < height; y++) {
            const yPrev = y > 0 ? y - 1 : 0;
            const yNext = y < height - 1 ? y + 1 : height - 1;
            for (let x = 0; x < width; x++) {
                const xPrev = x > 0 ? x - 1 : 0;
                const xNext = x < width - 1 ? x + 1 : width - 1;

                const cIdx = (y * width + x) * 4;
                const cr = current[cIdx];
                const cg = current[cIdx + 1];
                const cb = current[cIdx + 2];

                let sumR = cr * 2;
                let sumG = cg * 2;
                let sumB = cb * 2;
                let weightSum = 2;

                const neighbors = [
                    (yPrev * width + xPrev) * 4,
                    (yPrev * width + x) * 4,
                    (yPrev * width + xNext) * 4,
                    (y * width + xPrev) * 4,
                    (y * width + xNext) * 4,
                    (yNext * width + xPrev) * 4,
                    (yNext * width + x) * 4,
                    (yNext * width + xNext) * 4
                ];

                for (let n = 0; n < 8; n++) {
                    const nIdx = neighbors[n];
                    const nr = current[nIdx];
                    const ng = current[nIdx + 1];
                    const nb = current[nIdx + 2];
                    const diff = Math.abs(nr - cr) + Math.abs(ng - cg) + Math.abs(nb - cb);
                    if (diff < rangeThreshold * 3) {
                        const w = 1 - diff / (rangeThreshold * 3);
                        sumR += nr * w;
                        sumG += ng * w;
                        sumB += nb * w;
                        weightSum += w;
                    }
                }

                next[cIdx] = (sumR / weightSum) | 0;
                next[cIdx + 1] = (sumG / weightSum) | 0;
                next[cIdx + 2] = (sumB / weightSum) | 0;
                next[cIdx + 3] = 255;
            }
        }
        current = next;
    }

    return current;
}

/**
 * Pure pixel-level caricature transformation:
 * 1. Face-aware geometric exaggeration (big head, wide eyes, nose/grin bulge, pinched chin)
 * 2. Edge-preserving cartoon smoothing
 * 3. Cel-shaded color quantization + vibrance/contrast pop
 * 4. Bold Sobel black editorial ink outlines + subtle newspaper halftone dots
 */
export function applyCaricatureToImageData(
    imageData: ImageData,
    options: CaricatureOptions,
    preDetectedFace?: FaceRegion | null
): ImageData {
    const { width, height, data } = imageData;
    const params = STYLE_PRESETS[options.style] || STYLE_PRESETS.caricature;

    const face = preDetectedFace || detectFaceRegionFromPixels(data, width, height, options.focalId);
    const warps = buildCaricatureWarps(face, params);

    // 1. Geometric caricature warp
    const warped = warpPixels(data, width, height, warps);

    // 2. Edge-preserving smoothing for painted comic planes
    const smoothed = smoothEdgePreserving(warped, width, height, params.smoothPasses);

    // 3. Grayscale luminance buffer for crisp Sobel ink outlines
    const luma = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < smoothed.length; i += 4, p++) {
        luma[p] = (0.299 * smoothed[i] + 0.587 * smoothed[i + 1] + 0.114 * smoothed[i + 2]) | 0;
    }

    // 4. Composite cel-shading + saturation + halftone + black ink outlines
    const out = new Uint8ClampedArray(smoothed.length);
    const levels = params.colorLevels;
    const invLevels = 255 / (levels - 1);
    const halftoneCell = Math.max(4, Math.round(Math.min(width, height) / 110));

    for (let y = 0; y < height; y++) {
        const yPrev = y > 0 ? y - 1 : 0;
        const yNext = y < height - 1 ? y + 1 : height - 1;
        const rowP = y * width;

        for (let x = 0; x < width; x++) {
            const xPrev = x > 0 ? x - 1 : 0;
            const xNext = x < width - 1 ? x + 1 : width - 1;
            const idx = (rowP + x) * 4;

            // Sobel gradient for bold cartoon ink lines
            const tl = luma[yPrev * width + xPrev];
            const tc = luma[yPrev * width + x];
            const tr = luma[yPrev * width + xNext];
            const ml = luma[rowP + xPrev];
            const mr = luma[rowP + xNext];
            const bl = luma[yNext * width + xPrev];
            const bc = luma[yNext * width + x];
            const br = luma[yNext * width + xNext];

            const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
            const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
            const mag = (Math.abs(gx) + Math.abs(gy)) * 0.25;

            let r = smoothed[idx];
            let g = smoothed[idx + 1];
            let b = smoothed[idx + 2];

            // Contrast & saturation boost
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            r = lum + (r - lum) * params.saturationBoost;
            g = lum + (g - lum) * params.saturationBoost;
            b = lum + (b - lum) * params.saturationBoost;

            r = (r - 128) * params.contrastBoost + 128;
            g = (g - 128) * params.contrastBoost + 128;
            b = (b - 128) * params.contrastBoost + 128;

            // Soft cel-shaded quantization (blend 75% quantized + 25% smooth to avoid harsh banding)
            const qr = Math.round((clampByte(r) / 255) * (levels - 1)) * invLevels;
            const qg = Math.round((clampByte(g) / 255) * (levels - 1)) * invLevels;
            const qb = Math.round((clampByte(b) / 255) * (levels - 1)) * invLevels;

            r = r * 0.25 + qr * 0.75;
            g = g * 0.25 + qg * 0.75;
            b = b * 0.25 + qb * 0.75;

            // Optional warm newsprint paper tint (for editorial comic style)
            if (params.warmPaperTint > 0) {
                const t = params.warmPaperTint;
                r = r * (1 - t) + 248 * t;
                g = g * (1 - t) + 236 * t;
                b = b * (1 - t) + 206 * t;
            }

            // Subtle comic halftone dot screen in midtones/shadows
            if (params.halftoneStrength > 0 && lum < 175) {
                const hx = (x % halftoneCell) / halftoneCell - 0.5;
                const hy = (y % halftoneCell) / halftoneCell - 0.5;
                const dist2 = hx * hx + hy * hy;
                const darkness = 1 - lum / 175;
                const dotRadius2 = darkness * 0.22;
                if (dist2 < dotRadius2) {
                    const shade = 1 - params.halftoneStrength * darkness;
                    r *= shade;
                    g *= shade;
                    b *= shade;
                }
            }

            // Bold charcoal-black editorial ink outline
            if (mag > params.edgeThreshold) {
                const edgeAlpha = Math.min(
                    1,
                    ((mag - params.edgeThreshold) / (params.edgeThreshold * 1.4)) * params.edgeStrength
                );
                const invA = 1 - edgeAlpha;
                r = r * invA + 18 * edgeAlpha;
                g = g * invA + 20 * edgeAlpha;
                b = b * invA + 28 * edgeAlpha;
            }

            out[idx] = clampByte(r);
            out[idx + 1] = clampByte(g);
            out[idx + 2] = clampByte(b);
            out[idx + 3] = 255;
        }
    }

    if (typeof ImageData !== 'undefined') {
        return new ImageData(out, width, height);
    }
    return { data: out, width, height, colorSpace: 'srgb' } as ImageData;
}

function loadImageElement(src: string, timeoutMs = 6000): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        const img = new window.Image();
        img.crossOrigin = 'anonymous';
        let settled = false;
        const finish = (result: HTMLImageElement | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        img.onload = () => finish(img.naturalWidth > 0 ? img : null);
        img.onerror = () => finish(null);
        img.src = src;
    });
}

let caricatureWorker: Worker | null = null;
let caricatureWorkerFailed = false;
let nextCaricatureJobId = 1;
const pendingCaricatureJobs = new Map<
    number,
    { resolve: (data: ImageData) => void; reject: (err: unknown) => void }
>();

function getCaricatureWorker(): Worker | null {
    if (caricatureWorkerFailed || typeof Worker === 'undefined') return null;
    if (caricatureWorker) return caricatureWorker;
    try {
        const worker = new Worker(new URL('../workers/caricatureWorker.ts', import.meta.url), {
            type: 'module'
        });
        worker.onmessage = (
            event: MessageEvent<{ id: number; buffer: ArrayBuffer; width: number; height: number }>
        ) => {
            const { id, buffer, width, height } = event.data;
            const job = pendingCaricatureJobs.get(id);
            if (!job) return;
            pendingCaricatureJobs.delete(id);
            const pixels = new Uint8ClampedArray(buffer);
            const out: ImageData =
                typeof ImageData !== 'undefined'
                    ? new ImageData(pixels, width, height)
                    : ({ data: pixels, width, height, colorSpace: 'srgb' } as ImageData);
            job.resolve(out);
        };
        worker.onerror = (err) => {
            caricatureWorkerFailed = true;
            for (const [, job] of pendingCaricatureJobs) {
                job.reject(err);
            }
            pendingCaricatureJobs.clear();
            try {
                worker.terminate();
            } catch {
                // ignore
            }
            caricatureWorker = null;
        };
        caricatureWorker = worker;
        return worker;
    } catch {
        caricatureWorkerFailed = true;
        return null;
    }
}

async function runCaricatureOffThread(
    imageData: ImageData,
    options: CaricatureOptions,
    preDetectedFace: FaceRegion | null
): Promise<ImageData> {
    const worker = getCaricatureWorker();
    if (!worker) {
        return applyCaricatureToImageData(imageData, options, preDetectedFace);
    }

    const id = nextCaricatureJobId++;
    const copyBuffer = imageData.data.buffer.slice(
        imageData.data.byteOffset,
        imageData.data.byteOffset + imageData.data.byteLength
    ) as ArrayBuffer;

    try {
        return await new Promise<ImageData>((resolve, reject) => {
            const timer = setTimeout(() => {
                pendingCaricatureJobs.delete(id);
                reject(new Error('Caricature worker timeout'));
            }, 8000);
            pendingCaricatureJobs.set(id, {
                resolve: (data) => {
                    clearTimeout(timer);
                    resolve(data);
                },
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                }
            });
            worker.postMessage(
                {
                    id,
                    buffer: copyBuffer,
                    width: imageData.width,
                    height: imageData.height,
                    options,
                    preDetectedFace
                },
                [copyBuffer]
            );
        });
    } catch {
        // Fallback cleanly to main thread if worker fails or times out
        return applyCaricatureToImageData(imageData, options, preDetectedFace);
    }
}

/**
 * Converts a photo (preferably a CORS-safe data: URL) into a satire caricature data: URL
 * 100% client-side and offline using Canvas 2D + Web Worker processing.
 */
export async function generateCaricatureDataUrl(
    imageUrl: string,
    options: CaricatureOptions
): Promise<string | null> {
    if (!imageUrl || typeof document === 'undefined') return null;

    const img = await loadImageElement(imageUrl);
    if (!img) return null;

    const maxDim = options.maxDimension ?? 840;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, width, height);

    let imageData: ImageData;
    try {
        imageData = ctx.getImageData(0, 0, width, height);
    } catch {
        // Canvas tainted by cross-origin image without CORS headers
        return null;
    }

    const nativeFace = await tryNativeFaceDetector(canvas);
    const caricatureData = await runCaricatureOffThread(imageData, options, nativeFace);
    ctx.putImageData(caricatureData, 0, 0);

    return canvas.toDataURL('image/jpeg', 0.92);
}
