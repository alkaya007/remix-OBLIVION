import type { AppTheme } from './theme';

export type QuoteCardAspect = '4:5' | '1:1' | '9:16';
export type QuoteCardTheme = AppTheme;

export interface QuoteCardOptions {
  quote: string;
  bookTitle: string;
  bookAuthor?: string;
  chapterTitle?: string;
  coverUrl?: string | null;
  theme: QuoteCardTheme;
  aspect: QuoteCardAspect;
}

export const QUOTE_CARD_DIMENSIONS: Record<
  QuoteCardAspect,
  { width: number; height: number; label: string; shortLabel: string }
> = {
  '4:5': { width: 1080, height: 1350, label: 'Gönderi (4:5)', shortLabel: '4:5' },
  '1:1': { width: 1080, height: 1080, label: 'Kare (1:1)', shortLabel: '1:1' },
  '9:16': { width: 1080, height: 1920, label: 'Hikaye (9:16)', shortLabel: '9:16' }
};

interface CanvasThemePalette {
  bgStops: [string, string, string];
  glowTopLeft: string;
  glowBottomRight: string;
  frameStroke: string;
  innerFrameStroke: string;
  accent: string;
  accentSoft: string;
  quoteMark: string;
  quoteText: string;
  titleText: string;
  metaText: string;
  divider: string;
  watermark: string;
  monogramBgTop: string;
  monogramBgBottom: string;
  monogramBorder: string;
  monogramText: string;
  paperGrain: boolean;
}

