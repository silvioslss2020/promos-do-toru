// Reads the title and prices from a screenshot of a product page, on the phone itself.
let worker;

const load = src => new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = src;
  s.onload = ok;
  s.onerror = () => fail(Error('ocr'));
  document.head.append(s);
});

async function start() {
  if (!self.Tesseract) await load('ocr/tesseract.min.js');
  const base = new URL('ocr/', document.baseURI).href;
  return self.Tesseract.createWorker('por', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base, workerBlobURL: false });
}

// Finds "R$" followed by a number in a line and returns where it is and how tall its digits are.
function price(symbols) {
  const at = symbols.findIndex((s, i) => s.text === '$' || (s.text === 'R' && /[$S]/.test(symbols[i + 1]?.text || '')));
  if (at < 0) return null;
  const first = symbols.slice(at + 1).find(s => /\d/.test(s.text));
  if (!first) return null;
  const sign = symbols[at].text === '$' ? symbols[at] : symbols[at + 1];
  const raw = symbols.slice(symbols.indexOf(first)).map(s => s.text).join('').replace(/\D/g, '');
  return { raw, tall: first.bbox.y1 - first.bbox.y0, x: sign.bbox.x1, left: symbols[Math.max(0, at - 1)].bbox.x0, y0: first.bbox.y0, y1: first.bbox.y1 };
}

const number = text => {
  const m = text.replace(/\s/g, '').match(/^(?:R?\$)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/);
  return m ? Number(m[1].replace(/\./g, '') + '.' + (m[2] || '00')) : 0;
};

// A black-or-white copy of part of the image: ink is whatever differs from the background.
function inkOf(canvas, x, y, w, h) {
  x = Math.max(0, Math.round(x));
  y = Math.max(0, Math.round(y));
  w = Math.min(canvas.width - x, Math.round(w));
  h = Math.min(canvas.height - y, Math.round(h));
  const px = canvas.getContext('2d').getImageData(x, y, w, h).data;
  const light = new Uint8Array(w * h);
  const count = new Uint32Array(256);
  for (let i = 0; i < light.length; i++) count[light[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11]++;
  const back = count.indexOf(Math.max(...count));
  const on = light.map(v => (Math.abs(v - back) > 55 ? 1 : 0));
  return { x, y, w, h, on };
}

// Reads a few digits on their own, enlarged, which is far more reliable than reading them in the page.
async function digits(ocr, ink, x0, x1, y0, y1, allowed) {
  const pad = 20;
  const scale = 56 / (y1 - y0 + 1);
  const small = document.createElement('canvas');
  small.width = x1 - x0 + 1;
  small.height = y1 - y0 + 1;
  const g = small.getContext('2d');
  const image = g.createImageData(small.width, small.height);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = ((y - y0) * small.width + x - x0) * 4;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = ink.on[y * ink.w + x] ? 0 : 255;
    image.data[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  const big = document.createElement('canvas');
  big.width = small.width * scale + pad * 2;
  big.height = small.height * scale + pad * 2;
  const b = big.getContext('2d');
  b.fillStyle = '#fff';
  b.fillRect(0, 0, big.width, big.height);
  b.drawImage(small, pad, pad, small.width * scale, small.height * scale);
  await ocr.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: allowed });
  return (await ocr.recognize(big)).data.text.trim();
}

// Mercado Livre prints the cents small and raised after the price, so they are read apart.
async function currentPrice(ocr, canvas, at) {
  const { tall } = at;
  const ink = inkOf(canvas, at.x + 1, at.y0 - tall * 0.12, tall * 8, tall * 1.37);
  const runs = [];
  for (let x = 0; x < ink.w; x++) {
    let top = -1;
    let bottom = -1;
    for (let y = 0; y < ink.h; y++) if (ink.on[y * ink.w + x]) { if (top < 0) top = y; bottom = y; }
    const last = runs.at(-1);
    if (top < 0) continue;
    if (last && last.x1 === x - 1) Object.assign(last, { x1: x, top: Math.min(last.top, top), bottom: Math.max(last.bottom, bottom) });
    else runs.push({ x0: x, x1: x, top, bottom });
  }
  const start = runs.findIndex(r => r.bottom - r.top > tall * 0.8);
  if (start < 0) return 0;
  const base = runs[start].bottom;
  const whole = [];
  const cents = [];
  for (const r of runs.slice(start)) {
    const gap = r.x0 - (cents.at(-1) || whole.at(-1) || r).x1;
    if (gap > tall * 0.45) break;
    const raised = r.bottom < base - tall * 0.25;
    if (raised && r.bottom - r.top > tall * 0.3) cents.push(r);
    else if (cents.length || raised) break;
    else whole.push(r);
  }
  const read = list => digits(ocr, ink, list[0].x0, list.at(-1).x1, Math.min(...list.map(r => r.top)), Math.max(...list.map(r => r.bottom)), '0123456789.,');
  const main = (await read(whole)).replace(/[.,]$/, '');
  // Two separate readings have to agree on the price, otherwise only the advertised discount can confirm it.
  at.sure = at.raw.startsWith(main.split(',')[0].replace(/\D/g, ''));
  if (!cents.length) return number(main);
  let small = (await read(cents)).replace(/\D/g, '');
  if (small.length !== 2 && cents.length === 2) small = ((await read([cents[0]])) + (await read([cents[1]]))).replace(/\D/g, '');
  // Without both digits the price would be wrong, so it is left for the person to type.
  return small.length === 2 && !main.includes(',') ? number(main + ',' + small) : 0;
}

