/**
 * On-Device Smart Face & Subject Auto-Framing (Pillar 4)
 *
 * Tier 1: Native Chromium/Edge/WebView2 `FaceDetector` (Shape Detection API, 0 KB bundle)
 * Tier 2: Fast Canvas 2D YCbCr Skin-Tone + Sobel Edge-Saliency Focal Point Detector (<15ms offline)
 *
 * Outputs optimal `focalId`, `panX`, and `panY` for Photo Card Studio aspect ratios (16:9, 1:1, 4:5, 9:16)
 * so human portraits and key news subjects are never awkwardly cropped.
 */

export interface SmartFrameResult {
    focalId: 'top' | 'center' | 'bottom';
    focalX: number; // 0..1 normalized center X of subject
    focalY: number; // 0..1 normalized center Y of subject
    panX: number; // -50..50 photoPanX suggestion
    panY: number; // -50..50 photoPanY suggestion
    faceCount: number;
    method: 'face-detector' | 'saliency-vision';
    confidence: number;
}

interface NativeFaceDetection {
    boundingBox: { x: number; y: number; width: number; height: number };
}

interface NativeFaceDetectorCtor {
    new (options?: { fastMode?: boolean; maxDetectedFaces?: number }): {
        detect: (image: HTMLImageElement | HTMLCanvasElement) => Promise<NativeFaceDetection[]>;
    };
}

function loadImageForVision(src: string, timeoutMs = 4500): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        if (typeof window === 'undefined' || !src) {
            resolve(null);
            return;
        }
        const img = new window.Image();
        img.crossOrigin = 'anonymous';
        let settled = false;
        const done = (res: HTMLImageElement | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(res);
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        img.onload = () => done(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
        img.onerror = () => done(null);
        img.src = src;
    });
}

function mapFocalToControls(
    focalX: number,
    focalY: number
): { focalId: 'top' | 'center' | 'bottom'; panX: number; panY: number } {
    const cx = Math.max(0.08, Math.min(0.92, focalX));
    const cy = Math.max(0.08, Math.min(0.92, focalY));

    let focalId: 'top' | 'center' | 'bottom' = 'center';
    if (cy < 0.38) focalId = 'top';
    else if (cy > 0.65) focalId = 'bottom';

    // Gentle pan adjustment toward the detected focal center (bounded to prevent empty borders)
    const panX = Math.round(Math.max(-22, Math.min(22, (0.5 - cx) * 45)));
    const baseY = focalId === 'top' ? 0.22 : focalId === 'bottom' ? 0.78 : 0.5;
    const panY = Math.round(Math.max(-18, Math.min(18, (baseY - cy) * 35)));

    return { focalId, panX, panY };
}

/**
 * Pure pixel-level saliency & skin-tone focal point estimator.
 * Exported for unit testing and direct Canvas reuse.
 */
