import JSZip from 'jszip';

/**
 * A short manga of our own, made of pictures only, to try reading speech bubbles: every page is an image
 * (an SVG drawn here), so its text is not text the reader can select, as in a real scanned manga.
 */

const FONT = "'Noto Sans JP', 'Hiragino Kaku Gothic ProN', 'Yu Gothic', 'Droid Sans Japanese', sans-serif";

// In vertical text these marks take their vertical forms, as a manga letterer would set them.
const VERTICAL_FORMS: Record<string, string> = {
  '、': '︑', '。': '︒', '「': '﹁', '」': '﹂', '…': '︙', 'ー': '︱', '！': '！', '？': '？',
};
const SMALL_KANA = /[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]/;

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Columns of vertical text, the first on the right, centred on (cx, cy). */
const verticalText = (columns: string[], cx: number, cy: number, size: number, weight = 700): string => {
  const pitch = size * 1.3;
  const longest = Math.max(...columns.map((column) => Array.from(column).length));
  const top = cy - (longest * size * 1.05) / 2;
  const right = cx + ((columns.length - 1) * pitch) / 2;
  return columns.map((column, columnIndex) => {
    const x = right - columnIndex * pitch;
    return Array.from(column).map((char, index) => {
      const glyph = VERTICAL_FORMS[char] ?? char;
      // Small kana sit a little to the right and up in their square.
      const shift = SMALL_KANA.test(char) ? size * 0.1 : 0;
      const y = top + index * size * 1.05 + size / 2;
      return `<text x="${(x + shift).toFixed(1)}" y="${(y - shift).toFixed(1)}" font-size="${size}" font-weight="${weight}" text-anchor="middle" dominant-baseline="central">${escapeXml(glyph)}</text>`;
    }).join('');
  }).join('');
};

/** A speech bubble with its tail pointing at (tailX, tailY). */
const bubble = (cx: number, cy: number, columns: string[], tailX: number, tailY: number, size = 26): string => {
  const longest = Math.max(...columns.map((column) => Array.from(column).length));
  const rx = (columns.length * size * 1.3) / 2 + size * 0.9;
  const ry = (longest * size * 1.05) / 2 + size * 0.9;
  const tailBaseX = cx + (tailX > cx ? rx * 0.35 : -rx * 0.35);
  const tailBaseY = cy + (tailY > cy ? ry * 0.8 : -ry * 0.8);
  return `<g>
    <path d="M${tailBaseX - 12},${tailBaseY} L${tailX},${tailY} L${tailBaseX + 12},${tailBaseY} Z" fill="#fff" stroke="#111" stroke-width="3" stroke-linejoin="round"/>
    <ellipse cx="${cx}" cy="${cy}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="#fff" stroke="#111" stroke-width="3"/>
    <g fill="#111" font-family="${FONT}">${verticalText(columns, cx, cy, size)}</g>
  </g>`;
};

/** A narration box, square-cornered. */
const caption = (x: number, y: number, columns: string[], size = 20): string => {
  const longest = Math.max(...columns.map((column) => Array.from(column).length));
  const width = columns.length * size * 1.3 + size;
  const height = longest * size * 1.05 + size;
  return `<g>
    <rect x="${x}" y="${y}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" fill="#fffbea" stroke="#111" stroke-width="2.5"/>
    <g fill="#111" font-family="${FONT}">${verticalText(columns, x + width / 2, y + height / 2, size, 500)}</g>
  </g>`;
};

/** A simple figure: a round head with hair and a body. */
const person = (cx: number, cy: number, scale: number, hair: string, mouth: 'smile' | 'open' | 'worried'): string => {
  const head = 46 * scale;
  const mouths = {
    smile: `M${cx - 12 * scale},${cy + 14 * scale} Q${cx},${cy + 26 * scale} ${cx + 12 * scale},${cy + 14 * scale}`,
    open: `M${cx - 9 * scale},${cy + 14 * scale} Q${cx},${cy + 32 * scale} ${cx + 9 * scale},${cy + 14 * scale} Z`,
    worried: `M${cx - 12 * scale},${cy + 22 * scale} Q${cx},${cy + 12 * scale} ${cx + 12 * scale},${cy + 22 * scale}`,
  };
  return `<g stroke="#111" stroke-width="${3 * scale}" stroke-linecap="round">
    <path d="M${cx - head * 1.1},${cy + head * 3.2} Q${cx},${cy + head * 1.1} ${cx + head * 1.1},${cy + head * 3.2}" fill="#dfe7f2"/>
    <circle cx="${cx}" cy="${cy}" r="${head}" fill="#fff3e6"/>
    <path d="M${cx - head},${cy - head * 0.1} Q${cx - head * 0.9},${cy - head * 1.25} ${cx},${cy - head * 1.05} Q${cx + head * 0.9},${cy - head * 1.25} ${cx + head},${cy - head * 0.1} Q${cx + head * 0.3},${cy - head * 0.55} ${cx - head},${cy - head * 0.1} Z" fill="${hair}"/>
    <circle cx="${cx - 15 * scale}" cy="${cy}" r="${3.5 * scale}" fill="#111"/>
    <circle cx="${cx + 15 * scale}" cy="${cy}" r="${3.5 * scale}" fill="#111"/>
    <path d="${mouths[mouth]}" fill="${mouth === 'open' ? '#c0392b' : 'none'}"/>
  </g>`;
};