const CANVAS_THEME_PALETTES: Record<QuoteCardTheme, CanvasThemePalette> = {
  oblivion: {
    bgStops: ['#0C0818', '#17102E', '#08060E'],
    glowTopLeft: 'rgba(139, 92, 246, 0.28)',
    glowBottomRight: 'rgba(168, 85, 247, 0.16)',
    frameStroke: 'rgba(168, 85, 247, 0.38)',
    innerFrameStroke: 'rgba(196, 181, 253, 0.14)',
    accent: '#A855F7',
    accentSoft: 'rgba(168, 85, 247, 0.25)',
    quoteMark: 'rgba(168, 85, 247, 0.42)',
    quoteText: '#F1F5F9',
    titleText: '#F8FAFC',
    metaText: '#B4A9CF',
    divider: 'rgba(168, 85, 247, 0.28)',
    watermark: 'rgba(196, 181, 253, 0.65)',
    monogramBgTop: '#241845',
    monogramBgBottom: '#100B1F',
    monogramBorder: 'rgba(168, 85, 247, 0.48)',
    monogramText: '#E9D5FF',
    paperGrain: false
  },
  oled: {
    bgStops: ['#000000', '#06050A', '#000000'],
    glowTopLeft: 'rgba(139, 92, 246, 0.13)',
    glowBottomRight: 'rgba(226, 232, 240, 0.06)',
    frameStroke: 'rgba(203, 213, 225, 0.28)',
    innerFrameStroke: 'rgba(168, 85, 247, 0.18)',
    accent: '#C4B5FD',
    accentSoft: 'rgba(196, 181, 253, 0.18)',
    quoteMark: 'rgba(196, 181, 253, 0.36)',
    quoteText: '#F8FAFC',
    titleText: '#FFFFFF',
    metaText: '#94A3B8',
    divider: 'rgba(203, 213, 225, 0.22)',
    watermark: 'rgba(203, 213, 225, 0.56)',
    monogramBgTop: '#161422',
    monogramBgBottom: '#06050A',
    monogramBorder: 'rgba(203, 213, 225, 0.32)',
    monogramText: '#E2E8F0',
    paperGrain: false
  },
  cream: {
    bgStops: ['#FCF8F1', '#F6EFE2', '#EDE3D1'],
    glowTopLeft: 'rgba(124, 58, 237, 0.08)',
    glowBottomRight: 'rgba(180, 140, 90, 0.14)',
    frameStroke: 'rgba(124, 58, 237, 0.26)',
    innerFrameStroke: 'rgba(120, 102, 82, 0.18)',
    accent: '#7C3AED',
    accentSoft: 'rgba(124, 58, 237, 0.16)',
    quoteMark: 'rgba(124, 58, 237, 0.30)',
    quoteText: '#241E1A',
    titleText: '#1A1512',
    metaText: '#6B5E53',
    divider: 'rgba(120, 102, 82, 0.28)',
    watermark: 'rgba(109, 40, 217, 0.62)',
    monogramBgTop: '#EFE6D5',
    monogramBgBottom: '#E2D4BE',
    monogramBorder: 'rgba(124, 58, 237, 0.32)',
    monogramText: '#5B21B6',
    paperGrain: true
  },
  'neon-green': {
    bgStops: ['#060B09', '#0C1813', '#050907'],
    glowTopLeft: 'rgba(0, 230, 118, 0.20)',
    glowBottomRight: 'rgba(45, 212, 191, 0.14)',
    frameStroke: 'rgba(0, 230, 118, 0.40)',
    innerFrameStroke: 'rgba(45, 212, 191, 0.16)',
    accent: '#00E676',
    accentSoft: 'rgba(0, 230, 118, 0.22)',
    quoteMark: 'rgba(0, 230, 118, 0.38)',
    quoteText: '#E8F3EC',
    titleText: '#F4FBF6',
    metaText: '#8AA696',
    divider: 'rgba(0, 230, 118, 0.26)',
    watermark: 'rgba(45, 212, 191, 0.70)',
    monogramBgTop: '#10241A',
    monogramBgBottom: '#07110C',
    monogramBorder: 'rgba(0, 230, 118, 0.45)',
    monogramText: '#00E676',
    paperGrain: false
  }
};

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function getBookMonogram(title: string): string {
  const words = (title || 'OB')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'OB';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const rawPara = paragraphs[pIdx].trim();
    if (!rawPara) {
      if (lines.length > 0 && lines[lines.length - 1] !== '') {
        lines.push('');
      }
      continue;
    }

    const words = rawPara.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        currentLine = candidate;
        continue;
      }

      if (currentLine) {
        lines.push(currentLine);
        currentLine = '';
      }

      // If a single word is wider than maxWidth, split gracefully by characters
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of Array.from(word)) {
          if (ctx.measureText(chunk + ch).width <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        currentLine = chunk;
      } else {
        currentLine = word;
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }

    if (pIdx < paragraphs.length - 1) {
      lines.push('');
    }
  }

  // Trim trailing empty spacer lines
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function truncateSingleLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

export function loadCoverImageSafely(
  coverUrl?: string | null,
  timeoutMs = 2500
): Promise<HTMLImageElement | null> {
  if (!coverUrl || !coverUrl.trim()) {
    return Promise.resolve(null);
  }
  const src = coverUrl.trim();
  const isInlineOrLocal =
    src.startsWith('data:') || src.startsWith('blob:') || src.startsWith('/');

  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    if (!isInlineOrLocal) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve(img);
      } else {
        resolve(null);
      }
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(null);
    };

    img.src = src;
  });
}

function drawPaperGrain(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  // Deterministic subtle warm specks so Cream theme feels like fine book paper (zero external assets)
  ctx.save();
  ctx.fillStyle = 'rgba(110, 92, 68, 0.032)';
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 650; i++) {
    const x = nextRand() * width;
    const y = nextRand() * height;
    const r = 0.8 + nextRand() * 1.4;
    ctx.fillRect(x, y, r, r);
  }
  ctx.restore();
}

