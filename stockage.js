// Garde les modèles sur l'appareil (stockage privé du site, OPFS), écrits au fil du téléchargement.
// Un fichier n'est utilisé que s'il est complet ; un téléchargement interrompu reprend où il en était.
const nom = url => decodeURIComponent(url).replace(/^https:\/\/huggingface\.co\//, '').replace(/[^\w.-]+/g, '_');
let dossier;
const ouvrir = () => dossier ??= navigator.storage.getDirectory().then(r => r.getDirectoryHandle('modeles', { create: true }));

export async function lireFichier(url) {
  try {
    const d = await ouvrir(), n = nom(url);
    const taille = Number(await (await (await d.getFileHandle(n + '.ok')).getFile()).text());
    const f = await (await d.getFileHandle(n)).getFile();
    return f.size === taille ? f : null;
  } catch { return null; }
}

async function ecrire(d, n, contenu) {
  const h = await (await d.getFileHandle(n, { create: true })).createSyncAccessHandle();
  try { h.truncate(0); h.write(contenu, { at: 0 }); h.flush(); } finally { h.close(); }
}

export async function assurer(url, suivi) {
  for (let essai = 1; ; essai++) {
    try { return await telecharger(url, suivi); } catch (e) {
      if (!(e instanceof TypeError) || essai >= 5) throw e instanceof TypeError ? new Error('Connexion perdue. Réessayez : le téléchargement reprendra où il en était.') : e;
      await new Promise(ok => setTimeout(ok, 1500 * essai)); // coupure du réseau : on reprend
    }
  }
}

// Télécharge si nécessaire. suivi(octets reçus) ; renvoie true s'il a fallu passer par Internet.
async function telecharger(url, suivi = () => {}) {
  const deja = await lireFichier(url);
  if (deja) { suivi(deja.size); return false; }
  const d = await ouvrir(), n = nom(url);
  const h = await (await d.getFileHandle(n, { create: true })).createSyncAccessHandle();
  let reseau = false;
  try {
    let position = h.getSize();
    // Récupère d'abord la copie faite par l'ancienne version de la page.
    let r = position ? null : await caches.match(url).catch(() => null);
    if (!r) {
      reseau = true;
      r = await fetch(url, position ? { headers: { Range: `bytes=${position}-` } } : {});
      if (r.status === 416) { h.truncate(0); position = 0; r = await fetch(url); }
      if (!r.ok) throw new Error(`Téléchargement refusé (${r.status}).`);
      if (r.status !== 206) { h.truncate(0); position = 0; }
    }
    const reste = Number(r.headers.get('content-length')) || 0, total = reste && position + reste;
    const flux = r.body.getReader();
    for (;;) {
      const { done, value } = await flux.read();
      if (done) break;
      if (h.write(value, { at: position }) !== value.length) throw new DOMException('Écriture incomplète', 'QuotaExceededError');
      position += value.length;
      suivi(position);
    }
    h.flush();
    if (total && reseau && !r.headers.get('content-encoding') && position !== total) throw new Error('Téléchargement interrompu : réessayez, il reprendra.');
    await ecrire(d, n + '.ok', new TextEncoder().encode(String(position)));
  } catch (e) {
    if (e.name === 'QuotaExceededError') throw new Error('Pas assez de place pour enregistrer le modèle. Libérez du stockage sur l’appareil.');
    throw e;
  } finally { h.close(); }
  return reseau;
}

// Donne à ONNX Runtime un fichier enregistré sans le charger en mémoire : il le lit morceau par morceau.
// (ORT 1.31 ne se sert que de byteLength et de subarray ; il copie chaque morceau avant le suivant.)
export async function aLaDemande(url) {
  const h = await (await (await ouvrir()).getFileHandle(nom(url))).createSyncAccessHandle();
  const taille = h.getSize(), data = new Uint8Array(0);
  let tampon = new ArrayBuffer(0);
  Object.defineProperties(data, {
    byteLength: { get: () => taille },
    length: { get: () => taille },
    subarray: { value(a = 0, b = taille) {
      if (tampon.byteLength < b - a) tampon = new ArrayBuffer(b - a);
      const m = new Uint8Array(tampon, 0, b - a);
      if (h.read(m, { at: a }) !== b - a) throw new Error('Modèle enregistré incomplet.');
      return m;
    } }
  });
  return { data, fermer() { h.close(); tampon = null; } };
}

export const disponible = async () => {
  try { await ouvrir(); return typeof FileSystemFileHandle.prototype.createSyncAccessHandle === 'function'; } catch { return false; }
};

// Cache branché dans Transformers.js : il relit les fichiers enregistrés ci-dessus.
export const cache = {
  async match(url) {
    if (!/^https:/.test(url)) return undefined;
    const f = await lireFichier(url);
    return f ? new Response(f, { headers: { 'content-length': f.size } }) : undefined;
  },
  async put(url, reponse) {
    if (!/^https:/.test(url)) return;
    const o = new Uint8Array(await reponse.arrayBuffer()), d = await ouvrir();
    await ecrire(d, nom(url), o);
    await ecrire(d, nom(url) + '.ok', new TextEncoder().encode(String(o.length)));
  }
};
