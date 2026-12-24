// La table des mots (un mot → 1536 nombres), lue directement dans le fichier du modèle.
// Le moteur la calculait sur la puce graphique, puis attendait le résultat pour l'y renvoyer, à chaque mot écrit.
const MOTS = 59392, LARGEUR = 1536, BLOC = 32, NB = LARGEUR / BLOC;
const demi = h => { // nombre à virgule sur 16 bits
  const s = h & 0x8000 ? -1 : 1, e = h >> 10 & 31, m = h & 1023;
  return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
};
const arrondi = Math.f16round || (x => x);

// lire(debut, fin) : octets du fichier embed_tokens_*.onnx_data
export function creerTable(lire, f16) {
  const debutEchelles = MOTS * LARGEUR / 2, taille = f16 ? 2 : 4, debutZeros = debutEchelles + MOTS * NB * taille;
  const connus = new Map();
  function mot(i) {
    let r = connus.get(i);
    if (r) return r;
    const q = lire(i * LARGEUR / 2, (i + 1) * LARGEUR / 2).slice();
    const e = lire(debutEchelles + i * NB * taille, debutEchelles + (i + 1) * NB * taille).slice();
    const z = lire(debutZeros + i * NB / 2, debutZeros + (i + 1) * NB / 2).slice();
    const echelles = f16 ? Array.from(new Uint16Array(e.buffer), demi) : new Float32Array(e.buffer);
    r = new Float32Array(LARGEUR);
    for (let b = 0; b < NB; b++) {
      const zero = z[b >> 1] >> (b & 1 ? 4 : 0) & 15;
      for (let k = 0; k < BLOC; k++) {
        const j = b * BLOC + k, v = ((q[j >> 1] >> (j & 1 ? 4 : 0) & 15) - zero) * echelles[b];
        r[j] = f16 ? arrondi(v) : v;
      }
    }
    if (connus.size > 4000) connus.clear();
    connus.set(i, r);
    return r;
  }
  return ids => {
    const r = new Float32Array(ids.length * LARGEUR);
    for (let k = 0; k < ids.length; k++) r.set(mot(Number(ids[k])), k * LARGEUR);
    return r;
  };
}
