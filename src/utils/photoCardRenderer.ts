import {
  type AspectRatioOption,
  DEFAULT_BRAND_NAME,
  type HighlightStyleId,
  PHOTO_CARD_SANS_FONT,
  PHOTO_CARD_SERIF_FONT,
  type PhotoMoodId,
  type QrPlacementId,
  clampPhotoPan,
  extractKeyPoints,
  getContrastInk,
  getHeadlineFontSize,
  getPhotoFrameHeightRatio,
  getPhotoMoodFilter,
  getStorySafeZoneInsets,
  getSummaryFontSize,
  hexToRgba,
  parseHeadlineSegments,
  resolveFocalPosition,
} from './photoCardUtils';
import { createQrMatrix, drawQrBadgeOnCanvas, getQrBadgeHeight } from './qrCodeUtils';

export interface PhotoCardRenderOptions {
  template: string;
  ratio: AspectRatioOption;
  title: string;
  summary?: string;
  showSummary?: boolean;
  imageUrl?: string | null;
  hasUsableImage: boolean;
  focalId: string;
  photoZoom?: number;
  photoPanX?: number;
  photoPanY?: number;
  source: string;
  sourceColor: string;
  category: string;
  formattedDate: string;
  highlightEnabled: boolean;
  highlightStyle?: HighlightStyleId;
  photoMood?: PhotoMoodId;
  qrPlacement?: QrPlacementId;
  headlineScale?: number;
  showCategory: boolean;
  showCta: boolean;
  ctaText: string;
  articleUrl?: string | null;
  showQr?: boolean;
  showBrand?: boolean;
  brandName?: string;
}

const FONT_FAMILY = PHOTO_CARD_SANS_FONT;
const SERIF_FONT_FAMILY = PHOTO_CARD_SERIF_FONT;

function loadImage(src: string, timeoutMs = 4000): Promise<HTMLImageElement | null> {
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

function drawRoundedRect(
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

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  focalXRatio: number,
  focalYRatio: number,
  radius = 0,
  zoom = 1,
  panX = 0,
  panY = 0,
  filterCss = 'none'
) {
  ctx.save();
  if (radius > 0) {
    drawRoundedRect(ctx, dx, dy, dw, dh, radius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(dx, dy, dw, dh);
    ctx.clip();
  }

  const safeZoom = Number.isFinite(zoom) ? Math.max(1, Math.min(3, zoom)) : 1;
  const safePanX = clampPhotoPan(panX, safeZoom);
  const safePanY = clampPhotoPan(panY, safeZoom);

  if (safeZoom !== 1 || safePanX !== 0 || safePanY !== 0) {
    const cx = dx + dw / 2;
    const cy = dy + dh / 2;
    ctx.translate(cx + (safePanX / 100) * dw, cy + (safePanY / 100) * dh);
    ctx.scale(safeZoom, safeZoom);
    ctx.translate(-cx, -cy);
  }

  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = dw / dh;
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;

  if (imgRatio > boxRatio) {
    sw = img.naturalHeight * boxRatio;
    sx = (img.naturalWidth - sw) * focalXRatio;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) * focalYRatio;
  }

  if (filterCss && filterCss !== 'none' && 'filter' in ctx) {
    ctx.filter = filterCss;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  if ('filter' in ctx) {
    ctx.filter = 'none';
  }
  ctx.restore();
}

function drawPaperTexture(ctx: CanvasRenderingContext2D, W: number, H: number) {
  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.028)';
  const step = 14;
  for (let y = 8; y < H; y += step) {
    const offsetX = ((y / step) % 2) * (step / 2);
    for (let x = 8 + offsetX; x < W; x += step) {
      ctx.fillRect(x, y, 1.2, 1.2);
    }
  }
  ctx.restore();
}

function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  color: string,
  lineWidth = 2.5
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'square';
  const corners: Array<Array<[number, number]>> = [
    [[x, y + len], [x, y], [x + len, y]],
    [[x + w - len, y], [x + w, y], [x + w, y + len]],
    [[x, y + h - len], [x, y + h], [x + len, y + h]],
    [[x + w - len, y + h], [x + w, y + h], [x + w, y + h - len]],
  ];
  for (const pts of corners) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.stroke();
  }
  ctx.restore();
}

interface StyledWord {
  text: string;
  highlight: boolean;
}

function layoutHeadlineLines(
  ctx: CanvasRenderingContext2D,
  title: string,
  highlightEnabled: boolean,
  maxWidth: number | ((lineIndex: number) => number),
  maxLines: number
): StyledWord[][] {
  const getMaxWidth = typeof maxWidth === 'function' ? maxWidth : () => maxWidth;
  const segments = parseHeadlineSegments(title, highlightEnabled);
  const words: StyledWord[] = [];
  for (const seg of segments) {
    const tokens = seg.text.split(/(\s+)/).filter((t) => t.length > 0);
    for (const token of tokens) {
      words.push({ text: token, highlight: seg.highlight });
    }
  }

  const lines: StyledWord[][] = [];
  let currentLine: StyledWord[] = [];
  let currentWidth = 0;
  let truncated = false;

  for (const word of words) {
    const isSpace = /^\s+$/.test(word.text);
    if (isSpace && currentLine.length === 0) continue;

    const lineMaxW = getMaxWidth(lines.length);
    const w = ctx.measureText(word.text).width;
    if (currentLine.length > 0 && currentWidth + w > lineMaxW && !isSpace) {
      lines.push(currentLine);
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
      currentLine = [word];
      currentWidth = w;
    } else {
      currentLine.push(word);
      currentWidth += w;
    }
  }

  if (!truncated && currentLine.length > 0 && lines.length < maxLines) {
    lines.push(currentLine);
  }

  if (truncated && lines.length > 0) {
    const lastIdx = lines.length - 1;
    const lastLineMaxW = getMaxWidth(lastIdx);
    const lastLine = [...lines[lastIdx]];

    // Trim trailing whitespace & punctuation before appending ellipsis
    while (lastLine.length > 0 && /^[\s,;:\-–—]+$/.test(lastLine[lastLine.length - 1].text)) {
      lastLine.pop();
    }
    const measureLine = (arr: StyledWord[]) =>
      ctx.measureText(arr.map((w) => w.text).join('').trimEnd() + '…').width;

    while (lastLine.length > 1 && measureLine(lastLine) > lastLineMaxW) {
      lastLine.pop();
      while (lastLine.length > 0 && /^[\s,;:\-–—]+$/.test(lastLine[lastLine.length - 1].text)) {
        lastLine.pop();
      }
    }

    const lastHighlight = lastLine.length > 0 ? lastLine[lastLine.length - 1].highlight : false;
    if (lastLine.length > 0) {
      const lastToken = lastLine[lastLine.length - 1];
      let trimmed = lastToken.text.replace(/[,;:\-–—\s]+$/, '');
      if (lastLine.length === 1) {
        while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > lastLineMaxW) {
          trimmed = trimmed.slice(0, -1).replace(/[,;:\-–—\s]+$/, '');
        }
      }
      lastLine[lastLine.length - 1] = { ...lastToken, text: `${trimmed}…` };
    } else {
      lastLine.push({ text: '…', highlight: lastHighlight });
    }
    lines[lastIdx] = lastLine;
  }

  return lines;
}

