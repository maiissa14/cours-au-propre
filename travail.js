import { pageEnImage, fermerPdf } from './pdf.js?v=25';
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
// Une page : { i, nom, cle, page, pdf, fini, texte, figures: [{ nom, octets }], blocs }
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
        p.put({ i: n, nom: d.nom, cle: d.cle, page, pdf, fini: false, texte: '', figures: [] });
      });
    }
  }
}
export const pages = async strict => { try { return await avec('readonly', p => p.getAll()) || []; } catch (e) { if (strict) throw e; return []; } };
const lire = cle => avec('readonly', (_, im) => im.get(cle));
let pdfLu, clePdf;
export async function image(p, largeur) {
  if (!p.pdf) { const r = await lire(p.i); return new Blob([r.octets], { type: r.type }); }
  if (clePdf !== p.pdf) { pdfLu = (await lire(p.pdf)).octets; clePdf = p.pdf; }
  return pageEnImage(pdfLu.slice(0), p.pdf, p.page, largeur);
}
export function oublierPdf() { pdfLu = clePdf = null; return fermerPdf(); }
export const noter = page => avec('readwrite', p => { p.put(page); });

// Travail fini bloc par bloc : « v-page-bloc » ce qui a été regardé, « t-page-bloc » ce qui a été écrit.
export const cles = () => avec('readonly', (_, im) => im.getAllKeys());
export const prendre = lire;
export const poser = (cle, valeur, aEffacer) => avec('readwrite', (_, im) => { im.put(valeur, cle); if (aEffacer) im.delete(aEffacer); });
// La page est complète : son texte est gardé, le travail intermédiaire effacé.
export const finir = page => avec('readwrite', (p, im) => {
  p.put(page);
  for (const debut of ['v', 't']) im.delete(IDBKeyRange.bound(`${debut}-${page.i}-`, `${debut}-${page.i}-:`));
  if (!page.pdf) im.delete(page.i);
});
