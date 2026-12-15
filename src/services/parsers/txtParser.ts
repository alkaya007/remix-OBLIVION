import type { ParsedBookResult } from '../../types';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatToParagraphs(rawText: string): string {
  if (!rawText) return '';
  const paragraphs = rawText.split(/\r?\n\s*\r?\n/);
  return paragraphs
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br>')}</p>`)
    .join('\n');
}

export async function parseTxtFile(file: File): Promise<ParsedBookResult> {
  const rawText = await file.text();
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  if (!text.trim()) {
    throw new Error('Metin dosyası boş.');
  }

  const fileName = file.name.replace(/\.[^/.]+$/, '');
  const numWord =
    '(?:Bir|İki|Üç|Dört|Beş|Altı|Yedi|Sekiz|Dokuz|On|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten)';
  const chapterPattern = new RegExp(
    `(?:^|\\n)[ \\t]*(?:` +
      `={2,}[ \\t]*(?:[^=\\s\\n][^\\n]{0,160}?[^=\\s\\n]|[^=\\s\\n])[ \\t]*={2,}` +
      `|(?:Bölüm|Bolum|Chapter|Kısım|Kisim|Cilt|Volume|Vol\\.|Ch\\.|Part|Episode|Ep\\.)[ \\t]*:?[ \\t]*(?:\\d+(?:[.,]\\d+)?|[IVXLCDM]+|${numWord})(?:[ \\t]*[:.\\-–—][ \\t]*[^\\n]{1,140}|[ \\t]+[^\\n]{1,70})?` +
      `|\\d+(?:[.,]\\d+)?\\.[ \\t]*(?:Bölüm|Bolum|Chapter|Kısım|Kisim)(?:[ \\t]*[:.\\-–—]?[ \\t]*[^\\n]{0,120})?` +
      `|#{1,3}[ \\t]+[^\\n]{1,140}` +
      `)[ \\t]*(?=\\n|$)`,
    'gi'
  );

  const chapters: Array<{ index: number; title: string; content: string }> = [];
  const matches: Array<{ index: number; title: string }> = [];
  let match: RegExpExecArray | null;

  while ((match = chapterPattern.exec(text)) !== null) {
    const startsWithNewline = match[0].startsWith('\n');
    const lineStart = startsWithNewline ? match.index + 1 : match.index;
    const rawHeading = match[0].trim();
    const title = rawHeading
      .replace(/^#{1,3}\s+/, '')
      .replace(/^={2,}\s*/, '')
      .replace(/\s*={2,}$/, '')
      .trim();
    if (title.length > 0 && !/^[=\-_*~#.\s]+$/.test(title)) {
      matches.push({
        index: lineStart,
        title
      });
    }
  }

  if (matches.length >= 1) {
    if (matches[0].index > 0) {
      const introText = text.substring(0, matches[0].index).trim();
      if (introText.length > 50) {
        chapters.push({
          index: 0,
          title: 'Giriş / Başlangıç',
          content: formatToParagraphs(introText)
        });
      }
    }

    if (matches.length > 1) {
      for (let i = 0; i < matches.length; i++) {
        const current = matches[i];
        const start = current.index;
        const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
        const rawContent = text.substring(start, end).trim();

        if (rawContent.length > 0) {
          chapters.push({
            index: chapters.length,
            title: current.title,
            content: formatToParagraphs(rawContent)
          });
        }
      }
    } else {
      const singleBody = text.substring(matches[0].index).trim();
      const chunkSize = 15000;
      if (singleBody.length <= chunkSize) {
        if (singleBody.length > 0) {
          chapters.push({
            index: chapters.length,
            title: matches[0].title,
            content: formatToParagraphs(singleBody)
          });
        }
      } else {
        let currentPos = 0;
        let partNum = 1;
        while (currentPos < singleBody.length) {
          let endPos = currentPos + chunkSize;
          if (endPos >= singleBody.length) {
            endPos = singleBody.length;
          } else {
            const nextParagraph = singleBody.indexOf('\n\n', endPos);
            if (nextParagraph !== -1 && nextParagraph - endPos < 2000) {
              endPos = nextParagraph;
            } else {
              const nextLine = singleBody.indexOf('\n', endPos);
              if (nextLine !== -1 && nextLine - endPos < 500) {
                endPos = nextLine;
              }
            }
          }
          if (endPos <= currentPos) {
            endPos = Math.min(currentPos + chunkSize, singleBody.length);
          }
          const chunk = singleBody.substring(currentPos, endPos).trim();
          if (chunk.length > 0) {
            chapters.push({
              index: chapters.length,
              title: partNum === 1 ? matches[0].title : `${matches[0].title} (${partNum})`,
              content: formatToParagraphs(chunk)
            });
            partNum++;
          }
          currentPos = endPos;
        }
      }
    }
  } else {
    const chunkSize = 15000;
    const trimmedText = text.trim();

    if (trimmedText.length <= chunkSize) {
      chapters.push({
        index: 0,
        title: 'Tam Metin',
        content: formatToParagraphs(trimmedText)
      });
    } else {
      let currentPos = 0;
      let partNum = 1;
      while (currentPos < text.length) {
        let endPos = currentPos + chunkSize;
        if (endPos >= text.length) {
          endPos = text.length;
        } else {
          const nextParagraph = text.indexOf('\n\n', endPos);
          if (nextParagraph !== -1 && nextParagraph - endPos < 2000) {
            endPos = nextParagraph;
          } else {
            const nextLine = text.indexOf('\n', endPos);
            if (nextLine !== -1 && nextLine - endPos < 500) {
              endPos = nextLine;
            } else {
              const nextSpace = text.indexOf(' ', endPos);
              if (nextSpace !== -1 && nextSpace - endPos < 100) {
                endPos = nextSpace;
              }
            }
          }
        }

        if (endPos <= currentPos) {
          endPos = Math.min(currentPos + chunkSize, text.length);
        }

        const chunk = text.substring(currentPos, endPos).trim();
        if (chunk.length > 0) {
          chapters.push({
            index: chapters.length,
            title: `Parça ${partNum++}`,
            content: formatToParagraphs(chunk)
          });
        }
        currentPos = endPos;
      }
    }
  }

  if (chapters.length === 0) {
    throw new Error('Metin dosyasında okunabilir içerik bulunamadı.');
  }

  const now = Date.now();

  return {
    book: {
      id: 'book_' + now + '_' + Math.random().toString(36).slice(2, 8),
      title: fileName,
      author: 'Bilinmeyen Yazar',
      format: 'txt',
      cover: null,
      coverImage: null,
      rating: 0,
      notes: '',
      totalChapters: chapters.length,
      currentChapterIndex: 0,
      scrollProgress: 0,
      readChapters: [],
      lastReadTime: now,
      addedAt: now,
      lastActivityAt: now,
      createdAt: now
    },
    chapters
  };
}
