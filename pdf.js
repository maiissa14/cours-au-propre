// Transforme une page de PDF en image.
const BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
const LARGEUR = 2000;
let lib, ouvert, cle;

export async function ouvrirPdf(octets, id) {
  if (cle === id && ouvert) return ouvert;
  lib ??= await import(BASE + 'legacy/build/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = BASE + 'legacy/build/pdf.worker.min.mjs';
  await fermerPdf();
  try {
    ouvert = await lib.getDocument({ data: new Uint8Array(octets), cMapUrl: BASE + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: BASE + 'standard_fonts/', wasmUrl: BASE + 'wasm/', iccUrl: BASE + 'iccs/' }).promise;
  } catch (e) {
    throw new Error(e.name === 'PasswordException' ? 'Ce PDF est protégé par un mot de passe.' : `PDF illisible : ${e.message}`);
  }
  cle = id;
  return ouvert;
}

export async function fermerPdf() {
  await ouvert?.loadingTask?.destroy?.().catch(() => {});
  ouvert = cle = null;
}

export async function pageEnImage(octets, id, numero) {
  const page = await (await ouvrirPdf(octets, id)).getPage(numero);
  const vue = page.getViewport({ scale: LARGEUR / page.getViewport({ scale: 1 }).width });
  const c = document.createElement('canvas');
  c.width = Math.round(vue.width);
  c.height = Math.round(vue.height);
  await page.render({ canvas: c, viewport: vue, background: '#fff' }).promise;
  page.cleanup();
  const image = await new Promise((ok, echec) => c.toBlob(b => b ? ok(b) : echec(new Error('Page illisible')), 'image/png'));
  c.width = c.height = 0; // rend la mémoire tout de suite
  return image;
}

// « 3-9, 12 » donne [3,…,9,12] ; vide donne toutes les pages.
export function lirePages(texte, total) {
  if (!texte.trim()) return Array.from({ length: total }, (_, i) => i + 1);
  const r = new Set();
  for (const m of texte.split(/[,;]/)) {
    const [, a, b] = /^\s*(\d+)\s*(?:[-–à]\s*(\d+)\s*)?$/.exec(m) || [];
    const d = +a, f = +(b || a);
    if (!a || d < 1 || f > total || d > f) throw new Error(`Pages « ${texte} » : écrivez par exemple 3-9, 12 (ce PDF a ${total} pages).`);
    for (let i = d; i <= f; i++) r.add(i);
  }
  return [...r].sort((x, y) => x - y);
}
