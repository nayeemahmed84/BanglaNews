import {
  type AspectRatioOption,
  getHeadlineFontSize,
  parseHeadlineSegments,
} from './photoCardUtils';

export interface PhotoCardRenderOptions {
  template: string;
  ratio: AspectRatioOption;
  title: string;
  imageUrl?: string | null;
  hasUsableImage: boolean;
  focalId: string;
  source: string;
  sourceColor: string;
  category: string;
  formattedDate: string;
  highlightEnabled: boolean;
  showCategory: boolean;
  showCta: boolean;
  ctaText: string;
}

const FONT_FAMILY =
  "'Hind Siliguri', 'Noto Sans Bengali', 'Inter', system-ui, -apple-system, sans-serif";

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
  radius = 0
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
  maxWidth: number,
  maxLines: number
): StyledWord[][] {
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

    const w = ctx.measureText(word.text).width;
    if (currentLine.length > 0 && currentWidth + w > maxWidth && !isSpace) {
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
    imageUrl,
    hasUsableImage,
    focalId,
    source,
    sourceColor,
    category,
    formattedDate,
    highlightEnabled,
    showCategory,
    showCta,
    ctaText,
  } = options;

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

  const [photoImg, iconImg] = await Promise.all([
    hasUsableImage && imageUrl ? loadImage(imageUrl) : Promise.resolve(null),
    loadImage('/icon.png', 1500),
  ]);

  const headlineFontSize = getHeadlineFontSize(title, template, ratio.id);
  const headlineLineHeight = Math.round(headlineFontSize * 1.32);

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
    const mediaH = Math.round(H * (ratio.id === 'landscape' ? 0.44 : 0.46));
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalY, 12);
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

    // Body
    let cursorY = mediaY + mediaH + 20;
    if (showCategory && category) {
      ctx.fillStyle = accent;
      ctx.fillRect(28, cursorY + 3, 4, 15);
      ctx.fillStyle = accent;
      ctx.font = `700 13px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(category, 40, cursorY + 2);
      cursorY += 26;
    }

    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const lines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 56, 4);
    drawHeadlineLines(ctx, lines, 28, cursorY, headlineLineHeight, '#0f172a', accent);

    // Footer divider & text
    const footerY = H - 44;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(28, footerY - 8);
    ctx.lineTo(W - 28, footerY - 8);
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = `600 12px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    const leftFooter = source ? `সংবাদ সূত্র: ${source}` : 'বাংলা সংবাদ সংগ্রাহক';
    ctx.fillText(leftFooter, 28, footerY + 10);
    if (showCta) {
      const ctaW = ctx.measureText(ctaText).width;
      ctx.fillText(ctaText, W - 28 - ctaW, footerY + 10);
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
    const mediaH = Math.round(H * (ratio.id === 'landscape' ? 0.44 : 0.48));
    if (photoImg) {
      drawCoverImage(ctx, photoImg, mediaX, mediaY, mediaW, mediaH, focalY, 10);
    } else {
      ctx.fillStyle = '#1e293b';
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 10);
      ctx.fill();
    }
    // Photo bottom accent stripe
    ctx.fillStyle = accent;
    ctx.fillRect(mediaX, mediaY + mediaH - 5, mediaW, 5);

    // Body
    const bodyY = mediaY + mediaH + 20;
    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const lines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 48, 4);
    const afterHeadlineY = drawHeadlineLines(
      ctx,
      lines,
      24,
      bodyY,
      headlineLineHeight,
      '#f8fafc',
      '#facc15'
    );

    if (showCta) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `500 13px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      ctx.fillText(ctaText, 24, Math.min(afterHeadlineY + 8, H - 72));
    }

    // Footer
    const footerY = H - 46;
    drawBrandMark(ctx, iconImg, 24, footerY, 'light');
    if (source) {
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
      drawCoverImage(ctx, photoImg, 0, 0, W, H, focalY);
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

    // Center quote
    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const lines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 96, 5);
    const totalTextH = lines.length * headlineLineHeight;
    const startY = Math.max(100, (H - totalTextH) / 2 - 12);

    ctx.fillStyle = accent;
    ctx.font = `700 54px Georgia, serif`;
    ctx.textBaseline = 'top';
    ctx.fillText('“', W / 2 - 14, startY - 46);

    ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
    const endY = drawHeadlineLines(
      ctx,
      lines,
      W / 2,
      startY,
      headlineLineHeight,
      '#f8fafc',
      '#facc15',
      'center'
    );

    ctx.fillStyle = accent;
    ctx.fillRect(W / 2 - 32, endY + 14, 64, 3);

    if (source) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 15px ${FONT_FAMILY}`;
      ctx.textBaseline = 'top';
      const sw = ctx.measureText(source).width;
      ctx.fillText(source, W / 2 - sw / 2, endY + 28);
    }

    // Footer
    const footerY = H - 58;
    drawBrandMark(ctx, iconImg, 40, footerY, 'light');
    if (showCta) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `500 12px ${FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      const ctaW = ctx.measureText(ctaText).width;
      ctx.fillText(ctaText, W - 40 - ctaW, footerY + 12);
    }
    return canvas;
  }

  // Default: 'tv-dark' (Full-bleed TV card style)
  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, W, H);

  if (photoImg) {
    drawCoverImage(ctx, photoImg, 0, 0, W, H, focalY);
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
  scrim.addColorStop(0.62, 'rgba(2, 6, 23, 0.72)');
  scrim.addColorStop(1, 'rgba(2, 6, 23, 0.96)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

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

  // Bottom headline block
  ctx.font = `700 ${headlineFontSize}px ${FONT_FAMILY}`;
  const lines = layoutHeadlineLines(ctx, title, highlightEnabled, W - 64, 4);
  const blockH = lines.length * headlineLineHeight + (showCta ? 26 : 0);
  const headlineY = H - 68 - blockH;

  // Left vertical accent bar
  ctx.fillStyle = accent;
  drawRoundedRect(ctx, 24, headlineY + 4, 5, blockH - 6, 3);
  ctx.fill();

  const afterHeadlineY = drawHeadlineLines(
    ctx,
    lines,
    40,
    headlineY,
    headlineLineHeight,
    '#ffffff',
    '#facc15'
  );

  if (showCta) {
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 13px ${FONT_FAMILY}`;
    ctx.textBaseline = 'top';
    ctx.fillText(ctaText, 40, afterHeadlineY + 6);
  }

  // Footer
  const footerY = H - 46;
  drawBrandMark(ctx, iconImg, 24, footerY, 'light');
  if (source) {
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
