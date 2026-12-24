// Transforme les détections du modèle de mise en page en blocs à lire, sans rien perdre ni couper.
const NOMS = ['abstract','algorithm','aside_text','chart','content','display_formula','doc_title','figure_title',
  'footer','footer_image','footnote','formula_number','header','header_image','image','inline_formula','number',
  'paragraph_title','reference','reference_content','seal','table','text','vertical_text','vision_footnote'];
const IGNORES = ['footer', 'footer_image', 'header', 'header_image', 'number'];
const FIGURES = ['image', 'chart', 'seal'];
const SEUIL = 0.4;

// Un titre tient sur une ligne et son trait est nettement plus épais que celui du texte courant.
function reconnaitreTitres(blocs, pixels, L, fond) {
  const textes = blocs.filter(b => ['text', 'paragraph_title', 'doc_title', 'algorithm', 'abstract', 'content'].includes(b.type));
  for (const b of textes) {
    let somme = 0, n = 0;
    for (let y = b.y1; y < b.y2; y++) for (let x = b.x1, d = -1; x <= b.x2; x++) {
      const encre = x < b.x2 && Math.abs(pixels[(y * L + x) * 4] - fond) > 115;
      if (encre && d < 0) d = x;
      if (!encre && d >= 0) { if (x - d < L / 70) { somme += x - d; n++; } d = -1; }
    }
    b.trait = n ? somme / n : 0;
  }
  if (textes.length < 3) return; // trop peu de texte pour comparer
  const milieu = l => l.sort((a, b) => a - b)[l.length >> 1];
  const trait = milieu(textes.map(b => b.trait)), ligne = Math.min(...textes.map(b => b.y2 - b.y1).filter(h => h > L / 80));
  for (const b of textes) if (b.type === 'text' && b.trait > 1.5 * trait && b.y2 - b.y1 < 1.7 * ligne)
    b.type = b.y2 - b.y1 > 1.2 * ligne ? 'paragraph_title' : 'sous_titre';
}

// Division posée : une longue barre verticale d'où part un trait horizontal. Le modèle ne sait pas l'écrire.
function divisionPosee(b, pixels, L, fond) {
  const encre = (x, y) => Math.abs(pixels[(y * L + x) * 4] - fond) > 50, h = b.y2 - b.y1;
  for (let x = b.x1 + 8; x < b.x2 - 8; x++) for (let y = b.y1, d = -1; y <= b.y2; y++) {
    const noir = y < b.y2 && encre(x, y);
    if (noir && d < 0) d = y;
    if (noir || d < 0) continue;
    if (y - d > Math.max(L / 23, 0.55 * h)) for (let v = d + 8; v < y - 8; v++) {
      let n = 0;
      while (x + 3 + n < b.x2 && encre(x + 3 + n, v)) n++;
      if (n > L / 18) return true;
    }
    d = -1;
  }
  return false;
}

// Des lignes de calcul si serrées qu'elles se touchent seraient rognées une par une :
// deux lignes sont lues ensemble ; à partir de trois, on garde la photo.
function regrouperCalculs(blocs, pixels, L, fond) {
  const calcul = b => b.type === 'display_formula' || b.reste;
  const touche = (a, b) => {
    const l = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), ecart = Math.max(a.y1, b.y1) - Math.min(a.y2, b.y2);
    // la fin d'une ligne détectée à part, juste à côté
    if (l <= 0 && l > -L / 40 && calcul(a) && calcul(b) && -ecart > 0.4 * Math.min(a.y2 - a.y1, b.y2 - b.y1)) return true;
    if (l <= 0 || ecart >= 6) return false;
    if (calcul(a) && calcul(b)) return a.type === 'display_formula' || b.type === 'display_formula';
    // une ligne de calcul prise pour du texte : même début, même fin, même hauteur
    const ha = a.y2 - a.y1, hb = b.y2 - b.y1;
    return (calcul(a) ? b : a).type === 'text' && (a.type === 'display_formula' || b.type === 'display_formula') &&
      Math.abs(a.x1 - b.x1) < L / 130 && Math.abs(a.x2 - b.x2) < L / 20 && Math.abs(ha - hb) < 0.3 * Math.max(ha, hb);
  };
  for (let i = 0; i < blocs.length; i++) {
    const g = blocs[i], membres = [g];
    for (let j = i + 1; j < blocs.length; j++) if (membres.some(m => touche(m, blocs[j]))) { membres.push(blocs[j]); blocs.splice(j, 1); j = i; }
    if (membres.length > 1) {
      const lignes = membres.map(m => (m.y1 + m.y2) / 2).sort((a, b) => a - b).filter((y, k, t) => !k || y - t[k - 1] > L / 80).length;
      blocs[i] = { type: 'display_formula', lignes, calcul: lignes > 2,
        x1: Math.min(...membres.map(m => m.x1)), y1: Math.min(...membres.map(m => m.y1)),
        x2: Math.max(...membres.map(m => m.x2)), y2: Math.max(...membres.map(m => m.y2)) };
    }
  }
  for (const b of blocs) if (b.type === 'display_formula' && divisionPosee(b, pixels, L, fond)) b.calcul = true;
}

