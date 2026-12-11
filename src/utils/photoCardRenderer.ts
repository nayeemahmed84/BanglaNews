import {
  type AspectRatioOption,
  getHeadlineFontSize,
  getSummaryFontSize,
  parseHeadlineSegments,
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
  showCategory: boolean;
  showCta: boolean;
  ctaText: string;
  articleUrl?: string | null;
  showQr?: boolean;
  /** Optional transparent foreground cutout PNG for Magazine Depth headline-behind-subject layering */
  cutoutImageUrl?: string | null;
}

const FONT_FAMILY =
  "'Noto Sans Bengali', 'Inter', system-ui, -apple-system, sans-serif";

function focalIdToYRatio(focalId: string): number {
  if (focalId === 'top') return 0.18;
  if (focalId === 'bottom') return 0.82;
  return 0.5;
}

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
  focalYRatio: number,
  radius = 0,
  zoom = 1,
  panX = 0,
  panY = 0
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
  const safePanX = Number.isFinite(panX) ? Math.max(-50, Math.min(50, panX)) : 0;
  const safePanY = Number.isFinite(panY) ? Math.max(-50, Math.min(50, panY)) : 0;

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
    sx = (img.naturalWidth - sw) * 0.5;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) * focalYRatio;
  }

  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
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

  for (const word of words) {
    const isSpace = /^\s+$/.test(word.text);
    if (isSpace && currentLine.length === 0) continue;

    const lineMaxW = getMaxWidth(lines.length);
    const w = ctx.measureText(word.text).width;
    if (currentLine.length > 0 && currentWidth + w > lineMaxW && !isSpace) {
      lines.push(currentLine);
      if (lines.length >= maxLines) {
        return lines;
      }
      currentLine = [word];
      currentWidth = w;
    } else {
      currentLine.push(word);
      currentWidth += w;
    }
  }

  if (currentLine.length > 0 && lines.length < maxLines) {
    lines.push(currentLine);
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
  align: 'left' | 'center' = 'left'
): number {
  ctx.textBaseline = 'top';
  let y = startY;
  for (const line of lines) {
    const lineText = line.map((w) => w.text).join('').trimEnd();
    const totalW = ctx.measureText(lineText).width;
    let cursorX = align === 'center' ? x - totalW / 2 : x;

    for (const word of line) {
      ctx.fillStyle = word.highlight ? highlightColor : normalColor;
      ctx.fillText(word.text, cursorX, y);
      cursorX += ctx.measureText(word.text).width;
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
  variant: 'light' | 'dark'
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
  ctx.fillText('বাংলার খবর', x + iconSize + 8, y + iconSize / 2 + 1);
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
    showCategory,
    showCta,
    ctaText,
    articleUrl = null,
    showQr = false,
    cutoutImageUrl = null,
  } = options;

  const trimmedSummary = showSummary ? String(summary || '').trim() : '';
  const hasSummary = trimmedSummary.length > 0;
  const qrMatrix = showQr && articleUrl ? createQrMatrix(articleUrl) : null;
  const hasQr = Boolean(qrMatrix);

  const scale = ratio.exportScale || 3;
  const W = ratio.width;
  const H = ratio.height;
  const accent = sourceColor || '#dc2626';
  const focalY = focalIdToYRatio(focalId);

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

  const [photoImg, iconImg, cutoutImg] = await Promise.all([
    hasUsableImage && imageUrl ? loadImage(imageUrl) : Promise.resolve(null),
    loadImage('/icon.png', 1500),
    cutoutImageUrl ? loadImage(cutoutImageUrl, 3000) : Promise.resolve(null),
  ]);

  const headlineFontSize = getHeadlineFontSize(title, template, ratio.id, hasSummary);
  const headlineLineHeight = Math.round(headlineFontSize * 1.32);
  const summaryFontSize = getSummaryFontSize(template, ratio.id);
  const summaryLineHeight = Math.round(summaryFontSize * 1.5);

  if (template === 'editorial-light') {
    // Cream editorial background
    ctx.fillStyle = '#faf9f6';
    ctx.fillRect(0, 0, W, H);

    // Top accent bar
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, W, 6);

    // Header
    drawBrandMark(ctx, iconImg, 28, 22, 'dark');
    ctx.fillStyle = '#64748b';
    ctx.font = `500 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 28 - dateW, 34);

    // Photo box
    const mediaX = 28;
    const mediaY = 62;
    const mediaW = W - 56;
    const mediaHeightRatio = hasSummary
      ? ratio.id === 'landscape'
        ? 0.41
        : ratio.id === 'square'
          ? 0.40
          : ratio.id === 'portrait'
            ? 0.44
            : 0.45
      : ratio.id === 'landscape'
        ? 0.44
        : 0.46;
    const mediaH = Math.round(H * mediaHeightRatio);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalY, 12, photoZoom, photoPanX, photoPanY);
    } else {
      ctx.fillStyle = '#e2e8f0';
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 12);
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.font = `700 22px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const fallback = source || 'বাংলার খবর';
      const fw = ctx.measureText(fallback).width;
      ctx.fillText(fallback, mediaX + (mediaW - fw) / 2, mediaY + mediaH / 2);
    }

    // Body + floating QR straddling the bottom-right corner of the photo
    const showEditorialFooter = !hasQr || showCta;
    const footerY = showEditorialFooter ? H - 44 : H - 16;
    const editorialQrSize = ratio.id === 'landscape' || ratio.id === 'story' ? 98 : 90;
    const editorialQrHeight = qrMatrix
      ? getQrBadgeHeight(ctx, editorialQrSize, source, FONT_FAMILY)
      : 0;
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
    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const lines = layoutHeadlineLines(
      ctx,
      title,
      highlightEnabled,
      (lineIdx) =>
        hasQr && headlineStartY + lineIdx * headlineLineHeight < editorialQrBottomY + 8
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
            hasQr && summaryStartY + lineIdx * summaryLineHeight < editorialQrBottomY + 6
              ? editorialNarrowW
              : editorialFullW,
          maxLines
        );
        drawPlainTextLines(ctx, summaryLines, 28, summaryStartY, summaryLineHeight, '#334155');
      }
    }

    if (qrMatrix) {
      // Crisp cream halo separating the floating QR card from the photo edge
      const cardRadius = Math.max(8, Math.round(editorialQrSize * 0.11));
      ctx.fillStyle = '#faf9f6';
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

    // Footer divider & text (omitted when QR replaces source and CTA is off)
    if (showEditorialFooter) {
      ctx.strokeStyle = '#e2e8f0';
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
        ctx.fillText(leftFooter, 28, footerY + 10);
      }
      if (showCta) {
        const ctaW = ctx.measureText(ctaText).width;
        ctx.fillText(ctaText, hasQr ? 28 : W - 28 - ctaW, footerY + 10);
      }
    }
    return canvas;
  }

  if (template === 'breaking-band') {
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, W, H);

    // Topbar
    const badgeLabel = showCategory && category ? category : 'সর্বশেষ';
    ctx.font = `700 13px ${FONT_FAMILY}`;
    const badgeW = ctx.measureText(badgeLabel).width + 32;
    ctx.fillStyle = accent;
    drawRoundedRect(ctx, 24, 20, badgeW, 28, 14);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(38, 34, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeLabel, 48, 34);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 12px ${FONT_FAMILY}`;
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 24 - dateW, 34);

    // Media
    const mediaX = 24;
    const mediaY = 60;
    const mediaW = W - 48;
    const mediaHeightRatio = hasSummary
      ? ratio.id === 'landscape'
        ? 0.41
        : ratio.id === 'square'
          ? 0.41
          : ratio.id === 'portrait'
            ? 0.44
            : 0.46
      : ratio.id === 'landscape'
        ? 0.44
        : 0.48;
    const mediaH = Math.round(H * mediaHeightRatio);
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalY, 10, photoZoom, photoPanX, photoPanY);
    } else {
      ctx.fillStyle = '#1e293b';
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 10);
      ctx.fill();
    }
    // Photo bottom accent stripe
    ctx.fillStyle = accent;
    ctx.fillRect(mediaX, mediaY + mediaH - 5, mediaW, 5);

    // Body + floating QR straddling the bottom-right corner of the photo
    const footerY = H - 46;
    const breakingQrSize = ratio.id === 'landscape' || ratio.id === 'story' ? 98 : 90;
    const breakingQrHeight = qrMatrix
      ? getQrBadgeHeight(ctx, breakingQrSize, source, FONT_FAMILY)
      : 0;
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
        hasQr && bodyY + lineIdx * headlineLineHeight < breakingQrBottomY + 8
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
            hasQr && summaryStartY + lineIdx * summaryLineHeight < breakingQrBottomY + 6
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
      ctx.fillText(ctaText, 24, Math.min(bodyCursorY + 8, H - 72));
    }

    if (qrMatrix) {
      const cardRadius = Math.max(8, Math.round(breakingQrSize * 0.11));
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

    // Footer
    drawBrandMark(ctx, iconImg, 24, footerY, 'light');
    if (source && !hasQr) {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `600 13px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const srcLabel = `সূত্র: ${source}`;
      const sw = ctx.measureText(srcLabel).width;
      ctx.fillText(srcLabel, W - 24 - sw, footerY + 12);
    }
    return canvas;
  }

  if (template === 'quote-card') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, W, H);

    if (photoImg) {
      ctx.save();
      ctx.globalAlpha = 0.24;
      drawCoverImage(ctx, photoImg, 0, 0, W, H, focalY, 0, photoZoom, photoPanX, photoPanY);
      ctx.restore();
    }

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
    grad.addColorStop(1, 'rgba(2, 6, 23, 0.94)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Inner border frame
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    drawRoundedRect(ctx, 20, 20, W - 40, H - 40, 14);
    ctx.stroke();

    // Topbar
    const catLabel = showCategory && category ? category : 'মন্তব্য / শিরোনাম';
    ctx.fillStyle = '#facc15';
    ctx.font = `700 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(catLabel, 40, 46);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 12px ${FONT_FAMILY}`;
    const dateW = ctx.measureText(formattedDate).width;
    ctx.fillText(formattedDate, W - 40 - dateW, 46);

    // Center quote + optional summary
    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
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
    const startY = Math.max(88, (H - totalTextH) / 2 - (hasQr ? 38 : 12));

    ctx.fillStyle = accent;
    ctx.font = `700 54px Georgia, serif`;
    ctx.textBaseline = 'top';
    ctx.fillText('“', W / 2 - 14, startY - 46);

    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    let endY = drawHeadlineLines(
      ctx,
      lines,
      W / 2,
      startY,
      headlineLineHeight,
      '#f8fafc',
      '#facc15',
      'center'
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

    // Footer
    if (qrMatrix) {
      const qrY = H - 32 - quoteQrHeight;
      const brandY = showCta
        ? qrY + Math.max(6, (quoteQrHeight - 46) / 2)
        : qrY + (quoteQrHeight - 24) / 2;
      drawBrandMark(ctx, iconImg, 40, brandY, 'light');
      if (showCta) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = `500 12px ${FONT_FAMILY}`;
        ctx.textBaseline = 'top';
        ctx.fillText(ctaText, 40, brandY + 30);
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
      const footerY = H - 58;
      drawBrandMark(ctx, iconImg, 40, footerY, 'light');
      if (showCta) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = `500 12px ${FONT_FAMILY}`;
        ctx.textBaseline = 'middle';
        const ctaW = ctx.measureText(ctaText).width;
        ctx.fillText(ctaText, W - 40 - ctaW, footerY + 12);
      }
    }
    return canvas;
  }

  // Default: 'tv-dark' (Full-bleed TV card style)
  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, W, H);

  if (photoImg) {
    drawCoverImage(ctx, photoImg, 0, 0, W, H, focalY, 0, photoZoom, photoPanX, photoPanY);
  } else {
    const fallbackGrad = ctx.createLinearGradient(0, 0, W, H);
    fallbackGrad.addColorStop(0, '#1e293b');
    fallbackGrad.addColorStop(1, '#020617');
    ctx.fillStyle = fallbackGrad;
    ctx.fillRect(0, 0, W, H);
  }

  // Dark gradient scrim for legible Bangla headline
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  scrim.addColorStop(0, 'rgba(2, 6, 23, 0.55)');
  scrim.addColorStop(0.35, 'rgba(2, 6, 23, 0.12)');
  scrim.addColorStop(hasSummary ? 0.52 : 0.62, 'rgba(2, 6, 23, 0.78)');
  scrim.addColorStop(1, 'rgba(2, 6, 23, 0.96)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  // Magazine Depth effect: when foreground subject cutout is enabled, draw headline behind subject silhouette
  if (cutoutImg && photoImg) {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(headlineFontSize * 1.45)}px ${FONT_FAMILY}`;
    ctx.textBaseline = 'top';
    const magWords = title.replace(/\*\*/g, '').trim().split(/\s+/).slice(0, 4).join(' ');
    ctx.fillText(magWords, 28, Math.round(H * 0.16), W - 56);
    ctx.restore();

    drawCoverImage(ctx, cutoutImg, 0, 0, W, H, focalY, 0, photoZoom, photoPanX, photoPanY);
    // Re-apply bottom legibility gradient so lower Bangla text stays crisp
    const lowerScrim = ctx.createLinearGradient(0, H * 0.5, 0, H);
    lowerScrim.addColorStop(0, 'rgba(2, 6, 23, 0)');
    lowerScrim.addColorStop(0.55, 'rgba(2, 6, 23, 0.82)');
    lowerScrim.addColorStop(1, 'rgba(2, 6, 23, 0.97)');
    ctx.fillStyle = lowerScrim;
    ctx.fillRect(0, H * 0.5, W, H * 0.5);
  }

  // Topbar ribbon
  const ribbonText = showCategory && category ? category : 'সংবাদ';
  ctx.font = `700 13px ${FONT_FAMILY}`;
  const ribbonW = ctx.measureText(ribbonText).width + 32;
  ctx.fillStyle = accent;
  drawRoundedRect(ctx, 24, 22, ribbonW, 28, 6);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(38, 36, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.textBaseline = 'middle';
  ctx.fillText(ribbonText, 48, 36);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = `600 12px ${FONT_FAMILY}`;
  const dateW = ctx.measureText(formattedDate).width;
  ctx.fillText(formattedDate, W - 24 - dateW, 36);

  // Bottom headline + optional summary block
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
  const headlineY = H - 68 - blockH;

  // Left vertical accent bar
  ctx.fillStyle = accent;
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
      y: H - 68 - tvQrHeight,
      size: tvQrSize,
      sourceName: source,
      accentColor: accent,
      theme: 'dark',
      fontFamily: FONT_FAMILY,
    });
  }

  // Footer
  const footerY = H - 46;
  drawBrandMark(ctx, iconImg, 24, footerY, 'light');
  if (source && !hasQr) {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    const srcText = `সূত্র: ${source}`;
    const sw = ctx.measureText(srcText).width;
    ctx.fillText(srcText, W - 24 - sw, footerY + 12);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(W - 24 - sw - 10, footerY + 12, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas;
}
