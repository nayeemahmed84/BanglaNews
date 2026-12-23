import QRCode from 'qrcode';

export const QR_CENTER_LABEL = 'সূত্র:';

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'ref',
  'ref_src',
]);

/**
 * Detects unresolved Google News RSS redirect wrapper URLs that produce
 * overly dense QR codes and hide the publisher's real domain.
 */
export function isUnresolvedGoogleNewsUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      /(^|\.)news\.google\.com$/i.test(parsed.hostname) &&
      /^\/(rss\/)?articles\//i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export interface QrQualityWarning {
  code: 'google-redirect' | 'dense-matrix';
  message: string;
}

/**
 * Returns a concise Bangla warning when a QR code may be hard to scan
 * or points to an unresolved Google News redirect link.
 */
export function getQrQualityWarning(
  matrix: QrMatrixData | null,
  ratioId?: string
): QrQualityWarning | null {
  if (!matrix) return null;
  if (isUnresolvedGoogleNewsUrl(matrix.url)) {
    return {
      code: 'google-redirect',
      message: 'এটি Google News রিডাইরেক্ট লিংক—কিউআর কোডটি ঘন হতে পারে। মূল সাইটের লিংক পেলে স্ক্যান করা সহজ হবে।'
    };
  }
  if (matrix.size >= 49 || (ratioId === 'landscape' && matrix.size >= 41)) {
    return {
      code: 'dense-matrix',
      message: 'লিংকটি বেশ বড় হওয়ায় কিউআর কোড ঘন হয়েছে। ১:১ বা ৯:১৬ ফরম্যাটে স্ক্যান করা সবচেয়ে ভালো।'
    };
  }
  return null;
}

/**
 * Validates and cleans a news article URL for QR code encoding.
 * Strips noisy tracking parameters so the QR matrix stays less dense and scans faster.
 */
export function normalizeQrNewsUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    const keysToDelete: string[] = [];
    parsed.searchParams.forEach((_value, key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
        keysToDelete.push(key);
      }
    });
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export interface QrMatrixData {
  url: string;
  size: number;
  data: Uint8Array;
  clearStartRow: number;
  clearEndRow: number;
  clearStartCol: number;
  clearEndCol: number;
}

/**
 * Checks whether a module coordinate belongs to one of the three 7x7 finder patterns.
 */
export function isFinderModule(row: number, col: number, size: number): boolean {
  const inTopLeft = row < 7 && col < 7;
  const inTopRight = row < 7 && col >= size - 7;
  const inBottomLeft = row >= size - 7 && col < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

/**
 * Generates a High (H = 30%) error-correction QR matrix with a clean centered
 * cutout region reserved for the Bangla "সূত্র:" pill badge.
 * The cutout occupies ~7-9% of the QR area — well within Level H's 30% recovery budget.
 */
export function createQrMatrix(rawUrl: unknown): QrMatrixData | null {
  const url = normalizeQrNewsUrl(rawUrl);
  if (!url) return null;

  try {
    const qr = QRCode.create(url, { errorCorrectionLevel: 'H' });
    const size = qr.modules.size;
    const data = qr.modules.data;

    // Symmetrical center cutout for "সূত্র:" badge (~34% width x ~22% height ≈ 7.5% area)
    let clearCols = Math.max(7, Math.round(size * 0.34));
    let clearRows = Math.max(5, Math.round(size * 0.22));
    // Match parity with `size` so the cutout is centered on exact module boundaries
    if (clearCols % 2 !== size % 2) clearCols += 1;
    if (clearRows % 2 !== size % 2) clearRows += 1;
    // Cap strictly so we never approach the 30% error correction limit
    clearCols = Math.min(clearCols, Math.floor(size * 0.38));
    clearRows = Math.min(clearRows, Math.floor(size * 0.25));

    const clearStartCol = Math.floor((size - clearCols) / 2);
    const clearEndCol = clearStartCol + clearCols - 1;
    const clearStartRow = Math.floor((size - clearRows) / 2);
    const clearEndRow = clearStartRow + clearRows - 1;

    return {
      url,
      size,
      data,
      clearStartRow,
      clearEndRow,
      clearStartCol,
      clearEndCol,
    };
  } catch {
    return null;
  }
}

export function isModuleDark(matrix: QrMatrixData, row: number, col: number): boolean {
  if (row < 0 || col < 0 || row >= matrix.size || col >= matrix.size) return false;
  return Boolean(matrix.data[row * matrix.size + col]);
}

export function isInCenterCutout(matrix: QrMatrixData, row: number, col: number): boolean {
  return (
    row >= matrix.clearStartRow &&
    row <= matrix.clearEndRow &&
    col >= matrix.clearStartCol &&
    col <= matrix.clearEndCol
  );
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export interface DrawQrBadgeOptions {
  matrix: QrMatrixData;
  x: number;
  y: number;
  size: number;
  sourceName?: string;
  accentColor?: string;
  theme?: 'dark' | 'light';
  fontFamily?: string;
  label?: string;
}

/**
 * Splits a source label into 1–2 balanced lines that fit within `maxWidth` on Canvas.
 */
function wrapQrCaptionLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (ctx.measureText(cleaned).width <= maxWidth) return [cleaned];

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = word;
      if (lines.length === 1) {
        // Put remaining words on line 2 and clamp if needed
        const restIdx = words.indexOf(word);
        let rest = words.slice(restIdx).join(' ');
        while (rest.length > 2 && ctx.measureText(`${rest}…`).width > maxWidth) {
          rest = rest.slice(0, -1).trimEnd();
        }
        if (ctx.measureText(words.slice(restIdx).join(' ')).width > maxWidth) {
          lines.push(`${rest}…`);
        } else {
          lines.push(words.slice(restIdx).join(' '));
        }
        return lines;
      }
    } else {
      current = candidate;
    }
  }

  if (current) lines.push(current);
  return lines.slice(0, 2);
}