// lignes : [classe, score, x1, y1, x2, y2, ordre] ; pixels : RGBA de la page
export function construireBlocs(lignes, pixels, L, H) {
  let blocs = lignes.filter(r => r[1] >= SEUIL && NOMS[r[0]] !== 'inline_formula').map(r => ({
    type: NOMS[r[0]], score: r[1], ordre: r[6],
    x1: Math.max(0, Math.floor(r[2])), y1: Math.max(0, Math.floor(r[3])),
    x2: Math.min(L, Math.ceil(r[4])), y2: Math.min(H, Math.ceil(r[5])) }))
    .filter(b => b.x2 > b.x1 && b.y2 > b.y1);

  // Un bloc contenu dans un plus grand est absorbé : on ne lit rien deux fois.
  const aire = b => (b.x2 - b.x1) * (b.y2 - b.y1);
  blocs.sort((a, b) => aire(b) - aire(a));
  const gardes = [];
  for (const b of blocs) {
    const parent = gardes.find(g => {
      const l = Math.min(g.x2, b.x2) - Math.max(g.x1, b.x1), h = Math.min(g.y2, b.y2) - Math.max(g.y1, b.y1);
      if (l <= 0 || h <= 0) return false;
      return l * h > (g.type === 'text' && b.type === 'text' ? 0.2 : 0.7) * aire(b);
    });
    if (parent) { // réunis plutôt que coupés
      parent.x1 = Math.min(parent.x1, b.x1); parent.y1 = Math.min(parent.y1, b.y1);
      parent.x2 = Math.max(parent.x2, b.x2); parent.y2 = Math.max(parent.y2, b.y2);
    }
    if (!parent) gardes.push(b);
    else if (parent.type === 'table' && parent.score < 0.7) parent.type = 'text'; // encadré pris pour un tableau
  }
  blocs = gardes.sort((a, b) => a.ordre - b.ordre);

  // Filet de sécurité : l'encre qui n'appartient à aucun bloc forme des blocs supplémentaires.
  const histo = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i += 4) histo[pixels[i]]++;
  const fond = histo.indexOf(Math.max(...histo));
  const couvert = new Uint8Array(L * H), M = 8;
  for (const b of blocs)
    for (let y = Math.max(0, b.y1 - M); y < Math.min(H, b.y2 + M); y++)
      couvert.fill(1, y * L + Math.max(0, b.x1 - M), y * L + Math.min(L, b.x2 + M));
  // Les longs traits (cadres, filets, bords noirs d'une capture) ne sont pas du texte.
  const encre = new Uint8Array(L * H), TRAIT = Math.round(L / 20);
  for (let i = 0; i < L * H; i++) encre[i] = Math.abs(pixels[i * 4] - fond) > 90 ? 1 : 0;
  const texte = encre.slice();
  const effacerTraits = (n, m, idx) => {
    for (let a = 0; a < n; a++) for (let b = 0, d = -1; b <= m; b++) {
      const noir = b < m && encre[idx(a, b)];
      if (noir && d < 0) d = b;
      if (!noir && d >= 0) { if (b - d >= TRAIT) for (let j = d; j < b; j++) texte[idx(a, j)] = 0; d = -1; }
    }
  };
  effacerTraits(H, L, (y, x) => y * L + x);
  effacerTraits(L, H, (x, y) => y * L + x);
  const ECART = Math.round(L / 90);
  let g = null, dernier = 0;
  const restes = [];
  for (let y = 0; y <= H; y++) {
    let n = 0, x1 = L, x2 = 0;
    if (y < H) for (let x = 0; x < L; x++) {
      const i = y * L + x;
      if (texte[i] && !couvert[i]) { n++; if (x < x1) x1 = x; x2 = x + 1; }
    }
    if (n > 2) {
      if (!g) g = { type: 'text', reste: true, y1: y, x1, x2, encre: 0 };
      g.x1 = Math.min(g.x1, x1); g.x2 = Math.max(g.x2, x2); g.encre += n; dernier = y + 1;
    } else if (g && (y === H || y - dernier > ECART)) {
      g.y2 = dernier;
      const l = g.x2 - g.x1, h = g.y2 - g.y1;
      const puce = g.encre > 0.8 * l * h; // carré plein : simple décoration
      const pied = blocs.some(b => IGNORES.includes(b.type) && Math.min(b.y2, g.y2) - Math.max(b.y1, g.y1) > 0.5 * h);
      const coin = (g.x1 < 12 || g.x2 > L - 12) && (g.y1 < 12 || g.y2 > H - 12) && l < L / 20; // coin d'écran
      const cadre = l > L / 10 && g.encre < 8 * h; // seulement les bords d'un encadré
      if (h >= 9 && l >= 9 && g.encre > 60 && !puce && !pied && !coin && !cadre) restes.push(g);
      g = null;
    }
  }
  for (const r of restes) {
    const milieu = (r.y1 + r.y2) / 2;
    const i = blocs.findIndex(b => !b.reste && (b.y1 + b.y2) / 2 > milieu);
    blocs.splice(i < 0 ? blocs.length : i, 0, r);
  }
  // Titre courant écrit verticalement dans la marge.
  for (const b of blocs) if (['aside_text', 'vertical_text'].includes(b.type) && b.y2 - b.y1 > 2 * (b.x2 - b.x1)) b.type = 'header';
  regrouperCalculs(blocs, pixels, L, fond);
  reconnaitreTitres(blocs, pixels, L, fond);
  return blocs.map((b, i) => ({ ...b, numero: i + 1, ignore: IGNORES.includes(b.type) ||
    (FIGURES.includes(b.type) && b.x2 - b.x1 < L / 28 && b.y2 - b.y1 < L / 28), // petit symbole décoratif
    figure: FIGURES.includes(b.type) || !!b.calcul }));
}