function drawCoverOrMonogram(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  coverImage: HTMLImageElement | null,
  bookTitle: string,
  palette: CanvasThemePalette
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  drawRoundedRectPath(ctx, x, y, w, h, 16);
  ctx.fillStyle = palette.monogramBgTop;
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, 16);
  ctx.clip();

  if (coverImage) {
    const imgRatio = coverImage.naturalWidth / coverImage.naturalHeight;
    const boxRatio = w / h;
    let drawW = w;
    let drawH = h;
    let offsetX = x;
    let offsetY = y;

    if (imgRatio > boxRatio) {
      drawH = h;
      drawW = h * imgRatio;
      offsetX = x - (drawW - w) / 2;
    } else {
      drawW = w;
      drawH = w / imgRatio;
      offsetY = y - (drawH - h) / 2;
    }
    ctx.drawImage(coverImage, offsetX, offsetY, drawW, drawH);
  } else {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, palette.monogramBgTop);
    grad.addColorStop(1, palette.monogramBgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);

    // Subtle inner decorative line
    drawRoundedRectPath(ctx, x + 9, y + 9, w - 18, h - 18, 10);
    ctx.strokeStyle = palette.monogramBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Monogram initials
    const initials = getBookMonogram(bookTitle);
    ctx.fillStyle = palette.monogramText;
    ctx.font = `700 ${Math.round(w * 0.36)}px "Cinzel", "Lora", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials, x + w / 2, y + h / 2 + 2);
  }
  ctx.restore();

  // Crisp outer cover border
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, 16);
  ctx.strokeStyle = palette.monogramBorder;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

export function drawQuoteCardOnCanvas(
  canvas: HTMLCanvasElement,
  options: QuoteCardOptions,
  coverImage: HTMLImageElement | null
): void {
  const { width, height } = QUOTE_CARD_DIMENSIONS[options.aspect];
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const palette = CANVAS_THEME_PALETTES[options.theme] || CANVAS_THEME_PALETTES.oblivion;

  // 1. Background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, width * 0.85, height);
  bgGrad.addColorStop(0, palette.bgStops[0]);
  bgGrad.addColorStop(0.52, palette.bgStops[1]);
  bgGrad.addColorStop(1, palette.bgStops[2]);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Soft corner radial halos
  const halo1 = ctx.createRadialGradient(
    width * 0.14,
    height * 0.1,
    10,
    width * 0.14,
    height * 0.1,
    width * 0.72
  );
  halo1.addColorStop(0, palette.glowTopLeft);
  halo1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo1;
  ctx.fillRect(0, 0, width, height);

  const halo2 = ctx.createRadialGradient(
    width * 0.9,
    height * 0.86,
    10,
    width * 0.9,
    height * 0.86,
    width * 0.65
  );
  halo2.addColorStop(0, palette.glowBottomRight);
  halo2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo2;
  ctx.fillRect(0, 0, width, height);

  if (palette.paperGrain) {
    drawPaperGrain(ctx, width, height);
  }

  // 3. Outer & inner refined frame lines
  const frameInset = 44;
  ctx.save();
  drawRoundedRectPath(
    ctx,
    frameInset,
    frameInset,
    width - frameInset * 2,
    height - frameInset * 2,
    34
  );
  ctx.strokeStyle = palette.frameStroke;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  drawRoundedRectPath(
    ctx,
    frameInset + 14,
    frameInset + 14,
    width - (frameInset + 14) * 2,
    height - (frameInset + 14) * 2,
    24
  );
  ctx.strokeStyle = palette.innerFrameStroke;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  // Layout geometry per aspect ratio
  const padX = 112;
  const contentWidth = width - padX * 2;
  const footerHeight = options.aspect === '1:1' ? 210 : options.aspect === '9:16' ? 275 : 240;
  const footerTop = height - frameInset - footerHeight;
  const quoteZoneTop = frameInset + (options.aspect === '9:16' ? 170 : 110);
  const quoteZoneBottom = footerTop - 52;
  const quoteZoneHeight = Math.max(240, quoteZoneBottom - quoteZoneTop);

  // 4. Clean quote text & dynamic font sizing
  const cleanQuote =
    (options.quote || '').trim() || 'Bir paragraf seçin veya alıntınızı buraya yazın.';

  const maxFontSize = options.aspect === '9:16' ? 56 : options.aspect === '1:1' ? 48 : 52;
  const minFontSize = 26;
  const quoteMarkSpace = 92;
  const availableTextHeight = Math.max(150, quoteZoneHeight - quoteMarkSpace);

  let chosenFontSize = minFontSize;
  let chosenLineHeight = Math.round(minFontSize * 1.52);
  let chosenLines: string[] = [];

  for (let size = maxFontSize; size >= minFontSize; size -= 2) {
    const lineH = Math.round(size * 1.54);
    ctx.font = `500 ${size}px "Lora", Georgia, Cambria, "Times New Roman", serif`;
    const wrapped = wrapTextLines(ctx, cleanQuote, contentWidth);
    const totalH = wrapped.reduce((acc, line) => acc + (line === '' ? lineH * 0.55 : lineH), 0);
    if (totalH <= availableTextHeight) {
      chosenFontSize = size;
      chosenLineHeight = lineH;
      chosenLines = wrapped;
      break;
    }
    if (size === minFontSize) {
      chosenFontSize = size;
      chosenLineHeight = lineH;
      // Gracefully cap lines if text is extremely long
      const fitted: string[] = [];
      let usedH = 0;
      for (let i = 0; i < wrapped.length; i++) {
        const line = wrapped[i];
        const h = line === '' ? lineH * 0.55 : lineH;
        if (usedH + h > availableTextHeight) {
          if (fitted.length > 0) {
            const prev = fitted[fitted.length - 1];
            fitted[fitted.length - 1] = truncateSingleLine(ctx, `${prev}…`, contentWidth);
          }
          break;
        }
        fitted.push(line);
        usedH += h;
      }
      chosenLines = fitted;
    }
  }

  const blockTextHeight = chosenLines.reduce(
    (acc, line) => acc + (line === '' ? chosenLineHeight * 0.55 : chosenLineHeight),
    0
  );
  const fullQuoteBlockHeight = quoteMarkSpace + blockTextHeight;
  const blockStartY = quoteZoneTop + Math.max(0, (quoteZoneHeight - fullQuoteBlockHeight) / 2);

  // 5. Large decorative opening quotation mark + subtle accent bar
  ctx.save();
  ctx.fillStyle = palette.quoteMark;
  ctx.font = `700 132px "Cinzel", "Lora", Georgia, serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('“', padX - 8, blockStartY - 24);

  // Small accent dash beside quote mark
  ctx.fillStyle = palette.accent;
  drawRoundedRectPath(ctx, padX + 82, blockStartY + 34, 54, 4, 2);
  ctx.fill();
  ctx.restore();

  // 6. Quote body text
  ctx.save();
  ctx.fillStyle = palette.quoteText;
  ctx.font = `500 ${chosenFontSize}px "Lora", Georgia, Cambria, "Times New Roman", serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  let cursorY = blockStartY + quoteMarkSpace;
  for (const line of chosenLines) {
    if (line === '') {
      cursorY += chosenLineHeight * 0.55;
      continue;
    }
    ctx.fillText(line, padX, cursorY);
    cursorY += chosenLineHeight;
  }
  ctx.restore();

  // 7. Footer divider line
  ctx.save();
  const divGrad = ctx.createLinearGradient(padX, footerTop, width - padX, footerTop);
  divGrad.addColorStop(0, palette.accent);
  divGrad.addColorStop(0.35, palette.divider);
  divGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = divGrad;
  ctx.fillRect(padX, footerTop, contentWidth, 2);
  ctx.restore();

  // 8. Footer content: Cover thumbnail + Book title + Author/Chapter + OBLIVION watermark
  const coverW = options.aspect === '1:1' ? 96 : 112;
  const coverH = Math.round(coverW * 1.42);
  const footerInnerTop = footerTop + Math.round((footerHeight - coverH) / 2);
  const coverX = padX;
  const coverY = footerInnerTop;

  drawCoverOrMonogram(
    ctx,
    coverX,
    coverY,
    coverW,
    coverH,
    coverImage,
    options.bookTitle,
    palette
  );

  // Watermark on bottom-right
  ctx.save();
  ctx.font = `700 24px "Cinzel", "Lora", Georgia, serif`;
  const watermarkText = 'OBLIVION';
  const watermarkWidth = ctx.measureText(watermarkText).width + 24;
  ctx.fillStyle = palette.watermark;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(watermarkText, width - padX, coverY + coverH - 6);
  ctx.restore();

  // Book title + author/chapter metadata to the right of cover
  const textX = coverX + coverW + 28;
  const metaMaxWidth = Math.max(180, width - padX - textX - watermarkWidth - 16);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = palette.titleText;
  ctx.font = `700 30px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif`;

  const titleLines = wrapTextLines(ctx, options.bookTitle || 'OBLIVION', metaMaxWidth).slice(0, 2);
  if (titleLines.length === 2) {
    titleLines[1] = truncateSingleLine(ctx, titleLines[1], metaMaxWidth);
  }
  const titleLineH = 38;
  const subParts: string[] = [];
  if (options.bookAuthor && options.bookAuthor.trim() && options.bookAuthor !== 'Bilinmeyen Yazar') {
    subParts.push(options.bookAuthor.trim());
  }
  if (options.chapterTitle && options.chapterTitle.trim()) {
    subParts.push(options.chapterTitle.trim());
  }
  const subtitleRaw = subParts.join(' · ');

  const totalMetaH = titleLines.length * titleLineH + (subtitleRaw ? 34 : 0);
  let metaY = coverY + Math.max(0, (coverH - totalMetaH) / 2);

  for (const tl of titleLines) {
    ctx.fillText(tl, textX, metaY);
    metaY += titleLineH;
  }

  if (subtitleRaw) {
    ctx.fillStyle = palette.metaText;
    ctx.font = `500 22px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(truncateSingleLine(ctx, subtitleRaw, metaMaxWidth), textX, metaY + 8);
  }
  ctx.restore();
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        resolve(blob);
      }, 'image/png');
    } catch (err) {
      reject(err);
    }
  });
}