// The old price sits right above, crossed out, sometimes in separate pieces ("R$", reais, raised cents).
// Each piece has its line erased before reading.
async function oldPrice(ocr, canvas, at) {
  const { tall } = at;
  const ink = inkOf(canvas, at.left - tall * 0.5, at.y0 - tall * 2.6, tall * 12, tall * 2.45);
  const on = (x, y) => ink.on[y * ink.w + x];
  let strike = null;
  for (let y = 0; y < ink.h; y++) for (let x = 0, run = 0; x <= ink.w; x++) {
    if (x < ink.w && on(x, y)) run++;
    else {
      if (run > tall * 0.6 && run < tall * 10 && (!strike || run > strike.run)) strike = { run, y };
      run = 0;
    }
  }
  if (!strike) return 0;
  const filled = y => { for (let x = 0; x < ink.w; x++) if (on(x, y)) return true; return false; };
  let top = strike.y;
  let bottom = strike.y;
  while (top > 0 && filled(top - 1)) top--;
  while (bottom < ink.h - 1 && filled(bottom + 1)) bottom++;
  if (bottom - top > tall * 1.6) return 0;

  const pieces = [];
  for (let x = 0; x < ink.w; x++) {
    let used = false;
    for (let y = top; y <= bottom && !used; y++) used = !!on(x, y);
    if (!used) continue;
    if (pieces.at(-1)?.x1 === x - 1) pieces.at(-1).x1 = x;
    else pieces.push({ x0: x, x1: x });
  }
  const struck = [];
  for (const p of pieces) {
    const rows = [];
    for (let y = top; y <= bottom; y++) {
      let count = 0;
      for (let x = p.x0; x <= p.x1; x++) count += on(x, y);
      if (count >= (p.x1 - p.x0 + 1) * 0.93) rows.push(y);
    }
    if (!rows.length || rows.length > tall * 0.25) { if (struck.length) break; continue; }
    const above = rows[0] - 1;
    const below = rows.at(-1) + 1;
    if (above < top || below > bottom) { if (struck.length) break; continue; }
    for (let x = p.x0; x <= p.x1; x++) if (!(on(x, above) && on(x, below))) for (const y of rows) ink.on[y * ink.w + x] = 0;
    const used = y => { for (let x = p.x0; x <= p.x1; x++) if (on(x, y)) return true; return false; };
    p.top = top;
    p.bottom = bottom;
    while (p.top < above && !used(p.top)) p.top++;
    while (p.bottom > below && !used(p.bottom)) p.bottom--;
    struck.push(p);
  }
  const read = (p, allowed) => digits(ocr, ink, p.x0, p.x1, p.top, p.bottom, allowed);
  if (struck.length === 1) return number(await read(struck[0], 'R$0123456789.,'));
  if (struck.length < 2 || struck.length > 3) return 0;
  const [, whole, cents] = struck;
  const reais = (await read(whole, '0123456789.,')).replace(/[.,]$/, '');
  if (!cents) return number(reais);
  const small = (await read(cents, '0123456789')).replace(/\D/g, '');
  return small.length === 2 ? number(reais + ',' + small) : 0;
}

// Parts of the page that are not the title. Most only count at the start of a line, because words
// such as "1.83 x 1.83m", "1/2" or "caramelizado" are common inside titles.
const SKIP = /R\$|%\s*off|\bvendidos?\b|compartilhamento|avaliaç|^\W*(enviar para|frete|chega|receba|buscar|loja oficial|ver |mais vendido|cupom|parcel|em \d+\s*x|estoque|quantidade|comprar|carrinho|compartilh|patrocinad|ganhos|melhor preço|afiliad|meli\b|meios de|devolu)|^\W*(novo|usado)\W*(\||\+|$)|^\W*\d+\s*\/\s*\d+\W*$/i;
const OPTION = /^[^:]{3,32}:\s/;

// In "1,2l" the letter for liters is often read as the digit 1.
const liters = t => (/copo|garrafa|caneca|jarra|panela|squeeze|t[eé]rmic|fryer|fritadeira|chaleira|cooler/i.test(t) ? t.replace(/\b(\d,\d)1(?=\s|$)/g, '$1l') : t);

