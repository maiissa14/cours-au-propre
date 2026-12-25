// MinerU saute parfois une ligne sans le dire. On compare la page à ce qu'il a lu :
// l'encre qui n'est dans aucun de ses blocs devient une photo, placée au bon endroit du texte.
import { construireBlocs } from './blocs.js?v=25';
import { pageEnImage } from './pdf.js?v=25';

const GENRES = { header: 12, page_header: 12, footer: 8, page_footer: 8, page_number: 16, aside_text: 2 }, TEXTE = 22, LARGEUR = 1600;
// Un texte vide n'est pas un oubli : MinerU l'a rattaché au paragraphe précédent.
const contenu = b => b.type === 'text' || b.text || b.img_path || b.code_body || b.table_body || b.list_items?.length;

// Un bloc vient-il après le passage oublié ? Sur une même ligne, on lit de gauche à droite.
const apres = (b, r) => {
  const haut = Math.min(b[3], r[3]) - Math.max(b[1], r[1]);
  return haut > 0.5 * Math.min(b[3] - b[1], r[3] - r[1]) ? b[0] >= r[2] - 5 : b[1] + b[3] > r[1] + r[3];
};

// blocs : ceux d'une page. Renvoie les zones oubliées, en pixels.
export function zones(blocs, pixels, L, H) {
  const lignes = blocs.filter(b => b.bbox && contenu(b)).map((b, i) => [GENRES[b.type] ?? TEXTE, 1,
    b.bbox[0] * L / 1000, b.bbox[1] * H / 1000, b.bbox[2] * L / 1000, b.bbox[3] * H / 1000, i]);
  return construireBlocs(lignes, pixels, L, H).filter(b => b.reste && !carres(b, pixels, L));
}
// Des carrés pleins côte à côte : la décoration d'un titre.
function carres(b, pixels, L) {
  let pleines = 0, colonnes = 0;
  for (let x = b.x1; x < b.x2; x++) {
    let n = 0;
    for (let y = b.y1; y < b.y2; y++) if (pixels[(y * L + x) * 4] < 128) n++;
    if (n) colonnes++;
    if (n > 0.7 * (b.y2 - b.y1)) pleines++;
  }
  return pleines > 0.8 * colonnes;
}

// Ajoute les oublis à la liste de MinerU et à ses images. Renvoie leur nombre.
export async function completer(zip, liste, page, fichier, id, pdf, dire) {
  const octets = pdf && await fichier.arrayBuffer(), numeros = [...new Set(liste.map(b => b.page_idx ?? 0))];
  let total = 0;
  for (const [k, i] of numeros.entries()) {
    dire(k + 1, numeros.length);
    const image = await createImageBitmap(pdf ? await pageEnImage(octets.slice(0), id, page(i), LARGEUR) : fichier);
    const L = LARGEUR, H = Math.round(image.height * L / image.width), c = document.createElement('canvas');
    c.width = L; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, L, H);
    g.drawImage(image, 0, 0, L, H);
    image.close();
    for (const [n, z] of zones(liste.filter(b => (b.page_idx ?? 0) === i), g.getImageData(0, 0, L, H).data, L, H).entries()) {
      const m = 10, x = Math.max(0, z.x1 - m), y = Math.max(0, z.y1 - m), l = Math.min(L, z.x2 + m) - x, h = Math.min(H, z.y2 + m) - y;
      const d = document.createElement('canvas');
      d.width = l; d.height = h;
      d.getContext('2d').drawImage(c, x, y, l, h, 0, 0, l, h);
      const nom = `images/oubli-${i}-${n}.png`;
      zip[nom] = new Uint8Array(await (await new Promise(ok => d.toBlob(ok, 'image/png'))).arrayBuffer());
      d.width = d.height = 0;
      const boite = [z.x1 * 1000 / L, z.y1 * 1000 / H, z.x2 * 1000 / L, z.y2 * 1000 / H];
      let place = liste.findIndex(b => (b.page_idx ?? 0) === i && b.bbox && !(b.type in GENRES) && apres(b.bbox, boite));
      if (place < 0) place = liste.findLastIndex(b => (b.page_idx ?? 0) === i) + 1;
      liste.splice(place, 0, { type: 'image', oubli: true, img_path: nom, image_caption: [], page_idx: i, bbox: boite });
      total++;
    }
    c.width = c.height = 0;
  }
  return total;
}

// Les fichiers envoyés sont gardés le temps de la conversion, pour pouvoir vérifier même après une actualisation.
const COFFRE = 'mineru-envois', adresse = i => `/mineru-envoi-${i}`;
export async function garderFichiers(fichiers) {
  try { await caches.delete(COFFRE); const c = await caches.open(COFFRE); for (const [i, f] of fichiers.entries()) await c.put(adresse(i), new Response(f)); } catch {}
}
export async function fichierGarde(i) {
  try { return await (await (await caches.open(COFFRE)).match(adresse(i)))?.blob(); } catch {}
}
export const oublierFichiers = () => caches.delete(COFFRE).catch(() => {});
