// PDF identique à l'original : les pages sont reprises telles quelles (les photos aussi),
// et le texte lu est glissé par-dessus, invisible, pour pouvoir le chercher et le copier.
const CDN = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js';

const texteDe = b => [b.text, b.list_items, b.code_body, b.table_caption, b.table_body, b.image_caption]
  .flat().filter(x => typeof x === 'string').join('\n').replace(/<\/(td|th)>/g, ' ').replace(/<\/(tr|p|div)>/g, '\n')
  .replace(/<\/?[a-z][^<>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\$+/g, '').trim();

async function photo(doc, fichier) {
  const image = await createImageBitmap(fichier, { imageOrientation: 'from-image' });
  const k = Math.min(1, 2400 / Math.max(image.width, image.height));
  const c = document.createElement('canvas');
  c.width = Math.round(image.width * k);
  c.height = Math.round(image.height * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(image, 0, 0, c.width, c.height);
  image.close();
  const jpg = await new Promise((ok, echec) => c.toBlob(b => b ? ok(b) : echec(new Error('Photo illisible')), 'image/jpeg', 0.92));
  const incorpore = await doc.embedJpg(await jpg.arrayBuffer());
  const page = doc.addPage([842, Math.round(842 * c.height / c.width)]);
  page.drawImage(incorpore, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  c.width = c.height = 0;
  return page;
}

// sources : [{ fichier, estPdf, blocs, numero(page_idx), voulues }], dans l'ordre des pages.
export async function pdfIdentique(sources) {
  const { PDFDocument, StandardFonts, degrees } = await import(CDN);
  const doc = await PDFDocument.create();
  const police = await doc.embedFont(StandardFonts.Helvetica);
  const connus = new Map();
  const ecrivable = t => [...t.normalize('NFC')].map(c => {
    if (!connus.has(c)) { try { police.encodeText(c); connus.set(c, c); } catch { connus.set(c, ' '); } }
    return connus.get(c);
  }).join('');

  // Coupe un texte en lignes qui tiennent dans la boîte, avec la plus grande taille possible.
  const caler = (texte, largeur, hauteur) => {
    for (let taille = Math.min(14, Math.max(3, hauteur)); ; taille *= 0.85) {
      const lignes = [];
      for (const para of texte.split('\n')) {
        let ligne = '';
        for (const mot of ecrivable(para).split(/\s+/).filter(Boolean)) {
          const essai = ligne ? ligne + ' ' + mot : mot;
          if (ligne && police.widthOfTextAtSize(essai, taille) > largeur) { lignes.push(ligne); ligne = mot; } else ligne = essai;
        }
        if (ligne) lignes.push(ligne);
      }
      if (taille < 3 || (lignes.length * taille * 1.2 <= hauteur * 1.15 && lignes.every(l => police.widthOfTextAtSize(l, taille) <= largeur * 1.05))) return { taille, lignes };
    }
  };

  const glisser = (page, blocs) => {
    const { x, y, width: W, height: H } = page.getCropBox(), angle = ((page.getRotation().angle % 360) + 360) % 360;
    // (u, v) : position sur la page affichée, de 0 à 1, v partant du haut.
    const place = (u, v) => angle === 90 ? [x + v * W, y + u * H] : angle === 180 ? [x + (1 - u) * W, y + v * H]
      : angle === 270 ? [x + (1 - v) * W, y + (1 - u) * H] : [x + u * W, y + (1 - v) * H];
    const large = angle % 180 ? H : W, haut = angle % 180 ? W : H;
    for (const b of blocs) {
      const texte = b.bbox && texteDe(b);
      if (!texte) continue;
      const [u1, v1, u2, v2] = b.bbox.map(n => n / 1000);
      const { taille, lignes } = caler(texte, (u2 - u1) * large, (v2 - v1) * haut);
      const pas = Math.min(taille * 1.2, (v2 - v1) * haut / lignes.length);
      lignes.forEach((ligne, i) => {
        const [px, py] = place(u1, v1 + (i * pas + taille * 0.85) / haut);
        page.drawText(ligne, { x: px, y: py, size: taille, font: police, opacity: 0, rotate: degrees(angle) });
      });
    }
  };

  for (const s of sources) {
    const desPage = n => s.blocs.filter(b => s.numero(b.page_idx ?? 0) === n);
    if (s.estPdf) {
      const original = await PDFDocument.load(await s.fichier.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
      if (original.isEncrypted) throw new Error('Ce PDF est protégé : une copie identique n’est pas possible.');
      const numeros = s.voulues || original.getPageIndices().map(i => i + 1);
      const copies = await doc.copyPages(original, numeros.map(n => n - 1));
      copies.forEach((p, i) => glisser(doc.addPage(p), desPage(numeros[i])));
    } else glisser(await photo(doc, s.fichier), desPage(1));
  }
  return doc.save();
}