function interpret(lines, canvas) {
  const { width, height } = canvas;
  const main = lines
    .filter(l => !/\d+\s*x\b|parcel|economi|ganh|acima de|a partir/i.test(l.text))
    .map(l => price(l.words.flatMap(w => w.symbols)))
    .reduce((a, b) => (b && (!a || b.tall > a.tall * 1.05) ? b : a), null);
  const off = main && lines.filter(l => Math.abs((l.bbox.y0 + l.bbox.y1 - main.y0 - main.y1) / 2) < main.tall * 1.5).map(l => l.text.match(/(\d{1,2})\s*%\s*OFF/i)).find(Boolean);
  const limit = main ? main.y0 - main.tall * 1.6 : height;
  const groups = [];
  for (const l of lines) {
    // Drops icons that sit apart on the right, such as the favorite button.
    const words = l.words.filter((w, i, all) => all.slice(1, i + 1).every((v, j) => v.bbox.x0 - all[j].bbox.x1 < width * 0.05));
    const text = words.map(w => w.text).join(' ').trim();
    if (l.bbox.y0 < height * 0.05 || l.bbox.y1 > limit || l.confidence < 60 || SKIP.test(text) || !/[a-zà-ú]{3}/i.test(text)) continue;
    const tall = l.bbox.y1 - l.bbox.y0;
    const last = groups.at(-1);
    const joins = last && l.bbox.y0 - last.y1 < tall * 1.1 && Math.abs(l.bbox.x0 - last.x0) < width * 0.05;
    if (!joins && OPTION.test(text)) continue;
    if (joins) {
      last.text += ' ' + text;
      last.y1 = l.bbox.y1;
    } else groups.push({ text, x0: l.bbox.x0, y0: l.bbox.y0, y1: l.bbox.y1 });
  }
  const title = groups.filter(g => g.text.split(' ').length > 2).sort((a, b) => b.text.length - a.text.length)[0];
  let area = null;
  if (main && title && limit - title.y1 > height * 0.12) area = [0, title.y1 + height * 0.01, width, limit - height * 0.01];
  const top = height * 0.02;
  if (title && title.y0 > height * 0.25) {
    const g = canvas.getContext('2d');
    const px = (x, y) => g.getImageData(Math.round(x), Math.round(y), 1, 1).data;
    const alike = (a, b) => Math.max(...[0, 1, 2].map(i => Math.abs(a[i] - b[i]))) < 5;
    // Photo at the top of the page: it ends where the color of the left edge changes or where the page text begins.
    const first = lines.find(l => l.bbox.y0 > height * 0.2 && l.bbox.y0 < title.y0 && l.bbox.x0 < width * 0.09 && l.confidence > 60 && SKIP.test(l.text.trim()));
    const end = Math.min(title.y0, first ? first.bbox.y0 : height);
    const edge = px(2, height * 0.2);
    let bottom = Math.round(height * 0.2);
    while (bottom < end && alike(px(2, bottom), edge)) bottom++;
    let trim = 0;
    if (Math.min(edge[0], edge[1], edge[2]) >= 252) {
      // White page around a narrower photo. The rows used stay clear of the buttons drawn over it.
      const same = (x0, y0, w, h) => { const d = g.getImageData(x0, y0, w, h).data; for (let i = 0; i < d.length; i += 4) if (!alike([d[i], d[i + 1], d[i + 2]], edge)) return false; return true; };
      const y0 = Math.round(height * 0.09);
      const rows = Math.round(height * 0.28);
      while (trim < width * 0.3 && same(trim, y0, 1, rows) && same(width - 1 - trim, y0, 1, rows)) trim++;
      // The photo is about as tall as the screen is wide, and a blank band separates it from the text below.
      const blank = y => same(trim, y, width - trim * 2, 1);
      for (let y = Math.round(width * 0.9), band = 0; y < bottom; y++) {
        band = blank(y) ? band + 1 : 0;
        if (band > height * 0.007) bottom = y;
      }
      while (bottom > height * 0.25 && blank(bottom - 1)) bottom--;
    }
    area = [trim, top, width - trim, bottom];
  }
  return { titulo: title ? liters(title.text).slice(0, 160) : '', main, off: off ? Number(off[1]) : 0, area };
}

export async function lerPrint(canvas) {
  worker ??= start().catch(e => { worker = null; throw e; });
  const ocr = await worker;
  await ocr.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
  const { data } = await ocr.recognize(canvas, {}, { blocks: true, text: false });
  const lines = (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)).sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const { titulo, main, off, area } = interpret(lines, canvas);
  let por = main ? await currentPrice(ocr, canvas, main) : 0;
  let de = por ? await oldPrice(ocr, canvas, main) : 0;
  // The advertised discount has to match, otherwise the old price is left for the person to type.
  const fits = de > por && off && Math.abs((1 - por / de) * 100 - off) <= 1.5;
  if (por && !main.sure && !fits) por = 0;
  if (!por || de <= por || (off && Math.abs((1 - por / de) * 100 - off) > 1.5)) de = 0;
  return { titulo, por, de, area };
}
