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
// Une page : { i, nom, fini, texte, figures: [{ nom, octets }], essais }
export async function nouveau(fichiers) {
  await avec('readwrite', (p, im) => { p.clear(); im.clear(); });
  for (const [i, f] of fichiers.entries()) {
    const octets = await f.arrayBuffer();
    await avec('readwrite', (p, im) => {
      im.put({ octets, type: f.type }, i);
      p.put({ i, nom: f.name, fini: false, texte: '', figures: [], essais: 0 });
    });
  }
}
export const pages = () => avec('readonly', p => p.getAll()).then(l => l || []).catch(() => []);
export const image = i => avec('readonly', (_, im) => im.get(i)).then(r => new Blob([r.octets], { type: r.type }));
export const noter = page => avec('readwrite', (p, im) => { p.put(page); if (page.fini) im.delete(page.i); });