export function analyzeImageSaliencyPixels(
    rgba: Uint8ClampedArray,
    width: number,
    height: number
): { focalX: number; focalY: number; confidence: number } {
    if (width < 4 || height < 4 || rgba.length < width * height * 4) {
        return { focalX: 0.5, focalY: 0.42, confidence: 0 };
    }

    // Compute luminance grid for Sobel gradient magnitude
    const lum = new Float32Array(width * height);
    for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
        lum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }

    let sumW = 0;
    let sumX = 0;
    let sumY = 0;
    let skinPixels = 0;

    for (let y = 1; y < height - 1; y++) {
        const ny = y / height;
        // Portrait photography prior: upper-middle third slightly favored over extreme corners
        const verticalPrior = ny >= 0.12 && ny <= 0.68 ? 1.25 : 0.75;

        for (let x = 1; x < width - 1; x++) {
            const idx = y * width + x;
            const p = idx * 4;
            const r = rgba[p];
            const g = rgba[p + 1];
            const b = rgba[p + 2];

            // Sobel edge strength
            const gx =
                -lum[idx - width - 1] +
                lum[idx - width + 1] -
                2 * lum[idx - 1] +
                2 * lum[idx + 1] -
                lum[idx + width - 1] +
                lum[idx + width + 1];
            const gy =
                -lum[idx - width - 1] -
                2 * lum[idx - width] -
                lum[idx - width + 1] +
                lum[idx + width - 1] +
                2 * lum[idx + width] +
                lum[idx + width + 1];
            const edge = Math.min(1, Math.hypot(gx, gy) / 360);

            // YCbCr skin-tone likelihood (tuned for South Asian & diverse skin tones)
            const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
            const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
            const isSkin =
                r > 55 &&
                g > 35 &&
                b > 20 &&
                r > g &&
                r > b &&
                cb >= 75 &&
                cb <= 129 &&
                cr >= 131 &&
                cr <= 176;

            if (isSkin) skinPixels++;

            // Color saturation contrast
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

            const nx = x / width;
            const centerPrior = 1 - 0.45 * Math.hypot(nx - 0.5, ny - 0.45);

            const weight =
                (edge * 1.4 + sat * 0.45 + (isSkin ? 2.4 : 0)) *
                verticalPrior *
                Math.max(0.3, centerPrior);

            if (weight > 0.18) {
                sumW += weight;
                sumX += nx * weight;
                sumY += ny * weight;
            }
        }
    }

    if (sumW <= 1e-4) {
        return { focalX: 0.5, focalY: 0.4, confidence: 0.15 };
    }

    const skinRatio = skinPixels / (width * height);
    const focalX = sumX / sumW;
    // Slight upward nudge when skin tones are present to keep eyes & head cleanly inside the frame
    const rawY = sumY / sumW;
    const focalY = skinRatio > 0.025 ? Math.max(0.14, rawY - 0.06) : rawY;
    const confidence = Math.min(0.92, 0.45 + Math.min(0.45, skinRatio * 4));

    return { focalX, focalY, confidence };
}

/**
 * Analyzes an image URL / data URL on-device and returns smart crop framing coordinates.
 */
export async function detectSmartFrame(imageSrc: string): Promise<SmartFrameResult | null> {
    const img = await loadImageForVision(imageSrc);
    if (!img) return null;

    // Tier 1: Native Browser FaceDetector API (Chromium / Edge / WebView2)
    const FaceDetectorCtor = (window as unknown as { FaceDetector?: NativeFaceDetectorCtor })
        .FaceDetector;
    if (typeof FaceDetectorCtor === 'function') {
        try {
            const detector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 6 });
            const faces = await detector.detect(img);
            if (Array.isArray(faces) && faces.length > 0) {
                let totalArea = 0;
                let cxSum = 0;
                let cySum = 0;
                for (const face of faces) {
                    const box = face.boundingBox;
                    const area = Math.max(1, box.width * box.height);
                    const fx = (box.x + box.width * 0.5) / img.naturalWidth;
                    // Bias slightly above face center to keep headroom above hair/forehead
                    const fy = (box.y + box.height * 0.4) / img.naturalHeight;
                    totalArea += area;
                    cxSum += fx * area;
                    cySum += fy * area;
                }
                const focalX = cxSum / totalArea;
                const focalY = cySum / totalArea;
                const mapped = mapFocalToControls(focalX, focalY);
                return {
                    ...mapped,
                    focalX,
                    focalY,
                    faceCount: faces.length,
                    method: 'face-detector',
                    confidence: 0.96,
                };
            }
        } catch {
            // Fall through to saliency vision
        }
    }

    // Tier 2: Fast Canvas 2D Saliency + Skin-Tone Detector
    try {
        const maxSide = 160;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(16, Math.round(img.naturalWidth * scale));
        const h = Math.max(16, Math.round(img.naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const { focalX, focalY, confidence } = analyzeImageSaliencyPixels(imageData.data, w, h);
        const mapped = mapFocalToControls(focalX, focalY);

        return {
            ...mapped,
            focalX,
            focalY,
            faceCount: 0,
            method: 'saliency-vision',
            confidence,
        };
    } catch {
        // Cross-origin tainted canvas fallback
        return {
            focalId: 'top',
            focalX: 0.5,
            focalY: 0.25,
            panX: 0,
            panY: 0,
            faceCount: 0,
            method: 'saliency-vision',
            confidence: 0.2,
        };
    }
}
