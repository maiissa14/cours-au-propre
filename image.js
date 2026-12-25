// Images gardées sous forme de pixels en mémoire, jamais dans un canvas :
// quand la puce graphique sature, Safari efface les canvas sans prévenir, et on lirait du blanc.
// Une image : { data: RGBA, width, height, fond: [r, v, b] }
const pause = ms => new Promise(ok => setTimeout(ok, ms));

export function uniforme({ data }) {
  for (let i = 4; i < data.length; i += 4) if (Math.abs(data[i] - data[0]) > 12 || Math.abs(data[i + 1] - data[1]) > 12) return false;
  return true;
}

function fondDe({ data }) { // la couleur la plus fréquente
  const n = new Map();
  for (let i = 0; i < data.length; i += 4 * 97) {
    const c = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
    n.set(c, (n.get(c) || 0) + 1);
  }
  const c = [...n].reduce((a, b) => b[1] > a[1] ? b : a)[0];
  return [c >> 16, c >> 8 & 255, c & 255];
}

// Change la taille en faisant la moyenne des pixels couverts : net, et sans passer par la puce graphique.
export function reduire({ data, width: l, height: h }, L, H) {
  if (L === l && H === h) return { data, width: l, height: h };
  const axe = (n, N) => Array.from({ length: N }, (_, i) => {
    const k = n / N, r = Math.max(1, k), m = (i + 0.5) * k, a = Math.max(0, m - r), b = Math.min(n, m + r), p = [];
    let s = 0;
    for (let j = Math.floor(a); j < Math.ceil(b); j++) { const v = Math.max(0, 1 - Math.abs(j + 0.5 - m) / r); if (v) { p.push([j, v]); s += v; } }
    return p.map(([j, v]) => [j, v / s]);
  });
  const X = axe(l, L), Y = axe(h, H), t = new Float32Array(L * h * 3), r = new Uint8ClampedArray(L * H * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < L; x++) for (const [j, v] of X[x]) {
    const s = (y * l + j) * 4, d = (y * L + x) * 3;
    t[d] += data[s] * v; t[d + 1] += data[s + 1] * v; t[d + 2] += data[s + 2] * v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < L; x++) {
    let a = 0, b = 0, c = 0;
    for (const [j, v] of Y[y]) { const s = (j * L + x) * 3; a += t[s] * v; b += t[s + 1] * v; c += t[s + 2] * v; }
    const d = (y * L + x) * 4;
    r[d] = a; r[d + 1] = b; r[d + 2] = c; r[d + 3] = 255;
  }
  return { data: r, width: L, height: H };
}

export async function ouvrir(fichier, largeurMax) {
  let image;
  for (let essai = 1; essai <= 3; essai++) {
    if (essai > 1) await pause(800 * essai); // image effacée par Safari, ou page vraiment blanche
    const bitmap = await createImageBitmap(fichier), c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (g) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bitmap, 0, 0);
      image = { data: g.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height };
    }
    bitmap.close();
    c.width = c.height = 0;
    if (image && !uniforme(image)) break;
  }
  if (!image) throw new Error('mémoire pleine (image).');
  if (image.width > largeurMax) image = reduire(image, largeurMax, Math.round(image.height * largeurMax / image.width));
  image.fond = fondDe(image);
  return image;
}

// Découpe un rectangle, avec une marge de la couleur du fond, à des dimensions multiples de 28 :
// le modèle le lit alors tel quel, sans le redimensionner.
export function decouper(page, bloc, aEffacer, aireMax) {
  const M = 8, { width: L, height: H, data, fond } = page;
  const x1 = Math.max(0, bloc.x1 - M), y1 = Math.max(0, bloc.y1 - M), x2 = Math.min(L, bloc.x2 + M), y2 = Math.min(H, bloc.y2 + M);
  const remplir = (l, h) => {
    const d = new Uint8ClampedArray(l * h * 4);
    for (let i = 0; i < d.length; i += 4) { d[i] = fond[0]; d[i + 1] = fond[1]; d[i + 2] = fond[2]; d[i + 3] = 255; }
    return { data: d, width: l, height: h };
  };
  const poser = (de, vers, x, y) => {
    for (let j = 0; j < de.height; j++) vers.data.set(de.data.subarray(j * de.width * 4, (j + 1) * de.width * 4), ((y + j) * vers.width + x) * 4);
  };
  let c = remplir(x2 - x1, y2 - y1);
  for (let y = y1; y < y2; y++) c.data.set(data.subarray((y * L + x1) * 4, (y * L + x2) * 4), (y - y1) * c.width * 4);
  for (const b of aEffacer) for (let y = Math.max(y1, b.y1 - M); y < Math.min(y2, b.y2 + M); y++) for (let x = Math.max(x1, b.x1 - M); x < Math.min(x2, b.x2 + M); x++) {
    const i = ((y - y1) * c.width + x - x1) * 4;
    c.data[i] = fond[0]; c.data[i + 1] = fond[1]; c.data[i + 2] = fond[2];
  }
  const k = Math.min(1, Math.sqrt(aireMax / (c.width * c.height)));
  if (k < 1) c = reduire(c, Math.floor(c.width * k), Math.floor(c.height * k));
  const m28 = (v, min) => Math.max(min, Math.ceil(v / 28) * 28);
  const h = m28(c.height, 56), r = remplir(m28(Math.max(c.width, 12544 / h), 112), h); // 12 544 pixels au moins
  poser(c, r, (r.width - c.width) >> 1, (r.height - c.height) >> 1);
  return r;
}

export function versCanvas({ data, width, height }) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return c;
}
