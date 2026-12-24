import { pageEnImage, fermerPdf } from './pdf.js?v=10';
// Le lot en cours, gardé sur l'appareil (IndexedDB) pour pouvoir le reprendre.
const base = () => new Promise((ok, echec) => {
  const r = indexedDB.open('images-vers-markdown', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('pages', { keyPath: 'i' }); r.result.createObjectStore('images'); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => echec(r.error);
});
async function avec(mode, f) {
  const b = await base();
  try {
    return await new Promise((ok, echec) => {
      const t = b.transaction(['pages', 'images'], mode), r = f(t.objectStore('pages'), t.objectStore('images'));
      t.oncomplete = () => ok(r?.result);
      t.onerror = t.onabort = () => echec(t.error);
    });
  } finally { b.close(); }
}
// Une page : { i, nom, cle, page, pdf, fini, texte, figures: [{ nom, octets }], blocs, essais }
// docs : [{ cle, nom, pdf: File | null, pages: [{ page, fichier? }] }]
export async function nouveau(docs) {
  await avec('readwrite', (p, im) => { p.clear(); im.clear(); });
  let i = 0;
  for (const d of docs) {
    const pdf = d.pdf ? 'pdf-' + d.cle : null;
    if (pdf) {
      const octets = await d.pdf.arrayBuffer();
      await avec('readwrite', (_, im) => { im.put({ octets }, pdf); });
    }
    for (const { page, fichier } of d.pages) {
      const octets = await fichier?.arrayBuffer(), n = i++;
      await avec('readwrite', (p, im) => {
        if (fichier) im.put({ octets, type: fichier.type }, n);
        p.put({ i: n, nom: d.nom, cle: d.cle, page, pdf, fini: false, texte: '', figures: [], essais: 0 });
      });
    }
  }
}
export const pages = () => avec('readonly', p => p.getAll()).then(l => l || []).catch(() => []);
const lire = cle => avec('readonly', (_, im) => im.get(cle));
let pdfLu, clePdf;
export async function image(p, largeur) {
  if (!p.pdf) { const r = await lire(p.i); return new Blob([r.octets], { type: r.type }); }
  if (clePdf !== p.pdf) { pdfLu = (await lire(p.pdf)).octets; clePdf = p.pdf; }
  return pageEnImage(pdfLu.slice(0), p.pdf, p.page, largeur);
}
export function oublierPdf() { pdfLu = clePdf = null; return fermerPdf(); }
export const noter = page => avec('readwrite', (p, im) => { p.put(page); if (page.fini && !page.pdf) im.delete(page.i); });