/**
 * Computes the total rendered height of a QR badge card (square QR + optional source caption strip).
 */
export function getQrBadgeHeight(
  ctx: CanvasRenderingContext2D,
  size: number,
  sourceName?: string,
  fontFamily = "'Noto Sans Bengali', 'Inter', system-ui, sans-serif"
): number {
  const trimmedSource = String(sourceName || '').trim();
  if (!trimmedSource) return size;

  ctx.save();
  const captionFontSize = size >= 98 ? 9.5 : 8.5;
  ctx.font = `700 ${captionFontSize}px ${fontFamily}`;
  const fullText = `${QR_CENTER_LABEL} ${trimmedSource}`;
  const lines = wrapQrCaptionLines(ctx, fullText, size - 10);
  ctx.restore();

  const lineHeight = Math.round(captionFontSize * 1.3);
  return size + 8 + lines.length * lineHeight;
}

/**
 * Draws a crisp, modern QR code badge card onto a 2D Canvas with rounded finder
 * eyes, high-contrast dark-ink modules, quiet zone padding, a centered Bangla
 * "সূত্র:" pill inside the QR matrix, and an integrated source-name caption strip
 * (e.g. "সূত্র: জাগো নিউজ ২৪") at the bottom of the QR card.
 */
export function drawQrBadgeOnCanvas(
  ctx: CanvasRenderingContext2D,
  options: DrawQrBadgeOptions
): number {
  const {
    matrix,
    x,
    y,
    size,
    sourceName = '',
    accentColor = '#dc2626',
    theme = 'dark',
    fontFamily = "'Noto Sans Bengali', 'Inter', system-ui, sans-serif",
    label = QR_CENTER_LABEL,
  } = options;

  const trimmedSource = String(sourceName || '').trim();
  const captionFontSize = size >= 98 ? 9.5 : 8.5;
  const captionLineHeight = Math.round(captionFontSize * 1.3);

  let captionLines: string[] = [];
  if (trimmedSource) {
    ctx.save();
    ctx.font = `700 ${captionFontSize}px ${fontFamily}`;
    captionLines = wrapQrCaptionLines(ctx, `${label} ${trimmedSource}`, size - 10);
    ctx.restore();
  }

  const captionHeight = captionLines.length > 0 ? 8 + captionLines.length * captionLineHeight : 0;
  const totalHeight = size + captionHeight;

  const cardRadius = Math.max(8, Math.round(size * 0.11));
  const quietPadding = Math.max(6, Math.round(size * 0.075));
  const qrArea = size - quietPadding * 2;
  const cell = qrArea / matrix.size;
  const qrX = x + quietPadding;
  const qrY = y + quietPadding;

  ctx.save();

  // Outer white card with subtle shadow & crisp border
  ctx.shadowColor = theme === 'light' ? 'rgba(15, 23, 42, 0.12)' : 'rgba(2, 6, 23, 0.45)';
  ctx.shadowBlur = theme === 'light' ? 10 : 14;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 4;

  ctx.fillStyle = '#ffffff';
  drawRoundedRectPath(ctx, x, y, size, totalHeight, cardRadius);
  ctx.fill();

  // Reset shadow before drawing border & crisp QR modules
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  // Optional subtle tinted footer strip inside the card for the source name
  if (captionHeight > 0) {
    ctx.save();
    drawRoundedRectPath(ctx, x, y, size, totalHeight, cardRadius);
    ctx.clip();

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(x, y + size, size, captionHeight);

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 6, y + size + 0.5);
    ctx.lineTo(x + size - 6, y + size + 0.5);
    ctx.stroke();

    ctx.font = `700 ${captionFontSize}px ${fontFamily}`;
    ctx.textBaseline = 'middle';
    const startTextY = y + size + 4 + captionLineHeight / 2;

    captionLines.forEach((line, idx) => {
      const lineY = startTextY + idx * captionLineHeight;
      if (idx === 0 && line.startsWith(label)) {
        const prefix = label;
        const rest = line.slice(prefix.length);
        const totalW = ctx.measureText(line).width;
        const startX = x + (size - totalW) / 2;
        ctx.textAlign = 'left';
        ctx.fillStyle = accentColor;
        ctx.fillText(prefix, startX, lineY);
        ctx.fillStyle = '#0f172a';
        ctx.fillText(rest, startX + ctx.measureText(prefix).width, lineY);
      } else {
        ctx.textAlign = 'center';
        ctx.fillStyle = '#0f172a';
        ctx.fillText(line, x + size / 2, lineY);
      }
    });

    ctx.restore();
  }

  ctx.strokeStyle = theme === 'light' ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = theme === 'light' ? 1 : 1.25;
  drawRoundedRectPath(ctx, x + 0.5, y + 0.5, size - 1, totalHeight - 1, cardRadius);
  ctx.stroke();

  // Draw the 3 rounded finder patterns
  const finderOrigins: Array<[number, number]> = [
    [0, 0],
    [0, matrix.size - 7],
    [matrix.size - 7, 0],
  ];
  for (const [fRow, fCol] of finderOrigins) {
    const fx = qrX + fCol * cell;
    const fy = qrY + fRow * cell;
    const outerSize = 7 * cell;
    const middleSize = 5 * cell;
    const innerSize = 3 * cell;

    ctx.fillStyle = '#0f172a';
    drawRoundedRectPath(ctx, fx, fy, outerSize, outerSize, cell * 1.4);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    drawRoundedRectPath(ctx, fx + cell, fy + cell, middleSize, middleSize, cell * 0.9);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    drawRoundedRectPath(ctx, fx + 2 * cell, fy + 2 * cell, innerSize, innerSize, cell * 0.65);
    ctx.fill();
  }

  // Draw data modules (skipping finder patterns & center cutout)
  ctx.fillStyle = '#0f172a';
  const dotRadius = Math.min(cell * 0.34, 1.1);
  // Slight overlap epsilon prevents hairline anti-aliasing gaps between adjacent modules
  const moduleDrawSize = cell + 0.15;
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (isFinderModule(row, col, matrix.size)) continue;
      if (isInCenterCutout(matrix, row, col)) continue;
      if (!isModuleDark(matrix, row, col)) continue;

      const mx = qrX + col * cell;
      const my = qrY + row * cell;
      if (dotRadius >= 0.45) {
        drawRoundedRectPath(ctx, mx, my, moduleDrawSize, moduleDrawSize, dotRadius);
        ctx.fill();
      } else {
        ctx.fillRect(mx, my, moduleDrawSize, moduleDrawSize);
      }
    }
  }

  // Draw centered "সূত্র:" pill badge inside the cleared center zone
  const cutoutX = qrX + matrix.clearStartCol * cell;
  const cutoutY = qrY + matrix.clearStartRow * cell;
  const cutoutW = (matrix.clearEndCol - matrix.clearStartCol + 1) * cell;
  const cutoutH = (matrix.clearEndRow - matrix.clearStartRow + 1) * cell;

  // White halo keeps clean separation from surrounding modules
  const haloPad = Math.max(1.2, cell * 0.55);
  ctx.fillStyle = '#ffffff';
  drawRoundedRectPath(
    ctx,
    cutoutX - haloPad * 0.35,
    cutoutY - haloPad * 0.35,
    cutoutW + haloPad * 0.7,
    cutoutH + haloPad * 0.7,
    cutoutH * 0.45
  );
  ctx.fill();

  const pillInsetX = Math.max(1.2, cell * 0.45);
  const pillInsetY = Math.max(1.0, cell * 0.35);
  const pillX = cutoutX + pillInsetX;
  const pillY = cutoutY + pillInsetY;
  const pillW = Math.max(10, cutoutW - pillInsetX * 2);
  const pillH = Math.max(8, cutoutH - pillInsetY * 2);

  // Dark slate pill with subtle accent stroke for universal contrast & editorial polish
  ctx.fillStyle = '#0f172a';
  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, pillH * 0.42);
  ctx.fill();

  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1, pillH * 0.42);
  ctx.stroke();

  // Crisp centered Bangla label "সূত্র:"
  const fontSize = Math.max(7.5, Math.min(11, Math.round(pillH * 0.68 * 10) / 10));
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${fontSize}px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.5);

  ctx.restore();
  return totalHeight;
}
