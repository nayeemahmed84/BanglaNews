import { describe, it, expect } from 'vitest';
import {
    CARICATURE_STYLES,
    detectFaceRegionFromPixels,
    applyCaricatureToImageData
} from './caricatureFilter';

function createSolidPixels(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }
    return data;
}

describe('caricatureFilter', () => {
    it('exports 3 satire caricature styles', () => {
        expect(CARICATURE_STYLES.map((s) => s.id)).toEqual(['caricature', 'comic', 'bobblehead']);
    });

    it('detects a portrait skin-tone face cluster near its actual center', () => {
        const width = 128;
        const height = 128;
        // Cool dark-blue background
        const pixels = createSolidPixels(width, height, 20, 40, 90);

        // Paint a warm skin-tone face circle centered at (64, 44) with radius 22
        const faceCx = 64;
        const faceCy = 44;
        const faceR = 22;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const dx = x - faceCx;
                const dy = y - faceCy;
                if (dx * dx + dy * dy <= faceR * faceR) {
                    const idx = (y * width + x) * 4;
                    pixels[idx] = 212;
                    pixels[idx + 1] = 158;
                    pixels[idx + 2] = 124;
                    pixels[idx + 3] = 255;
                }
            }
        }

        const region = detectFaceRegionFromPixels(pixels, width, height, 'top');
        expect(region.detected).toBe(true);
        expect(Math.abs(region.cx - faceCx)).toBeLessThan(12);
        expect(Math.abs(region.cy - faceCy)).toBeLessThan(12);
    });

    it('falls back gracefully to focal-point region on non-portrait images', () => {
        const width = 96;
        const height = 96;
        // Pure green landscape — no skin tones
        const pixels = createSolidPixels(width, height, 34, 139, 34);

        const region = detectFaceRegionFromPixels(pixels, width, height, 'top');
        expect(region.detected).toBe(false);
        expect(region.cx).toBeCloseTo(width * 0.5, 1);
        expect(region.cy).toBeLessThan(height * 0.45);
    });

    it('transforms image pixels with caricature warp, cel-shading, and ink outlines across all styles', () => {
        const width = 64;
        const height = 64;
        const pixels = createSolidPixels(width, height, 30, 50, 90);

        // Add a high-contrast portrait circle + eyes so Sobel edges and warps trigger
        for (let y = 14; y < 50; y++) {
            for (let x = 16; x < 48; x++) {
                const idx = (y * width + x) * 4;
                pixels[idx] = 220;
                pixels[idx + 1] = 165;
                pixels[idx + 2] = 130;
            }
        }

        for (const styleOpt of CARICATURE_STYLES) {
            const input = {
                data: new Uint8ClampedArray(pixels),
                width,
                height,
                colorSpace: 'srgb'
            } as ImageData;

            const result = applyCaricatureToImageData(input, { style: styleOpt.id, focalId: 'top' });
            expect(result.width).toBe(width);
            expect(result.height).toBe(height);
            expect(result.data.length).toBe(pixels.length);

            // Output should differ noticeably from the flat input (warp + outlines + quantization)
            let changedPixels = 0;
            let darkInkPixels = 0;
            for (let i = 0; i < result.data.length; i += 4) {
                if (
                    Math.abs(result.data[i] - pixels[i]) > 10 ||
                    Math.abs(result.data[i + 1] - pixels[i + 1]) > 10 ||
                    Math.abs(result.data[i + 2] - pixels[i + 2]) > 10
                ) {
                    changedPixels++;
                }
                if (result.data[i] < 35 && result.data[i + 1] < 35 && result.data[i + 2] < 45) {
                    darkInkPixels++;
                }
            }
            expect(changedPixels).toBeGreaterThan(200);
            expect(darkInkPixels).toBeGreaterThan(20);
        }
    });
});
