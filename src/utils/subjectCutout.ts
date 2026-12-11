/**
 * On-Device Foreground Subject Cutout (Pillar 4)
 *
 * Extracts a feathered foreground cutout (transparent PNG data URL) directly on Canvas 2D
 * so Photo Card Studio can layer bold Bangla headlines *behind* the main news subject
 * (Magazine Depth effect) with 100% offline zero-download execution.
 */

export interface SubjectCutoutResult {
    dataUrl: string;
    foregroundRatio: number;
}

/**
 * Pure pixel foreground mask generator using border-seeded color distance flood fill,
 * center subject protection, and a 1-pixel soft alpha feather pass.
 * Exported for deterministic unit testing.
 */
export function computeSubjectAlphaMask(
    rgba: Uint8ClampedArray,
    width: number,
    height: number
): { alpha: Uint8ClampedArray; foregroundRatio: number } {
    const total = width * height;
    const alpha = new Uint8ClampedArray(total);
    alpha.fill(255);

    if (width < 8 || height < 8 || rgba.length < total * 4) {
        return { alpha, foregroundRatio: 1 };
    }

    // Sample background color statistics along top, left, and right image borders
    const borderSamples: Array<[number, number, number]> = [];
    const stepX = Math.max(1, Math.floor(width / 24));
    const stepY = Math.max(1, Math.floor(height / 24));

    for (let x = 0; x < width; x += stepX) {
        const p = x * 4;
        borderSamples.push([rgba[p], rgba[p + 1], rgba[p + 2]]);
    }
    for (let y = 0; y < Math.floor(height * 0.72); y += stepY) {
        const pL = (y * width) * 4;
        const pR = (y * width + (width - 1)) * 4;
        borderSamples.push([rgba[pL], rgba[pL + 1], rgba[pL + 2]]);
        borderSamples.push([rgba[pR], rgba[pR + 1], rgba[pR + 2]]);
    }

    // Compute median-like mean background color & adaptive distance threshold
    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    for (const [r, g, b] of borderSamples) {
        avgR += r;
        avgG += g;
        avgB += b;
    }
    const n = Math.max(1, borderSamples.length);
    avgR /= n;
    avgG /= n;
    avgB /= n;

    const minDistToBorder = (r: number, g: number, b: number): number => {
        let best = Math.hypot(r - avgR, g - avgG, b - avgB);
        for (let i = 0; i < borderSamples.length; i += 2) {
            const [sr, sg, sb] = borderSamples[i];
            const d = Math.hypot(r - sr, g - sg, b - sb);
            if (d < best) best = d;
        }
        return best;
    };

    const visited = new Uint8Array(total);
    const isBg = new Uint8Array(total);
    const queue = new Int32Array(total);
    let qHead = 0;
    let qTail = 0;

    const enqueue = (idx: number) => {
        if (visited[idx]) return;
        visited[idx] = 1;
        queue[qTail++] = idx;
    };

    // Seed flood fill from top edge and upper side edges
    for (let x = 0; x < width; x++) {
        enqueue(x);
    }
    for (let y = 0; y < Math.floor(height * 0.7); y++) {
        enqueue(y * width);
        enqueue(y * width + (width - 1));
    }

    const colorThreshold = 58;
    const neighborStepThreshold = 28;

    while (qHead < qTail) {
        const idx = queue[qHead++];
        const x = idx % width;
        const y = (idx - x) / width;

        // Protect lower-center foreground core so portraits/subjects remain solid
        const nx = x / width;
        const ny = y / height;
        const inCoreSubject = nx > 0.28 && nx < 0.72 && ny > 0.32 && ny < 0.96;

        const p = idx * 4;
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];

        const dist = minDistToBorder(r, g, b);
        const effectiveThreshold = inCoreSubject ? colorThreshold * 0.45 : colorThreshold;

        if (dist <= effectiveThreshold) {
            isBg[idx] = 1;
            alpha[idx] = 0;

            const neighbors = [
                x > 0 ? idx - 1 : -1,
                x < width - 1 ? idx + 1 : -1,
                y > 0 ? idx - width : -1,
                y < height - 1 ? idx + width : -1,
            ];
            for (const nIdx of neighbors) {
                if (nIdx < 0 || visited[nIdx]) continue;
                const np = nIdx * 4;
                const stepDiff = Math.hypot(rgba[np] - r, rgba[np + 1] - g, rgba[np + 2] - b);
                if (stepDiff <= neighborStepThreshold || minDistToBorder(rgba[np], rgba[np + 1], rgba[np + 2]) <= effectiveThreshold * 0.8) {
                    enqueue(nIdx);
                }
            }
        }
    }

    // Soft 1px alpha feathering along background/foreground edges for clean magazine layering
    const feathered = new Uint8ClampedArray(alpha);
    let fgCount = 0;
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const idx = y * width + x;
            if (isBg[idx]) continue;
            const bgNeighbors =
                isBg[idx - 1] +
                isBg[idx + 1] +
                isBg[idx - width] +
                isBg[idx + width];
            if (bgNeighbors > 0) {
                feathered[idx] = Math.round(255 * (1 - bgNeighbors * 0.18));
            }
            if (feathered[idx] > 40) fgCount++;
        }
    }

    return {
        alpha: feathered,
        foregroundRatio: fgCount / Math.max(1, total),
    };
}

/**
 * Generates an on-device transparent foreground cutout PNG data URL from an image source.
 */
export async function generateSubjectCutoutDataUrl(
    imageSrc: string,
    maxDimension = 720
): Promise<SubjectCutoutResult | null> {
    if (typeof window === 'undefined' || !imageSrc) return null;

    const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new window.Image();
        el.crossOrigin = 'anonymous';
        const timer = setTimeout(() => resolve(null), 5000);
        el.onload = () => {
            clearTimeout(timer);
            resolve(el.naturalWidth > 0 ? el : null);
        };
        el.onerror = () => {
            clearTimeout(timer);
            resolve(null);
        };
        el.src = imageSrc;
    });

    if (!img) return null;

    try {
        const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(32, Math.round(img.naturalWidth * scale));
        const h = Math.max(32, Math.round(img.naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;

        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const { alpha, foregroundRatio } = computeSubjectAlphaMask(imageData.data, w, h);

        // If background flood removed almost nothing or almost everything, gracefully skip cutout
        if (foregroundRatio < 0.08 || foregroundRatio > 0.96) {
            return null;
        }

        for (let i = 0; i < alpha.length; i++) {
            imageData.data[i * 4 + 3] = alpha[i];
        }
        ctx.putImageData(imageData, 0, 0);

        return {
            dataUrl: canvas.toDataURL('image/png'),
            foregroundRatio,
        };
    } catch {
        return null;
    }
}
