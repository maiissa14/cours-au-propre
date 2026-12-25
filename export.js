// Prépare les fichiers à télécharger à partir du texte affiché.
// Le texte contient une ligne « <!-- cours-1 : nom -->» au début de chaque document et « <!-- p. N --> » avant chaque page.
const DOC = /^<!-- ([\w-]+) : .*? -->\n+/gm;

export function documents(texte) {
  const debuts = [...texte.matchAll(DOC)];
  if (!debuts.length) return [{ cle: 'cours', texte: texte.trim() + '\n' }];
  return debuts.map((m, i) => ({ cle: m[1], texte: texte.slice(m.index + m[0].length, debuts[i + 1]?.index).trim() + '\n' }));
}

// Format de CoursMaths : [FIGURE p.N : légende] à la place des images.
export function pourCours(texte) {
  let page = 1;
  return texte.replace(/<!-- p\. (\d+) -->|!\[([^\]]*)\]\((figures\/[^)]+)\)/g, (tout, n, legende, figure) => {
    if (n) { page = +n; return tout; }
    return `[FIGURE p.${page} : ${legende === 'Figure' ? 'à décrire' : legende.toLowerCase()}, voir ${figure}]`;
  });
}