export async function renderQuoteCardToBlob(options: QuoteCardOptions): Promise<Blob> {
  const coverImage = await loadCoverImageSafely(options.coverUrl, 2500);

  // First attempt: with loaded cover image (if available)
  const primaryCanvas = document.createElement('canvas');
  drawQuoteCardOnCanvas(primaryCanvas, options, coverImage);

  try {
    const blob = await canvasToPngBlob(primaryCanvas);
    if (blob) return blob;
  } catch {
    // CORS taint or security error — fall through cleanly to monogram fallback
  }

  // Guaranteed clean fallback without external cover image
  const cleanCanvas = document.createElement('canvas');
  drawQuoteCardOnCanvas(cleanCanvas, options, null);
  const fallbackBlob = await canvasToPngBlob(cleanCanvas);
  if (!fallbackBlob) {
    throw new Error('PNG kart oluşturulamadı.');
  }
  return fallbackBlob;
}

export function buildQuoteCardFilename(bookTitle: string): string {
  const trMap: Record<string, string> = {
    ç: 'c',
    ğ: 'g',
    ı: 'i',
    ö: 'o',
    ş: 's',
    ü: 'u',
    Ç: 'c',
    Ğ: 'g',
    İ: 'i',
    I: 'i',
    Ö: 'o',
    Ş: 's',
    Ü: 'u'
  };
  const slug = (bookTitle || 'kitap')
    .replace(/[çğıöşüÇĞİIÖŞÜ]/g, (ch) => trMap[ch] || ch)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `oblivion-alinti-${slug || 'kitap'}.png`;
}