function drawHeadlineLines(
  ctx: CanvasRenderingContext2D,
  lines: StyledWord[][],
  x: number,
  startY: number,
  lineHeight: number,
  normalColor: string,
  highlightColor: string,
  align: 'left' | 'center' = 'left',
  highlightStyle: HighlightStyleId = 'color',
  pillBgColor?: string
): number {
  ctx.textBaseline = 'top';
  const pillFill = pillBgColor || highlightColor;
  const pillInk = getContrastInk(pillFill);
  let y = startY;
  for (const line of lines) {
    const lineText = line.map((w) => w.text).join('').trimEnd();
    const totalW = ctx.measureText(lineText).width;
    let cursorX = align === 'center' ? x - totalW / 2 : x;

    // Group contiguous highlighted runs so pill/underline spans smoothly across phrases
    let i = 0;
    while (i < line.length) {
      const isHighlight = line[i].highlight;
      let runEnd = i + 1;
      while (runEnd < line.length && line[runEnd].highlight === isHighlight) {
        runEnd++;
      }
      const runText = line
        .slice(i, runEnd)
        .map((w) => w.text)
        .join('');
      const runW = ctx.measureText(runText).width;
      const trimmedRunW = ctx.measureText(runText.trimEnd()).width;

      if (isHighlight && trimmedRunW > 0) {
        if (highlightStyle === 'pill') {
          ctx.save();
          ctx.fillStyle = pillFill;
          drawRoundedRect(ctx, cursorX - 4, y - 2, trimmedRunW + 8, lineHeight - 6, 6);
          ctx.fill();
          ctx.restore();
          ctx.fillStyle = pillInk;
        } else if (highlightStyle === 'underline') {
          ctx.save();
          ctx.fillStyle = highlightColor;
          drawRoundedRect(ctx, cursorX, y + lineHeight - 10, trimmedRunW, 4, 2);
          ctx.fill();
          ctx.restore();
          ctx.fillStyle = normalColor;
        } else {
          ctx.fillStyle = highlightColor;
        }
      } else {
        ctx.fillStyle = normalColor;
      }

      ctx.fillText(runText, cursorX, y);
      cursorX += runW;
      i = runEnd;
    }
    y += lineHeight;
  }
  return y;
}

function layoutPlainTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number | ((lineIndex: number) => number),
  maxLines: number
): string[] {
  const getMaxWidth = typeof maxWidth === 'function' ? maxWidth : () => maxWidth;
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned || maxLines <= 0) return [];

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';
  let truncated = false;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    const lineMaxW = getMaxWidth(lines.length);
    if (current && ctx.measureText(candidate).width > lineMaxW) {
      lines.push(current);
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
      current = word;
    } else {
      current = candidate;
    }
  }

  if (!truncated && current && lines.length < maxLines) {
    lines.push(current);
  }

  if (truncated && lines.length > 0) {
    const lastLineMaxW = getMaxWidth(lines.length - 1);
    let last = lines[lines.length - 1].replace(/[,;:\-–—\s]+$/, '');
    while (last.length > 1 && ctx.measureText(`${last}…`).width > lastLineMaxW) {
      const lastSpace = last.lastIndexOf(' ');
      last = lastSpace > 0 ? last.slice(0, lastSpace) : last.slice(0, -1);
      last = last.replace(/[,;:\-–—\s]+$/, '');
    }
    lines[lines.length - 1] = `${last}…`;
  }

  return lines;
}

function drawPlainTextLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  startY: number,
  lineHeight: number,
  color: string,
  align: 'left' | 'center' = 'left'
): number {
  ctx.textBaseline = 'top';
  ctx.fillStyle = color;
  let y = startY;
  for (const line of lines) {
    const drawX = align === 'center' ? x - ctx.measureText(line).width / 2 : x;
    ctx.fillText(line, drawX, y);
    y += lineHeight;
  }
  return y;
}