const page = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 900" width="600" height="900">
  <rect width="600" height="900" fill="#fff"/>
  ${content}
</svg>`;

let panelCount = 0;
/** A panel: what is drawn in it stays inside its frame. */
const panel = (x: number, y: number, width: number, height: number, inner: string) => {
  panelCount += 1;
  const id = `panel${panelCount}`;
  return `<g>
    <clipPath id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath>
    <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fafafa"/>
    <g clip-path="url(#${id})">${inner}</g>
    <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="none" stroke="#111" stroke-width="4"/>
  </g>`;
};

const PAGES: string[] = [
  // Cover.
  page(`
    <clipPath id="cover"><rect x="30" y="30" width="540" height="840"/></clipPath>
    <rect x="30" y="30" width="540" height="840" fill="#fdf2e9" stroke="#111" stroke-width="5"/>
    <g clip-path="url(#cover)">${person(300, 470, 2.2, '#3b2a20', 'smile')}</g>
    <g fill="#c0392b" font-family="${FONT}">${verticalText(['吹き出し', 'テスト'], 470, 220, 58, 900)}</g>
    <g fill="#333" font-family="${FONT}">${verticalText(['見本の漫画'], 110, 230, 26, 500)}</g>
  `),
  page(`
    ${panel(20, 20, 560, 420, `
      ${person(170, 250, 1.6, '#7b3f1d', 'open')}
      ${bubble(420, 200, ['おはよう！', '今日はいい', '天気だね。'], 250, 260)}
    `)}
    ${panel(20, 460, 560, 420, `
      ${person(420, 700, 1.6, '#222', 'smile')}
      ${bubble(190, 640, ['うん、', '散歩に', '行こうか？'], 360, 690)}
    `)}
  `),
  page(`
    ${panel(20, 20, 560, 300, `
      <rect x="60" y="190" width="480" height="110" fill="#e8e3da" stroke="#111" stroke-width="2"/>
      <path d="M90,190 L90,120 L200,120 L200,190 M260,190 L260,90 L380,90 L380,190 M430,190 L430,130 L520,130 L520,190" fill="#f4efe6" stroke="#111" stroke-width="2"/>
      ${caption(470, 40, ['駅前の', '商店街。'])}
    `)}
    ${panel(20, 340, 270, 540, `
      ${person(150, 740, 1.4, '#7b3f1d', 'worried')}
      ${bubble(150, 520, ['あれ…', '財布を', '忘れ', 'ちゃった！'], 160, 680, 24)}
    `)}
    ${panel(310, 340, 270, 540, `
      ${person(450, 740, 1.4, '#222', 'smile')}
      ${bubble(445, 520, ['仕方ない', 'なあ。', '貸して', 'あげるよ。'], 450, 680, 24)}
    `)}
  `),
  page(`
    ${panel(20, 20, 560, 560, `
      ${person(300, 380, 2, '#7b3f1d', 'open')}
      ${bubble(440, 150, ['ありがとう！', '明日、', '必ず返すね。'], 350, 300)}
      <g fill="#c0392b" font-family="${FONT}" transform="rotate(-8 110 160)">${verticalText(['ドキドキ'], 110, 160, 34, 900)}</g>
    `)}
    ${panel(20, 600, 560, 280, `
      ${person(170, 760, 1.2, '#222', 'smile')}
      ${bubble(380, 730, ['約束', 'だよ。'], 230, 760, 24)}
    `)}
  `),
];

export async function createSampleMangaEpub(): Promise<Blob> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );

  PAGES.forEach((svg, index) => {
    zip.file(`OEBPS/images/p${index}.svg`, svg);
    zip.file(
      `OEBPS/p${index}.xhtml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head><meta charset="UTF-8"/><title>${index === 0 ? '表紙' : `${index}ページ`}</title></head>
<body style="margin:0;text-align:center"><img src="images/p${index}.svg" alt=""/></body>
</html>`,
    );
  });

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ja" lang="ja">
<head><meta charset="UTF-8"/><title>目次</title></head>
<body><nav epub:type="toc"><ol>
${PAGES.map((_, index) => `  <li><a href="p${index}.xhtml">${index === 0 ? '表紙' : `${index}ページ`}</a></li>`).join('\n')}
</ol></nav></body>
</html>`,
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="ja">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:yomisuba:sample-manga</dc:identifier>
    <dc:title>吹き出しテスト</dc:title>
    <dc:creator>Yomisuba</dc:creator>
    <dc:language>ja</dc:language>
    <meta property="dcterms:modified">2026-12-09T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${PAGES.map((_, index) => `    <item id="img${index}" href="images/p${index}.svg" media-type="image/svg+xml"${index === 0 ? ' properties="cover-image"' : ''}/>
    <item id="p${index}" href="p${index}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
  </manifest>
  <spine page-progression-direction="rtl">
${PAGES.map((_, index) => `    <itemref idref="p${index}"/>`).join('\n')}
  </spine>
</package>`,
  );

  return zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}
