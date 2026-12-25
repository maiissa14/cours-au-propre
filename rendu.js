// Met le texte converti en page, comme un document LaTeX compilé. « Imprimer » en fait alors un PDF.
const CDN = 'https://cdn.jsdelivr.net/npm/';
let outils;
async function charger() {
  if (outils) return outils;
  const [k, m, d] = await Promise.all([import(CDN + 'katex@0.16.22/dist/katex.mjs'), import(CDN + 'marked@15.0.12/lib/marked.esm.js'), import(CDN + 'dompurify@3.2.6/dist/purify.es.mjs')]);
  await new Promise((ok, echec) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = CDN + 'katex@0.16.22/dist/katex.min.css';
    l.onload = ok;
    l.onerror = () => echec(new Error('Mise en page indisponible. Vérifiez votre connexion.'));
    document.head.append(l);
  });
  return outils = { katex: k.default, marked: m.marked, purifier: d.default };
}

let adresses = [];
// texte : Markdown avec formules $…$ et $$…$$ ; figures : [{ nom, octets }].
export async function rendre(texte, figures, cible) {
  const { katex, marked, purifier } = await charger();
  // Les formules sont mises de côté, pour que la mise en page ne touche pas à leurs signes.
  const formules = [];
  const abrite = texte.replace(/\$\$([\s\S]+?)\$\$|(?<![\\$])\$([^$\n]+?)\$/g, (_, bloc, ligne) => `⟦${formules.push({ tex: bloc ?? ligne, bloc: bloc != null }) - 1}⟧`);
  // Le texte lu vient d'un fichier : on retire tout ce qui pourrait agir dans la page.
  const morceau = purifier.sanitize(marked.parse(abrite), { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'video', 'audio', 'source'], FORBID_ATTR: ['style', 'srcset', 'background', 'poster'] });
  adresses.forEach(URL.revokeObjectURL);
  adresses = [];
  for (const img of morceau.querySelectorAll('img')) {
    const f = figures.find(x => x.nom === img.getAttribute('src'));
    if (!f) { img.replaceWith(`[Figure : reconvertissez le fichier pour la revoir]`); continue; }
    img.src = URL.createObjectURL(new Blob([f.octets]));
    adresses.push(img.src);
  }
  const marcheur = document.createTreeWalker(morceau, NodeFilter.SHOW_TEXT), textes = [];
  while (marcheur.nextNode()) if (marcheur.currentNode.data.includes('⟦')) textes.push(marcheur.currentNode);
  for (const t of textes) {
    const bouts = t.data.split(/⟦(\d+)⟧/);
    t.replaceWith(...bouts.map((b, i) => {
      if (i % 2 === 0 || !formules[b]) return b;
      const s = document.createElement('span');
      katex.render(formules[b].tex, s, { displayMode: formules[b].bloc, throwOnError: false, strict: 'ignore' });
      return s;
    }));
  }
  cible.replaceChildren(morceau);
  await Promise.all([...cible.querySelectorAll('img')].map(i => i.decode().catch(() => {})));
  await document.fonts.ready;
}