function drawBrandMark(
  ctx: CanvasRenderingContext2D,
  iconImg: HTMLImageElement | null,
  x: number,
  y: number,
  variant: 'light' | 'dark',
  brandName: string = DEFAULT_BRAND_NAME
) {
  const iconSize = 24;
  if (iconImg) {
    ctx.save();
    drawRoundedRect(ctx, x, y, iconSize, iconSize, 6);
    ctx.clip();
    ctx.drawImage(iconImg, x, y, iconSize, iconSize);
    ctx.restore();
  } else {
    ctx.fillStyle = '#006a4e';
    drawRoundedRect(ctx, x, y, iconSize, iconSize, 6);
    ctx.fill();
  }
  ctx.fillStyle = variant === 'dark' ? '#0f172a' : '#f8fafc';
  ctx.font = `700 15px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(brandName || DEFAULT_BRAND_NAME, x + iconSize + 8, y + iconSize / 2 + 1);
}

/**
 * Deterministic native HTML5 Canvas 2D Photo Card renderer.
 * Renders crisp Bangla typography using the browser's native HarfBuzz/DirectWrite shaper
 * at exact 1080p+ social-media dimensions without html2canvas.
 */
export async function renderPhotoCardToCanvas(
  options: PhotoCardRenderOptions
): Promise<HTMLCanvasElement> {
  const {
    template,
    ratio,
    title,
    summary = '',
    showSummary = false,
    imageUrl,
    hasUsableImage,
    focalId,
    photoZoom = 1,
    photoPanX = 0,
    photoPanY = 0,
    source,
    sourceColor,
    category,
    formattedDate,
    highlightEnabled,
    highlightStyle = 'color',
    photoMood = 'natural',
    qrPlacement = 'auto',
    headlineScale = 0,
    showCategory,
    showCta,
    ctaText,
    articleUrl = null,
    showQr = false,
    showBrand = true,
    brandName = DEFAULT_BRAND_NAME,
  } = options;

  const trimmedBrand = brandName.trim() || DEFAULT_BRAND_NAME;
  const trimmedSummary = showSummary ? String(summary || '').trim() : '';
  const hasSummary = trimmedSummary.length > 0;
  const qrMatrix = showQr && articleUrl ? createQrMatrix(articleUrl) : null;
  const hasQr = Boolean(qrMatrix);
  const moodFilter = getPhotoMoodFilter(photoMood);
  const safeZones = getStorySafeZoneInsets(ratio.id);

  const scale = ratio.exportScale || 3;
  const W = ratio.width;
  const H = ratio.height;
  const accent = sourceColor || '#dc2626';
  const accentInk = getContrastInk(accent);
  const focalPos = resolveFocalPosition(focalId);
  const focalX = focalPos.xRatio;
  const focalY = focalPos.yRatio;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ক্যানভাস কনটেক্সট তৈরি করা যায়নি');
  }

  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const [photoImg, iconImg] = await Promise.all([
    hasUsableImage && imageUrl ? loadImage(imageUrl) : Promise.resolve(null),
    showBrand ? loadImage('/icon.png', 1500) : Promise.resolve(null),
  ]);

  const headlineFontSize = getHeadlineFontSize(title, template, ratio.id, hasSummary, headlineScale);
  const lineHeightMultiplier =
    template === 'quote-card' ? 1.46 : template === 'editorial-light' ? 1.42 : 1.38;
  const headlineLineHeight = Math.round(headlineFontSize * lineHeightMultiplier);
  const summaryFontSize = getSummaryFontSize(template, ratio.id);
  const summaryLineHeight = Math.round(summaryFontSize * 1.54);

  if (template === 'editorial-light') {
    // Warm cream print editorial background + subtle paper grain
    ctx.fillStyle = '#faf8f3';
    ctx.fillRect(0, 0, W, H);
    drawPaperTexture(ctx, W, H);

    // Top accent bar (matches preview linear-gradient)
    const topGrad = ctx.createLinearGradient(0, 0, W, 0);
    topGrad.addColorStop(0, accent);
    topGrad.addColorStop(0.65, accent);
    topGrad.addColorStop(1, '#0f172a');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 6);

    const headerY = 18 + Math.round(safeZones.top * 0.45);
    // Header
    if (showBrand) {
      drawBrandMark(ctx, iconImg, 28, headerY, 'dark', trimmedBrand);
    }
    ctx.fillStyle = '#64748b';
    ctx.font = `600 12.5px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 28 - dateW, headerY + 12);

    // Subtle double editorial rule under header
    const ruleY = headerY + 32;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(28, ruleY);
    ctx.lineTo(W - 28, ruleY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(28, ruleY + 3);
    ctx.lineTo(W - 28, ruleY + 3);
    ctx.stroke();

    // Crisp print-style photo box (5px corners)
    const mediaX = 28;
    const mediaY = ruleY + 12;
    const mediaW = W - 56;
    const mediaHeightRatio = getPhotoFrameHeightRatio('editorial-light', ratio.id, hasSummary);
    const mediaH = Math.round(H * mediaHeightRatio);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalX, focalY, 5, photoZoom, photoPanX, photoPanY, moodFilter);
    } else {
      ctx.fillStyle = '#e2e8f0';
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 5);
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.font = `700 22px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const fallback = source || trimmedBrand;
      const fw = ctx.measureText(fallback).width;
      ctx.fillText(fallback, mediaX + (mediaW - fw) / 2, mediaY + mediaH / 2);
    }
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, mediaX + 0.5, mediaY + 0.5, mediaW - 1, mediaH - 1, 5);
    ctx.stroke();

    const useFooterQr = hasQr && qrPlacement === 'footer';
    const useCornerQr = hasQr && !useFooterQr;
    const showEditorialFooter = !hasQr || showCta || useFooterQr;
    const editorialQrSize = useFooterQr
      ? 72
      : ratio.id === 'landscape' || ratio.id === 'story'
        ? 98
        : 90;
    const editorialQrHeight = qrMatrix
      ? getQrBadgeHeight(ctx, editorialQrSize, source, FONT_FAMILY)
      : 0;
    const footerH = useFooterQr ? Math.max(92, editorialQrHeight + 18) : 44;
    const footerBottomPad = Math.round(safeZones.bottom * 0.4);
    const footerY = showEditorialFooter ? H - footerH - footerBottomPad : H - 16 - footerBottomPad;

    const editorialQrX = mediaX + mediaW - editorialQrSize - 12;
    const editorialQrY = mediaY + mediaH - Math.round(editorialQrHeight * 0.52);
    const editorialQrBottomY = editorialQrY + editorialQrHeight;
    const editorialFullW = W - 56;
    const editorialNarrowW = editorialFullW - (editorialQrSize + 24);

    let cursorY = mediaY + mediaH + 18;
    if (showCategory && category) {
      ctx.fillStyle = accent;
      ctx.fillRect(28, cursorY + 3, 4, 15);
      ctx.fillStyle = accent;
      ctx.font = `700 13px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(category, 40, cursorY + 2);
      cursorY += 24;
    }

    const headlineStartY = cursorY;
    ctx.font = `700 ${headlineFontSize}px ${SERIF_FONT_FAMILY}`;
    const lines = layoutHeadlineLines(
      ctx,
      title,
      highlightEnabled,
      (lineIdx) =>
        useCornerQr && headlineStartY + lineIdx * headlineLineHeight < editorialQrBottomY + 8
          ? editorialNarrowW
          : editorialFullW,
      hasSummary ? 3 : 4
    );
    const afterHeadlineY = drawHeadlineLines(
      ctx,
      lines,
      28,
      headlineStartY,
      headlineLineHeight,
      '#0f172a',
      accent,
      'left',
      highlightStyle,
      accent
    );

    if (hasSummary) {
      const summaryStartY = afterHeadlineY + 8;
      const availableH = footerY - 12 - summaryStartY;
      const maxFitLines = Math.floor(availableH / summaryLineHeight);
      const maxLines = Math.min(ratio.id === 'story' ? 6 : 5, Math.max(0, maxFitLines));
      if (maxLines > 0) {
        ctx.font = `500 ${summaryFontSize}px ${FONT_FAMILY}`;
        const summaryLines = layoutPlainTextLines(
          ctx,
          trimmedSummary,
          (lineIdx) =>
            useCornerQr && summaryStartY + lineIdx * summaryLineHeight < editorialQrBottomY + 6
              ? editorialNarrowW
              : editorialFullW,
          maxLines
        );
        drawPlainTextLines(ctx, summaryLines, 28, summaryStartY, summaryLineHeight, '#334155');
      }
    }

    if (useCornerQr && qrMatrix) {
      const cardRadius = Math.max(6, Math.round(editorialQrSize * 0.08));
      ctx.fillStyle = '#faf8f3';
      drawRoundedRect(
        ctx,
        editorialQrX - 3,
        editorialQrY - 3,
        editorialQrSize + 6,
        editorialQrHeight + 6,
        cardRadius + 3
      );
      ctx.fill();

      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: editorialQrX,
        y: editorialQrY,
        size: editorialQrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'light',
        fontFamily: FONT_FAMILY,
      });
    }

    if (showEditorialFooter) {
      ctx.fillStyle = '#f1ede4';
      ctx.fillRect(0, footerY - 8, W, H - (footerY - 8));
      ctx.strokeStyle = '#dfd8ca';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(28, footerY - 8);
      ctx.lineTo(W - 28, footerY - 8);
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      if (!hasQr) {
        const leftFooter = source ? `সংবাদ সূত্র: ${source}` : 'বাংলা সংবাদ সংগ্রাহক';
        ctx.fillText(leftFooter, 28, footerY + 14);
      }
      if (showCta) {
        const ctaW = ctx.measureText(ctaText).width;
        const ctaX = hasQr ? 28 : W - 28 - ctaW;
        const ctaY = useFooterQr ? footerY + footerH / 2 - 6 : footerY + 14;
        ctx.fillText(ctaText, ctaX, ctaY);
      }
      if (useFooterQr && qrMatrix) {
        drawQrBadgeOnCanvas(ctx, {
          matrix: qrMatrix,
          x: W - 28 - editorialQrSize,
          y: footerY + Math.round((footerH - editorialQrHeight) / 2) - 4,
          size: editorialQrSize,
          sourceName: source,
          accentColor: accent,
          theme: 'light',
          fontFamily: FONT_FAMILY,
        });
      }
    }
    return canvas;
  }

  if (template === 'breaking-band') {
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, '#111827');
    bgGrad.addColorStop(0.65, '#0b1120');
    bgGrad.addColorStop(1, '#172033');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Top-right diagonal hazard stripes
    ctx.save();
    ctx.beginPath();
    ctx.rect(W - 140, 0, 140, 10);
    ctx.clip();
    for (let sx = W - 160; sx < W + 20; sx += 28) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(sx, 10);
      ctx.lineTo(sx + 10, 0);
      ctx.lineTo(sx + 24, 0);
      ctx.lineTo(sx + 14, 10);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(sx + 14, 10);
      ctx.lineTo(sx + 24, 0);
      ctx.lineTo(sx + 38, 0);
      ctx.lineTo(sx + 28, 10);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    const topPad = Math.round(safeZones.top * 0.45);
    const badgeLabel = showCategory && category ? category : 'সর্বশেষ';
    ctx.font = `700 13px ${FONT_FAMILY}`;
    const badgeW = ctx.measureText(badgeLabel).width + 32;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, 24, 20 + topPad, badgeW, 28, 4);
    ctx.fill();
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(38, 34 + topPad, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeLabel, 48, 34 + topPad);

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 12px ${FONT_FAMILY}`;
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 24 - dateW, 34 + topPad);

    // Media
    const mediaX = 24;
    const mediaY = 60 + topPad;
    const mediaW = W - 48;
    const mediaHeightRatio = getPhotoFrameHeightRatio('breaking-band', ratio.id, hasSummary);
    const mediaH = Math.round(H * mediaHeightRatio);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalX, focalY, 6, photoZoom, photoPanX, photoPanY, moodFilter);
    } else {
      ctx.fillStyle = '#1e293b';
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 6);
      ctx.fill();
    }
    const stripeGrad = ctx.createLinearGradient(mediaX, 0, mediaX + mediaW, 0);
    stripeGrad.addColorStop(0, accent);
    stripeGrad.addColorStop(1, '#facc15');
    ctx.fillStyle = stripeGrad;
    ctx.fillRect(mediaX, mediaY + mediaH - 5, mediaW, 5);

    const useFooterQr = hasQr && qrPlacement === 'footer';
    const useCornerQr = hasQr && !useFooterQr;
    const breakingQrSize = useFooterQr
      ? 68
      : ratio.id === 'landscape' || ratio.id === 'story'
        ? 98
        : 90;
    const breakingQrHeight = qrMatrix
      ? getQrBadgeHeight(ctx, breakingQrSize, source, FONT_FAMILY)
      : 0;
    const footerBarH = useFooterQr ? Math.max(88, breakingQrHeight + 16) : 50;
    const footerY = H - footerBarH - Math.round(safeZones.bottom * 0.35);
    const breakingQrX = mediaX + mediaW - breakingQrSize - 12;
    const breakingQrY = mediaY + mediaH - Math.round(breakingQrHeight * 0.52);
    const breakingQrBottomY = breakingQrY + breakingQrHeight;
    const breakingFullW = W - 48;
    const breakingNarrowW = breakingFullW - (breakingQrSize + 24);
    const bodyY = mediaY + mediaH + 18;
    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const lines = layoutHeadlineLines(
      ctx,
      title,
      highlightEnabled,
      (lineIdx) =>
        useCornerQr && bodyY + lineIdx * headlineLineHeight < breakingQrBottomY + 8
          ? breakingNarrowW
          : breakingFullW,
      hasSummary ? 3 : 4
    );
    let bodyCursorY = drawHeadlineLines(
      ctx,
      lines,
      24,
      bodyY,
      headlineLineHeight,
      '#f8fafc',
      '#fbbf24',
      'left',
      highlightStyle,
      '#facc15'
    );

    if (hasSummary) {
      const summaryStartY = bodyCursorY + 8;
      const ctaReserve = showCta ? 26 : 0;
      const availableH = footerY - 12 - ctaReserve - summaryStartY;
      const maxFitLines = Math.floor(availableH / summaryLineHeight);
      const targetMax = ratio.id === 'portrait' || ratio.id === 'story' ? 4 : 3;
      const maxLines = Math.min(targetMax, Math.max(0, maxFitLines));
      if (maxLines > 0) {
        ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
        const summaryLines = layoutPlainTextLines(
          ctx,
          trimmedSummary,
          (lineIdx) =>
            useCornerQr && summaryStartY + lineIdx * summaryLineHeight < breakingQrBottomY + 6
              ? breakingNarrowW
              : breakingFullW,
          maxLines
        );
        bodyCursorY = drawPlainTextLines(
          ctx,
          summaryLines,
          24,
          summaryStartY,
          summaryLineHeight,
          '#cbd5e1'
        );
      }
    }

    if (showCta) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `500 13px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(ctaText, 24, Math.min(bodyCursorY + 8, footerY - 24));
    }

    if (useCornerQr && qrMatrix) {
      const cardRadius = Math.max(6, Math.round(breakingQrSize * 0.08));
      ctx.fillStyle = '#0b1120';
      drawRoundedRect(
        ctx,
        breakingQrX - 3,
        breakingQrY - 3,
        breakingQrSize + 6,
        breakingQrHeight + 6,
        cardRadius + 3
      );
      ctx.fill();

      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: breakingQrX,
        y: breakingQrY,
        size: breakingQrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    }

    ctx.fillStyle = accent;
    ctx.fillRect(0, footerY, W, H - footerY);
    if (showBrand) {
      const brandY = footerY + Math.round((footerBarH - 24) / 2);
      drawBrandMark(
        ctx,
        iconImg,
        24,
        brandY,
        accentInk === '#0f172a' ? 'dark' : 'light',
        trimmedBrand
      );
    }
    if (useFooterQr && qrMatrix) {
      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: W - 24 - breakingQrSize,
        y: footerY + Math.round((footerBarH - breakingQrHeight) / 2),
        size: breakingQrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    } else if (source && !hasQr) {
      ctx.font = `700 13px ${FONT_FAMILY}`;
      const srcLabel = `সূত্র: ${source}`;
      const sw = ctx.measureText(srcLabel).width;
      const pillW = sw + 20;
      const pillH = 26;
      const pillX = W - 24 - pillW;
      const pillY = footerY + Math.round((footerBarH - pillH) / 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 6);
      ctx.fill();
      ctx.fillStyle = '#fef2f2';
      ctx.textBaseline = 'middle';
      ctx.fillText(srcLabel, pillX + 10, pillY + pillH / 2 + 0.5);
    }
    return canvas;
  }

  if (template === 'split-magazine') {
    const isLandscape = ratio.id === 'landscape';
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, W, H);

    const mediaW = isLandscape ? Math.round(W * 0.5) : W;
    const mediaH = isLandscape ? H : Math.round(H * 0.48);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, 0, 0, mediaW, mediaH, focalX, focalY, 0, photoZoom, photoPanX, photoPanY, moodFilter);
    } else {
      const fGrad = ctx.createLinearGradient(0, 0, mediaW, mediaH);
      fGrad.addColorStop(0, '#1e293b');
      fGrad.addColorStop(1, '#020617');
      ctx.fillStyle = fGrad;
      ctx.fillRect(0, 0, mediaW, mediaH);
    }

    // Crisp accent divider between photo & editorial panel
    ctx.fillStyle = accent;
    if (isLandscape) {
      ctx.fillRect(mediaW - 3, 0, 6, H);
    } else {
      ctx.fillRect(0, mediaH - 3, W, 6);
    }

    const panelX = isLandscape ? mediaW + 28 : 28;
    const panelY = isLandscape ? 28 : mediaH + 22 + Math.round(safeZones.top * 0.1);
    const panelW = isLandscape ? W - mediaW - 56 : W - 56;
    const panelBottom = H - 24 - Math.round(safeZones.bottom * 0.3);

    // Subtle radial glow inside typography panel
    const glow = ctx.createRadialGradient(
      isLandscape ? W - 80 : W * 0.85,
      isLandscape ? 80 : mediaH + 60,
      10,
      isLandscape ? W - 80 : W * 0.85,
      isLandscape ? 80 : mediaH + 60,
      260
    );
    glow.addColorStop(0, hexToRgba(accent, 0.22));
    glow.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(isLandscape ? mediaW : 0, isLandscape ? 0 : mediaH, isLandscape ? W - mediaW : W, isLandscape ? H : H - mediaH);

    // Category badge & date
    const catLabel = showCategory && category ? category : 'বিশেষ প্রতিবেদন';
    ctx.font = `700 12px ${FONT_FAMILY}`;
    const catW = ctx.measureText(catLabel).width + 20;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, panelX, panelY, catW, 24, 4);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, panelX + 10, panelY + 12.5);

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 11.5px ${FONT_FAMILY}`;
    const dW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, panelX + panelW - dW, panelY + 12.5);

    const qrSize = isLandscape ? 78 : 80;
    const qrHeight = qrMatrix ? getQrBadgeHeight(ctx, qrSize, source, FONT_FAMILY) : 0;
    const contentW = hasQr && isLandscape ? panelW - qrSize - 14 : panelW;

    ctx.font = `700 ${headlineFontSize}px ${SERIF_FONT_FAMILY}`;
    const hLines = layoutHeadlineLines(ctx, title, highlightEnabled, contentW, hasSummary ? 3 : 4);
    let curY = drawHeadlineLines(
      ctx,
      hLines,
      panelX,
      panelY + 42,
      headlineLineHeight,
      '#f8fafc',
      '#facc15',
      'left',
      highlightStyle,
      '#facc15'
    );

    if (hasSummary) {
      ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
      const maxFit = Math.max(0, Math.floor((panelBottom - 54 - (curY + 10)) / summaryLineHeight));
      const sLines = layoutPlainTextLines(
        ctx,
        trimmedSummary,
        hasQr && !isLandscape ? panelW - qrSize - 16 : contentW,
        Math.min(4, maxFit)
      );
      curY = drawPlainTextLines(ctx, sLines, panelX, curY + 10, summaryLineHeight, '#cbd5e1');
    }

    if (showCta) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `500 12px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(ctaText, panelX, Math.min(curY + 8, panelBottom - 44));
    }

    const footerY = panelBottom - 26;
    if (showBrand) {
      drawBrandMark(ctx, iconImg, panelX, footerY, 'light', trimmedBrand);
    }
    if (qrMatrix) {
      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: panelX + panelW - qrSize,
        y: panelBottom - qrHeight,
        size: qrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    } else if (source) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const sText = `সূত্র: ${source}`;
      const sw = ctx.measureText(sText).width;
      ctx.fillText(sText, panelX + panelW - sw, footerY + 12);
    }
    return canvas;
  }

  if (template === 'glass-overlay') {
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, W, H);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, 0, 0, W, H, focalX, focalY, 0, photoZoom, photoPanX, photoPanY, moodFilter);
    } else {
      const fGrad = ctx.createLinearGradient(0, 0, W, H);
      fGrad.addColorStop(0, '#1e293b');
      fGrad.addColorStop(1, '#020617');
      ctx.fillStyle = fGrad;
      ctx.fillRect(0, 0, W, H);
    }

    // Subtle top vignette for date & category legibility
    const topScrim = ctx.createLinearGradient(0, 0, 0, 120 + safeZones.top);
    topScrim.addColorStop(0, 'rgba(2, 6, 23, 0.58)');
    topScrim.addColorStop(1, 'rgba(2, 6, 23, 0)');
    ctx.fillStyle = topScrim;
    ctx.fillRect(0, 0, W, 120 + safeZones.top);

    const topY = 22 + Math.round(safeZones.top * 0.65);
    const catLabel = showCategory && category ? category : 'সংবাদ';
    ctx.font = `700 12.5px ${FONT_FAMILY}`;
    const catW = ctx.measureText(catLabel).width + 24;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, 24, topY, catW, 28, 999);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, 36, topY + 14.5);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    const dFont = `600 12px ${FONT_FAMILY}`;
    ctx.font = dFont;
    const dW = ctx.measureText(formattedDate).width + 20;
    drawRoundedRect(ctx, W - 24 - dW, topY, dW, 28, 999);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(formattedDate, W - 24 - dW + 10, topY + 14.5);

    // Measure frosted glass sheet content height
    const cardPad = 20;
    const glassX = 22;
    const glassW = W - 44;
    const qrSize = ratio.id === 'landscape' || ratio.id === 'story' ? 92 : 84;
    const qrHeight = qrMatrix ? getQrBadgeHeight(ctx, qrSize, source, FONT_FAMILY) : 0;
    const textW = glassW - cardPad * 2 - (hasQr ? qrSize + 14 : 0);

    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const hLines = layoutHeadlineLines(ctx, title, highlightEnabled, textW, hasSummary ? 3 : 4);
    let sLines: string[] = [];
    if (hasSummary) {
      ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
      sLines = layoutPlainTextLines(ctx, trimmedSummary, textW, ratio.id === 'story' ? 4 : 3);
    }

    const contentH =
      hLines.length * headlineLineHeight +
      (sLines.length > 0 ? 8 + sLines.length * summaryLineHeight : 0) +
      (showCta ? 22 : 0) +
      36;
    const glassH = Math.max(hasQr ? qrHeight + 36 : 0, contentH) + cardPad;
    const glassY = H - 22 - Math.round(safeZones.bottom * 0.55) - glassH;

    // Liquid Glass translucent card
    ctx.save();
    ctx.shadowColor = 'rgba(2, 6, 23, 0.48)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    drawRoundedRect(ctx, glassX, glassY, glassW, glassH, 18);
    ctx.fill();
    ctx.restore();

    // Subtle specular top highlight & glass rim
    const glassStroke = ctx.createLinearGradient(glassX, glassY, glassX, glassY + glassH);
    glassStroke.addColorStop(0, 'rgba(255, 255, 255, 0.4)');
    glassStroke.addColorStop(1, 'rgba(255, 255, 255, 0.12)');
    ctx.strokeStyle = glassStroke;
    ctx.lineWidth = 1.25;
    drawRoundedRect(ctx, glassX + 0.5, glassY + 0.5, glassW - 1, glassH - 1, 18);
    ctx.stroke();

    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    let curY = drawHeadlineLines(
      ctx,
      hLines,
      glassX + cardPad,
      glassY + cardPad,
      headlineLineHeight,
      '#ffffff',
      '#facc15',
      'left',
      highlightStyle,
      '#facc15'
    );
    if (sLines.length > 0) {
      ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
      curY = drawPlainTextLines(ctx, sLines, glassX + cardPad, curY + 8, summaryLineHeight, '#e2e8f0');
    }
    if (showCta) {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `500 12px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(ctaText, glassX + cardPad, curY + 6);
    }

    const brandY = glassY + glassH - cardPad - 18;
    if (showBrand) {
      drawBrandMark(ctx, iconImg, glassX + cardPad, brandY, 'light', trimmedBrand);
    }
    if (qrMatrix) {
      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: glassX + glassW - cardPad - qrSize,
        y: glassY + Math.round((glassH - qrHeight) / 2),
        size: qrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    } else if (source) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 12.5px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const sText = `সূত্র: ${source}`;
      const sw = ctx.measureText(sText).width;
      ctx.fillText(sText, glassX + glassW - cardPad - sw, brandY + 12);
    }
    return canvas;
  }

  if (template === 'key-points') {
    ctx.fillStyle = '#090f1d';
    ctx.fillRect(0, 0, W, H);

    const bannerH = Math.round(H * getPhotoFrameHeightRatio('key-points', ratio.id, hasSummary));
    if (photoImg) {
      drawCoverImage(ctx, photoImg, 0, 0, W, bannerH, focalX, focalY, 0, photoZoom, photoPanX, photoPanY, moodFilter);
    } else {
      const fGrad = ctx.createLinearGradient(0, 0, W, bannerH);
      fGrad.addColorStop(0, '#1e293b');
      fGrad.addColorStop(1, '#090f1d');
      ctx.fillStyle = fGrad;
      ctx.fillRect(0, 0, W, bannerH);
    }

    const bannerScrim = ctx.createLinearGradient(0, 0, 0, bannerH);
    bannerScrim.addColorStop(0, 'rgba(9, 15, 29, 0.5)');
    bannerScrim.addColorStop(1, 'rgba(9, 15, 29, 1)');
    ctx.fillStyle = bannerScrim;
    ctx.fillRect(0, 0, W, bannerH);

    // Topbar
    const topY = 20 + Math.round(safeZones.top * 0.5);
    const catLabel = showCategory && category ? `${category} • মূল পয়েন্ট` : 'একনজরে মূল পয়েন্ট';
    ctx.font = `700 12px ${FONT_FAMILY}`;
    const catW = ctx.measureText(catLabel).width + 22;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, 24, topY, catW, 26, 4);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, 35, topY + 13.5);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 12px ${FONT_FAMILY}`;
    const dW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 24 - dW, topY + 13.5);

    // Headline over banner transition
    const hY = Math.max(topY + 42, bannerH - 58);
    ctx.font = `700 ${headlineFontSize}px ${SERIF_FONT_FAMILY}`;
    const hLines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 48, 2);
    let curY = drawHeadlineLines(
      ctx,
      hLines,
      24,
      hY,
      headlineLineHeight,
      '#f8fafc',
      '#facc15',
      'left',
      highlightStyle,
      '#facc15'
    );

    const points = extractKeyPoints(trimmedSummary || title, 3);
    const bnDigits = ['০', '১', '২', '৩'];
    curY += 16;
    const footerY = H - 56 - Math.round(safeZones.bottom * 0.35);
    const qrSize = 72;
    const qrHeight = qrMatrix ? getQrBadgeHeight(ctx, qrSize, source, FONT_FAMILY) : 0;
    const rowW = W - 48 - (hasQr && ratio.id === 'landscape' ? qrSize + 18 : 0);

    for (let i = 0; i < points.length; i++) {
      if (curY > footerY - 38) break;
      ctx.font = `500 ${summaryFontSize}px ${FONT_FAMILY}`;
      const pLines = layoutPlainTextLines(ctx, points[i], rowW - 58, 2);
      const cardH = Math.max(44, pLines.length * summaryLineHeight + 18);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
      drawRoundedRect(ctx, 24, curY, rowW, cardH, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Number badge
      ctx.fillStyle = accent;
      drawRoundedRect(ctx, 34, curY + Math.round((cardH - 26) / 2), 26, 26, 13);
      ctx.fill();
      ctx.fillStyle = accentInk;
      ctx.font = `700 13px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bnDigits[i + 1] || String(i + 1), 47, curY + cardH / 2 + 0.5);
      ctx.textAlign = 'left';

      ctx.font = `500 ${summaryFontSize}px ${FONT_FAMILY}`;
      drawPlainTextLines(ctx, pLines, 72, curY + 10, summaryLineHeight, '#e2e8f0');

      curY += cardH + 10;
    }

    // Footer
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, footerY - 8);
    ctx.lineTo(W - 24, footerY - 8);
    ctx.stroke();
    if (showBrand) {
      drawBrandMark(ctx, iconImg, 24, footerY + 6, 'light', trimmedBrand);
    }
    if (qrMatrix) {
      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: W - 24 - qrSize,
        y: H - 16 - Math.round(safeZones.bottom * 0.35) - qrHeight,
        size: qrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    } else if (source) {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `600 12.5px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const sText = `সূত্র: ${source}`;
      const sw = ctx.measureText(sText).width;
      ctx.fillText(sText, W - 24 - sw, footerY + 18);
    }
    return canvas;
  }

  if (template === 'quote-card') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, W, H);

    if (photoImg) {
      ctx.save();
      ctx.globalAlpha = 0.2;
      drawCoverImage(ctx, photoImg, 0, 0, W, H, focalX, focalY, 0, photoZoom, photoPanX, photoPanY, moodFilter);
      ctx.restore();
    }

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
    grad.addColorStop(1, 'rgba(2, 6, 23, 0.94)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Soft radial accent glow behind pull quote
    const radialGlow = ctx.createRadialGradient(W / 2, H * 0.45, 16, W / 2, H * 0.45, W * 0.65);
    radialGlow.addColorStop(0, hexToRgba(accent, 0.24));
    radialGlow.addColorStop(1, 'rgba(2, 6, 23, 0)');
    ctx.fillStyle = radialGlow;
    ctx.fillRect(0, 0, W, H);

    // Giant editorial watermark quotation mark
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.font = `700 220px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('“', W / 2, Math.max(10, H * 0.06));
    ctx.restore();

    // Inner frame & crisp corner brackets
    const frameTop = 20 + Math.round(safeZones.top * 0.5);
    const frameBottom = H - 20 - Math.round(safeZones.bottom * 0.5);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.26)';
    ctx.lineWidth = 1.25;
    drawRoundedRect(ctx, 20, frameTop, W - 40, frameBottom - frameTop, 10);
    ctx.stroke();
    drawCornerBrackets(ctx, 20, frameTop, W - 40, frameBottom - frameTop, 18, accent, 2.5);

    // Topbar
    const catLabel = showCategory && category ? category : 'মন্তব্য / শিরোনাম';
    ctx.fillStyle = '#facc15';
    ctx.font = `700 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, 40, frameTop + 28);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 12px ${FONT_FAMILY}`;
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 40 - dateW, frameTop + 28);

    ctx.font = `700 ${headlineFontSize}px ${SERIF_FONT_FAMILY}`;
    const lines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 96, hasSummary ? 4 : 5);

    let summaryLines: string[] = [];
    if (hasSummary) {
      ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
      summaryLines = layoutPlainTextLines(ctx, trimmedSummary, W - 96, 4);
    }

    const summaryBlockH = summaryLines.length > 0 ? 12 + summaryLines.length * summaryLineHeight : 0;
    const totalTextH = lines.length * headlineLineHeight + summaryBlockH;
    const quoteQrSize = ratio.id === 'landscape' || ratio.id === 'story' ? 92 : 84;
    const quoteQrHeight = qrMatrix ? getQrBadgeHeight(ctx, quoteQrSize, source, FONT_FAMILY) : 0;
    const startY = Math.max(frameTop + 72, (H - totalTextH) / 2 - (hasQr ? 32 : 12));

    ctx.fillStyle = accent;
    ctx.font = `700 62px Georgia, serif`;
    ctx.textBaseline = 'top';
    ctx.fillText('“', W / 2 - 16, startY - 54);

    ctx.font = `700 ${headlineFontSize}px ${SERIF_FONT_FAMILY}`;
    let endY = drawHeadlineLines(
      ctx,
      lines,
      W / 2,
      startY,
      headlineLineHeight,
      '#f8fafc',
      '#facc15',
      'center',
      highlightStyle,
      '#facc15'
    );

    if (summaryLines.length > 0) {
      ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
      endY = drawPlainTextLines(
        ctx,
        summaryLines,
        W / 2,
        endY + 12,
        summaryLineHeight,
        '#cbd5e1',
        'center'
      );
    }

    ctx.fillStyle = accent;
    ctx.fillRect(W / 2 - 32, endY + 14, 64, 3);

    if (source && !hasQr) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 15px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      const sw = ctx.measureText(source).width;
      ctx.fillText(source, W / 2 - sw / 2, endY + 28);
    }

    if (qrMatrix) {
      const qrY = frameBottom - 16 - quoteQrHeight;
      const brandY = showCta
        ? qrY + Math.max(6, (quoteQrHeight - 46) / 2)
        : qrY + (quoteQrHeight - 24) / 2;
      if (showBrand) {
        drawBrandMark(ctx, iconImg, 40, brandY, 'light', trimmedBrand);
      }
      if (showCta) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = `500 12px ${FONT_FAMILY}`;
        ctx.textBaseline = 'top';
        ctx.fillText(ctaText, 40, showBrand ? brandY + 30 : brandY + 6);
      }
      drawQrBadgeOnCanvas(ctx, {
        matrix: qrMatrix,
        x: W - 38 - quoteQrSize,
        y: qrY,
        size: quoteQrSize,
        sourceName: source,
        accentColor: accent,
        theme: 'dark',
        fontFamily: FONT_FAMILY,
      });
    } else {
      const footerY = frameBottom - 38;
      if (showBrand) {
        drawBrandMark(ctx, iconImg, 40, footerY, 'light', trimmedBrand);
      }
      if (showCta) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = `500 12px ${FONT_FAMILY}`;
        ctx.textBaseline = 'middle';
        const ctaW = ctx.measureText(ctaText).width;
        ctx.fillText(ctaText, showBrand ? W - 40 - ctaW : 40, footerY + 12);
      }
    }
    return canvas;
  }

  // Default: 'tv-dark' (Full-bleed cinematic TV card style)
  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, W, H);

  if (photoImg) {
    drawCoverImage(ctx, photoImg, 0, 0, W, H, focalX, focalY, 0, photoZoom, photoPanX, photoPanY, moodFilter);
  } else {
    const fallbackGrad = ctx.createLinearGradient(0, 0, W, H);
    fallbackGrad.addColorStop(0, '#1e293b');
    fallbackGrad.addColorStop(1, '#020617');
    ctx.fillStyle = fallbackGrad;
    ctx.fillRect(0, 0, W, H);
  }

  // Multi-stop cinematic scrim + subtle edge vignette for warm highlights & crisp Bangla legibility
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  scrim.addColorStop(0, 'rgba(2, 6, 23, 0.56)');
  scrim.addColorStop(0.22, 'rgba(2, 6, 23, 0.14)');
  scrim.addColorStop(hasSummary ? 0.48 : 0.56, 'rgba(2, 6, 23, 0.28)');
  scrim.addColorStop(hasSummary ? 0.68 : 0.74, 'rgba(2, 6, 23, 0.85)');
  scrim.addColorStop(1, 'rgba(2, 6, 23, 0.98)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  const vignette = ctx.createRadialGradient(W / 2, H * 0.4, W * 0.22, W / 2, H * 0.45, Math.max(W, H) * 0.78);
  vignette.addColorStop(0, 'rgba(2, 6, 23, 0)');
  vignette.addColorStop(1, 'rgba(2, 6, 23, 0.42)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);

  // Topbar ribbon (respects Story safe zone)
  const tvTopY = 22 + Math.round(safeZones.top * 0.7);
  const ribbonText = showCategory && category ? category : 'সংবাদ';
  ctx.font = `700 13px ${FONT_FAMILY}`;
  const ribbonW = ctx.measureText(ribbonText).width + 32;
  ctx.fillStyle = accent;
  drawRoundedRect(ctx, 24, tvTopY, ribbonW, 28, 6);
  ctx.fill();
  ctx.fillStyle = '#facc15';
  ctx.beginPath();
  ctx.arc(38, tvTopY + 14, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = accentInk;
  ctx.textBaseline = 'middle';
  ctx.fillText(ribbonText, 48, tvTopY + 14);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = `600 12px ${FONT_FAMILY}`;
  const dateW = ctx.measureText(formattedDate).width;
  ctx.fillText(formattedDate, W - 24 - dateW, tvTopY + 14);

  // Bottom headline + optional summary block
  const footerBottomPad = Math.round(safeZones.bottom * 0.5);
  const tvFooterY = H - 46 - footerBottomPad;
  const tvQrSize = ratio.id === 'landscape' || ratio.id === 'story' ? 100 : 92;
  const tvQrHeight = qrMatrix ? getQrBadgeHeight(ctx, tvQrSize, source, FONT_FAMILY) : 0;
  const tvTextW = W - 64 - (hasQr ? tvQrSize + 14 : 0);

  ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
  const lines = layoutHeadlineLines(ctx, title, highlightEnabled, tvTextW, hasSummary ? 3 : 4);

  let tvSummaryLines: string[] = [];
  if (hasSummary) {
    ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
    const maxTvSummaryLines = ratio.id === 'portrait' || ratio.id === 'story' ? 4 : 3;
    tvSummaryLines = layoutPlainTextLines(ctx, trimmedSummary, tvTextW, maxTvSummaryLines);
  }

  const tvSummaryH = tvSummaryLines.length > 0 ? 8 + tvSummaryLines.length * summaryLineHeight : 0;
  const blockH = lines.length * headlineLineHeight + tvSummaryH + (showCta ? 26 : 0);
  const headlineY = tvFooterY - 22 - blockH;

  // Left vertical accent bar
  const barGrad = ctx.createLinearGradient(0, headlineY, 0, headlineY + blockH);
  barGrad.addColorStop(0, '#facc15');
  barGrad.addColorStop(1, accent);
  ctx.fillStyle = barGrad;
  drawRoundedRect(ctx, 24, headlineY + 4, 5, blockH - 6, 3);
  ctx.fill();

  ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
  let afterHeadlineY = drawHeadlineLines(
    ctx,
    lines,
    40,
    headlineY,
    headlineLineHeight,
    '#ffffff',
    '#facc15',
    'left',
    highlightStyle,
    '#facc15'
  );

  if (tvSummaryLines.length > 0) {
    ctx.font = `400 ${summaryFontSize}px ${FONT_FAMILY}`;
    afterHeadlineY = drawPlainTextLines(
      ctx,
      tvSummaryLines,
      40,
      afterHeadlineY + 8,
      summaryLineHeight,
      '#e2e8f0'
    );
  }

  if (showCta) {
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'top';
    ctx.fillText(ctaText, 40, afterHeadlineY + 6);
  }

  if (qrMatrix) {
    drawQrBadgeOnCanvas(ctx, {
      matrix: qrMatrix,
      x: W - 24 - tvQrSize,
      y: tvFooterY - 22 - tvQrHeight,
      size: tvQrSize,
      sourceName: source,
      accentColor: accent,
      theme: 'dark',
      fontFamily: FONT_FAMILY,
    });
  }

  // Footer bar
  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, tvFooterY - 12, W, H - (tvFooterY - 12));
  ctx.fillStyle = accent;
  ctx.fillRect(0, tvFooterY - 12, W, 2);
  if (showBrand) {
    drawBrandMark(ctx, iconImg, 24, tvFooterY, 'light', trimmedBrand);
  }
  if (source && !hasQr) {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    const srcText = `সূত্র: ${source}`;
    const sw = ctx.measureText(srcText).width;
    ctx.fillText(srcText, W - 24 - sw, tvFooterY + 12);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(W - 24 - sw - 10, tvFooterY + 12, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas;
}

export interface DigestCardHeadline {
  category: string;
  title: string;
  source?: string;
}

export interface DigestPhotoCardOptions {
  editionLabel: string;
  dateLabel: string;
  headlines: DigestCardHeadline[];
  brandName?: string;
  accentColor?: string;
  leadImageUrl?: string | null;
}

/**
 * Renders a crisp 1080×1350 (4:5 portrait) Daily Digest front-page photo card
 * showcasing today's lead photo and top Bangla news headlines for social sharing.
 */
export async function renderDigestPhotoCardToCanvas(
  options: DigestPhotoCardOptions
): Promise<HTMLCanvasElement> {
  const W = 540;
  const H = 675;
  const scale = 2; // 1080 × 1350 px
  const accent = options.accentColor || '#dc2626';
  const accentInk = getContrastInk(accent);
  const brand = options.brandName?.trim() || DEFAULT_BRAND_NAME;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ক্যানভাস কনটেক্সট তৈরি করা যায়নি');
  }

  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const [iconImg, leadImg] = await Promise.all([
    loadImage('/icon.png', 1500),
    options.leadImageUrl ? loadImage(options.leadImageUrl, 4000) : Promise.resolve(null),
  ]);

  // Warm newsprint cream background + subtle dot grain
  ctx.fillStyle = '#faf6ee';
  ctx.fillRect(0, 0, W, H);
  drawPaperTexture(ctx, W, H);

  // Outer editorial border
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, W - 36, H - 36);

  // Top accent bar
  ctx.fillStyle = accent;
  ctx.fillRect(18, 18, W - 36, 7);

  // Masthead
  ctx.fillStyle = accent;
  ctx.font = `700 11.5px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(options.editionLabel || 'দৈনিক সংকলন', W / 2, 36);

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 30px ${SERIF_FONT_FAMILY}`;
  ctx.fillText(brand, W / 2, 54);

  ctx.fillStyle = '#475569';
  ctx.font = `600 11.5px ${FONT_FAMILY}`;
  ctx.fillText(options.dateLabel, W / 2, 96);

  // Double horizontal rule
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(36, 118);
  ctx.lineTo(W - 36, 118);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(36, 123);
  ctx.lineTo(W - 36, 123);
  ctx.stroke();

  const banglaDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  const toBn = (n: number) => String(n).replace(/\d/g, (d) => banglaDigits[Number(d)] ?? d);
  const items = options.headlines.slice(0, 5);
  let y = 138;
  let startIdx = 0;

  // Lead hero story photo banner when available
  if (leadImg && items.length > 0) {
    const lead = items[0];
    const heroX = 36;
    const heroW = W - 72;
    const heroH = 178;
    drawCoverImage(ctx, leadImg, heroX, y, heroW, heroH, 0.5, 0.25, 4);

    const heroScrim = ctx.createLinearGradient(0, y, 0, y + heroH);
    heroScrim.addColorStop(0, 'rgba(2, 6, 23, 0.12)');
    heroScrim.addColorStop(0.5, 'rgba(2, 6, 23, 0.45)');
    heroScrim.addColorStop(1, 'rgba(2, 6, 23, 0.92)');
    ctx.fillStyle = heroScrim;
    drawRoundedRect(ctx, heroX, y, heroW, heroH, 4);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const catLabel = lead.category || 'প্রধান খবর';
    ctx.font = `700 10.5px ${FONT_FAMILY}`;
    const catW = ctx.measureText(catLabel).width + 14;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, heroX + 12, y + 12, catW, 20, 3);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, heroX + 19, y + 22.5);

    ctx.textBaseline = 'top';
    ctx.font = `700 17.5px ${SERIF_FONT_FAMILY}`;
    const leadLines = layoutPlainTextLines(ctx, lead.title, heroW - 28, 2);
    const leadY = y + heroH - leadLines.length * 24 - (lead.source ? 24 : 14);
    const afterLeadY = drawPlainTextLines(ctx, leadLines, heroX + 14, leadY, 24, '#ffffff');
    if (lead.source) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 10.5px ${FONT_FAMILY}`;
      ctx.fillText(`সূত্র: ${lead.source}`, heroX + 14, afterLeadY + 2);
    }

    y += heroH + 16;
    startIdx = 1;
  }

  ctx.textAlign = 'left';
  for (let i = startIdx; i < items.length; i++) {
    const item = items[i];
    if (y > H - 96) break;

    ctx.fillStyle = accent;
    drawRoundedRect(ctx, 36, y + 2, 24, 24, 12);
    ctx.fill();
    ctx.fillStyle = accentInk;
    ctx.font = `700 12px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(toBn(i + 1), 48, y + 14.5);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = accent;
    ctx.font = `700 10.5px ${FONT_FAMILY}`;
    ctx.fillText(item.category || 'সংবাদ', 70, y);

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 14.5px ${SERIF_FONT_FAMILY}`;
    const titleLines = layoutPlainTextLines(ctx, item.title, W - 108, 2);
    let endY = drawPlainTextLines(ctx, titleLines, 70, y + 15, 20, '#0f172a');

    if (item.source) {
      ctx.fillStyle = '#64748b';
      ctx.font = `600 10.5px ${FONT_FAMILY}`;
      ctx.fillText(`সূত্র: ${item.source}`, 70, endY + 2);
      endY += 14;
    }

    y = endY + 12;
    if (i < items.length - 1 && y < H - 92) {
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(36, y - 5);
      ctx.lineTo(W - 36, y - 5);
      ctx.stroke();
    }
  }

  // Footer
  const footerLineY = H - 64;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(36, footerLineY);
  ctx.lineTo(W - 36, footerLineY);
  ctx.stroke();

  drawBrandMark(ctx, iconImg, 36, footerLineY + 12, 'dark', brand);

  ctx.fillStyle = '#475569';
  ctx.font = `600 11px ${FONT_FAMILY}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('আজকের প্রধান শিরোনাম সংকলন', W - 36, footerLineY + 24);

  return canvas;
}
