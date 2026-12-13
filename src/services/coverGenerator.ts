const coverCache = new Map<string, string>();
const MAX_COVER_CACHE = 80;

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['Adsız Kitap'];

  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        lines.push(word);
        current = '';
      }
      if (lines.length >= maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].filter(Boolean).join(' ');
        if (rest) {
          let clipped = rest;
          while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
            clipped = clipped.slice(0, -1).trimEnd();
          }
          lines.push(clipped !== rest ? `${clipped}…` : clipped);
        }
        return lines;
      }
    }
  }

  if (current) lines.push(current);
  return lines;
}

export function generateAutoCoverDataUrl(title: string, author: string): string {
  const safeTitle = (title || 'Adsız Kitap').trim();
  const safeAuthor = (author || 'Bilinmeyen Yazar').trim();
  const cacheKey = `${safeTitle}::${safeAuthor}`;

  const cached = coverCache.get(cacheKey);
  if (cached) return cached;

  if (typeof document === 'undefined') return '';

  const width = 400;
  const height = 600;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Deep obsidian & midnight purple gradient background
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#09080E');
  bgGrad.addColorStop(0.5, '#131024');
  bgGrad.addColorStop(1, '#1C1333');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle arcane purple radial glow near center-top
  const auraTop = ctx.createRadialGradient(width * 0.5, height * 0.28, 12, width * 0.5, height * 0.28, 220);
  auraTop.addColorStop(0, 'rgba(139, 92, 246, 0.34)');
  auraTop.addColorStop(0.55, 'rgba(168, 85, 247, 0.12)');
  auraTop.addColorStop(1, 'rgba(9, 8, 14, 0)');
  ctx.fillStyle = auraTop;
  ctx.fillRect(0, 0, width, height);

  // Bottom shadow glow
  const auraBottom = ctx.createRadialGradient(width * 0.5, height * 0.88, 10, width * 0.5, height * 0.88, 180);
  auraBottom.addColorStop(0, 'rgba(109, 40, 217, 0.22)');
  auraBottom.addColorStop(1, 'rgba(9, 8, 14, 0)');
  ctx.fillStyle = auraBottom;
  ctx.fillRect(0, 0, width, height);

  // Ornate inner silver-purple double frame
  ctx.strokeStyle = 'rgba(139, 92, 246, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, width - 36, height - 36);

  ctx.strokeStyle = 'rgba(226, 232, 240, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(26, 26, width - 52, height - 52);

  // Top mystic diamond star emblem
  const cx = width / 2;
  const crestY = 92;
  ctx.save();
  ctx.translate(cx, crestY);
  ctx.strokeStyle = 'rgba(168, 85, 247, 0.75)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, -22);
  ctx.lineTo(14, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(-14, 0);
  ctx.closePath();
  ctx.stroke();

  ctx.fillStyle = '#C4B5FD';
  ctx.beginPath();
  ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Horizontal filigree line below crest
  const lineGrad = ctx.createLinearGradient(70, 0, width - 70, 0);
  lineGrad.addColorStop(0, 'rgba(139, 92, 246, 0)');
  lineGrad.addColorStop(0.5, 'rgba(196, 181, 253, 0.65)');
  lineGrad.addColorStop(1, 'rgba(139, 92, 246, 0)');
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(70, 142);
  ctx.lineTo(width - 70, 142);
  ctx.stroke();

  // Book title (auto-scaled serif typography)
  const titleFontSize = safeTitle.length > 48 ? 24 : safeTitle.length > 26 ? 28 : 34;
  ctx.font = `700 ${titleFontSize}px Cinzel, Lora, Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lines = wrapTextLines(ctx, safeTitle, width - 84, 5);
  const lineHeight = Math.round(titleFontSize * 1.32);
  const totalTextHeight = lines.length * lineHeight;
  const startY = Math.max(195, height * 0.45 - totalTextHeight / 2 + lineHeight / 2);

  ctx.shadowColor = 'rgba(139, 92, 246, 0.45)';
  ctx.shadowBlur = 14;
  ctx.fillStyle = '#E2E8F0';
  lines.forEach((line, idx) => {
    ctx.fillText(line, cx, startY + idx * lineHeight);
  });
  ctx.shadowBlur = 0;

  // Divider above author
  const authorDividerY = height - 126;
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(110, authorDividerY);
  ctx.lineTo(width - 110, authorDividerY);
  ctx.stroke();

  // Author name
  ctx.font = '600 16px "Plus Jakarta Sans", -apple-system, sans-serif';
  ctx.fillStyle = '#CBD5E1';
  const authorLines = wrapTextLines(ctx, safeAuthor, width - 90, 2);
  authorLines.forEach((line, idx) => {
    ctx.fillText(line, cx, height - 92 + idx * 22);
  });

  // Subtle brand mark at bottom
  ctx.font = '700 10px Cinzel, Georgia, serif';
  ctx.fillStyle = 'rgba(196, 181, 253, 0.45)';
  ctx.fillText('O B L I V I O N', cx, height - 42);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  if (coverCache.size >= MAX_COVER_CACHE) {
    const firstKey = coverCache.keys().next().value;
    if (firstKey) coverCache.delete(firstKey);
  }
  coverCache.set(cacheKey, dataUrl);
  return dataUrl;
}
