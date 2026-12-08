import { describe, it, expect, vi } from 'vitest';
import {
  createQrMatrix,
  drawQrBadgeOnCanvas,
  isFinderModule,
  isInCenterCutout,
  normalizeQrNewsUrl,
  QR_CENTER_LABEL,
} from './qrCodeUtils';

describe('qrCodeUtils', () => {
  it('validates and cleans news URLs by stripping tracking query parameters', () => {
    expect(normalizeQrNewsUrl('')).toBeNull();
    expect(normalizeQrNewsUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeQrNewsUrl('not-a-url')).toBeNull();

    const cleaned = normalizeQrNewsUrl(
      'https://www.prothomalo.com/bangladesh/news-123?id=42&utm_source=fb&fbclid=xyz999'
    );
    expect(cleaned).toBe('https://www.prothomalo.com/bangladesh/news-123?id=42');
  });

  it('generates a Level-H QR matrix with a bounded centered cutout well below 30% area', () => {
    const matrix = createQrMatrix('https://www.prothomalo.com/bangladesh/dhaka-rain-update');
    expect(matrix).not.toBeNull();
    if (!matrix) return;

    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(isFinderModule(0, 0, matrix.size)).toBe(true);
    expect(isFinderModule(0, matrix.size - 1, matrix.size)).toBe(true);
    expect(isFinderModule(matrix.size - 1, 0, matrix.size)).toBe(true);
    expect(isFinderModule(Math.floor(matrix.size / 2), Math.floor(matrix.size / 2), matrix.size)).toBe(
      false
    );

    const cutoutCols = matrix.clearEndCol - matrix.clearStartCol + 1;
    const cutoutRows = matrix.clearEndRow - matrix.clearStartRow + 1;
    const areaRatio = (cutoutCols * cutoutRows) / (matrix.size * matrix.size);
    // Must stay well under Level H 30% error-correction capacity for reliable scanning
    expect(areaRatio).toBeGreaterThan(0.03);
    expect(areaRatio).toBeLessThan(0.15);

    const center = Math.floor(matrix.size / 2);
    expect(isInCenterCutout(matrix, center, center)).toBe(true);
  });

  it('draws the QR badge with centered Bangla সূত্র: label and source name caption on Canvas 2D', () => {
    const matrix = createQrMatrix('https://www.thedailystar.net/news/bangladesh');
    expect(matrix).not.toBeNull();
    if (!matrix) return;

    const fillText = vi.fn();
    const fill = vi.fn();
    const stroke = vi.fn();
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 5 })),
      fill,
      stroke,
      fillRect: vi.fn(),
      fillText,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    const renderedHeight = drawQrBadgeOnCanvas(mockCtx, {
      matrix,
      x: 420,
      y: 380,
      size: 92,
      sourceName: 'জাগো নিউজ ২৪',
      accentColor: '#dc2626',
      theme: 'dark',
    });

    expect(renderedHeight).toBeGreaterThan(92);
    expect(fill).toHaveBeenCalled();
    expect(stroke).toHaveBeenCalled();
    expect(fillText).toHaveBeenCalledWith(QR_CENTER_LABEL, expect.any(Number), expect.any(Number));
    const drawnTexts = fillText.mock.calls.map((c) => String(c[0])).join(' ').replace(/\s+/g, ' ');
    expect(drawnTexts).toContain('জাগো নিউজ ২৪');
  });
});
