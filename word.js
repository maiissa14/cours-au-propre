// Répare le Word de MinerU : dans les encadrés (des tableaux), les formules restent écrites
// en code ($\frac{a}{b}$). On les remplace par de vraies formules Word.
import { ouvrirZip } from './mineru.js?v=15';
import { creerZip } from './zip.js?v=25';

const CDN = 'https://cdn.jsdelivr.net/npm/';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
let outils;
const charger = async () => outils ||= (await import(CDN + 'katex@0.16.22/dist/katex.mjs')).default;

// Même règle que Pandoc : pas d'espace à l'intérieur des $, pas de chiffre juste après (« 5 $ et 10 $ » reste du texte).
const FORMULE = /\$\$([\s\S]+?)\$\$|(?<![\\$])\$(?![\s$])((?:\\.|[^$\\])+?)(?<!\s)\$(?!\d)/g;

// ——— Formule : KaTeX la traduit en MathML, qu'on réécrit dans le format des équations de Word.
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const DOUBLES = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }, RONDES = { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ' };
const lettres = (t, style) => style !== 'double-struck' && style !== 'script' ? t : t.replace(/[A-Z]/g, c =>
  (style === 'script' ? RONDES : DOUBLES)[c] || String.fromCodePoint(c.charCodeAt(0) - 65 + (style === 'script' ? 0x1D49C : 0x1D538)));
const run = (t, pr = '') => t ? `<m:r>${pr && `<m:rPr>${pr}</m:rPr>`}<m:t xml:space="preserve">${esc(t)}</m:t></m:r>` : '';
const val = (nom, v) => `<m:${nom} m:val="${esc(v)}"/>`;
const boite = (nom, x) => `<m:${nom}>${x}</m:${nom}>`;
const GRANDS = /^[∑∏∐∫∬∭∮⋃⋂⨁⨂⋁⋀]$/, RELATIONS = /^[=<>≤≥⩽⩾≠≈≡⟹⇒⟺⇔→↦∈⊂⊆,;]$/;
const signe = n => n?.localName === 'mo' ? n.textContent.trim() : null;
const coeur = n => ['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(n?.localName) ? signe(n.children[0]) : null;

function rangee(noeuds) {
  let r = '';
  for (let i = 0; i < noeuds.length; i++) {
    const n = noeuds[i];
    if (GRANDS.test(coeur(n) || '')) { // somme, intégrale… : la suite, jusqu'au prochain « = », lui appartient
      const [base, x, y] = n.children, seulHaut = n.localName === 'msup' || n.localName === 'mover';
      const bas = seulHaut ? null : x, haut = seulHaut ? x : y;
      let j = i + 1;
      while (j < noeuds.length && !RELATIONS.test(signe(noeuds[j]) || '')) j++;
      r += boite('nary', boite('naryPr', val('chr', signe(base)) + val('limLoc', n.localName.startsWith('mu') || n.localName === 'mover' ? 'undOvr' : 'subSup') +
        val('subHide', bas ? '0' : '1') + val('supHide', haut ? '0' : '1')) + boite('sub', bas ? un(bas) : '') + boite('sup', haut ? un(haut) : '') + boite('e', rangee(noeuds.slice(i + 1, j))));
      i = j - 1;
    } else r += un(n);
  }
  return r;
}

const parentheses = (ouvre, ferme, x) => boite('d', boite('dPr', val('begChr', ouvre) + val('endChr', ferme)) + boite('e', x));

function un(n) {
  const k = [...n.children], t = n.textContent, style = n.getAttribute('mathvariant');
  switch (n.localName) {
    case 'mi': return run(lettres(t, style), style === 'normal' || (!style && t.length > 1) ? val('sty', 'p') : style?.startsWith('bold') ? val('sty', style === 'bold' ? 'b' : 'bi') : '');
    case 'mn': return run(lettres(t, style));
    case 'mo': return run(t.replace(/\u2061/g, ''));
    case 'mtext': return run(lettres(t, style), '<m:nor/>');
    case 'mspace': return parseFloat(n.getAttribute('width')) > 0.1 ? run(' ') : '';
    case 'msup': return boite('sSup', boite('e', un(k[0])) + boite('sup', un(k[1])));
    case 'msub': return boite('sSub', boite('e', un(k[0])) + boite('sub', un(k[1])));
    case 'msubsup': return boite('sSubSup', boite('e', un(k[0])) + boite('sub', un(k[1])) + boite('sup', un(k[2])));
    case 'mfrac': return boite('f', (parseFloat(n.getAttribute('linethickness')) === 0 ? boite('fPr', val('type', 'noBar')) : '') + boite('num', un(k[0])) + boite('den', un(k[1])));
    case 'msqrt': return boite('rad', boite('radPr', val('degHide', '1')) + '<m:deg/>' + boite('e', rangee(k)));
    case 'mroot': return boite('rad', boite('deg', un(k[1])) + boite('e', un(k[0])));
    case 'mover': case 'munder': {
      const dessus = n.localName === 'mover', c = signe(k[1]);
      if (dessus && c === '→') return boite('acc', boite('accPr', val('chr', '\u20d7')) + boite('e', un(k[0]))); // flèche des vecteurs
      if (c && /^[‾¯_̲]$/.test(c)) return boite('bar', boite('barPr', val('pos', dessus ? 'top' : 'bot')) + boite('e', un(k[0])));
      if (c && /^[⏞⏟→←↔]$/.test(c)) return boite('groupChr', boite('groupChrPr', val('chr', c) + val('pos', dessus ? 'top' : 'bot') + val('vertJc', dessus ? 'bot' : 'top')) + boite('e', un(k[0])));
      if (dessus && c && /^[⃗^ˆ~˜˙¨ˇ˘´`˚]$/.test(c)) return boite('acc', boite('accPr', val('chr', { '^': '̂', 'ˆ': '̂', '~': '̃', '˜': '̃', '˙': '̇', '¨': '̈', 'ˇ': '̌', '˘': '̆', '´': '́', '`': '̀', '˚': '̊' }[c] || c)) + boite('e', un(k[0])));
      return boite(dessus ? 'limUpp' : 'limLow', boite('e', un(k[0])) + boite('lim', un(k[1])));
    }
    case 'munderover': return boite('limUpp', boite('e', boite('limLow', boite('e', un(k[0])) + boite('lim', un(k[1])))) + boite('lim', un(k[2])));
    case 'mtable': {
      const lignes = k.map(l => [...l.children]), colonnes = Math.max(...lignes.map(l => l.length));
      const aligne = (n.getAttribute('columnalign') || '').split(' ');
      return boite('m', boite('mPr', boite('mcs', Array.from({ length: colonnes }, (_, i) =>
        boite('mc', boite('mcPr', val('count', '1') + val('mcJc', ['left', 'right'].includes(aligne[i]) ? aligne[i] : 'center')))).join(''))) +
        lignes.map(l => boite('mr', Array.from({ length: colonnes }, (_, i) => boite('e', l[i] ? rangee([...l[i].children]) : '')).join(''))).join(''));
    }
    case 'mphantom': return '';
    case 'annotation': return '';
    case 'menclose': return boite('borderBox', boite('e', rangee(k)));
  }
  // mrow et autres enveloppes ; des signes « fence » aux deux bouts sont des parenthèses qui grandissent.
  const bord = e => e?.localName === 'mo' && e.getAttribute('fence') === 'true';
  if (k.length > 1 && (bord(k[0]) || bord(k.at(-1))))
    return parentheses(bord(k[0]) ? signe(k[0]) : '', bord(k.at(-1)) ? signe(k.at(-1)) : '', rangee(k.slice(bord(k[0]) ? 1 : 0, bord(k.at(-1)) ? -1 : undefined)));
  return rangee(k);
}

export function omml(tex, katex) {
  try {
    const h = katex.renderToString(tex, { output: 'mathml', throwOnError: true, strict: 'ignore' });
    const x = new DOMParser().parseFromString(h.match(/<math[\s\S]*<\/math>/)[0], 'application/xml');
    const r = new DOMParser().parseFromString(`<m:oMath xmlns:m="${M}">${un(x.documentElement)}</m:oMath>`, 'application/xml');
    return r.getElementsByTagName('parsererror').length ? null : r.documentElement;
  } catch { return null; } // formule que l'on ne sait pas lire : elle reste telle quelle
}

const lireRun = r => [...r.children].map(c => c.localName === 't' ? c.textContent : c.localName === 'tab' ? '\t' : c.localName === 'br' ? '\n' : '').join('');
const nouveauRun = (modele, texte) => {
  const d = modele.ownerDocument, r = d.createElementNS(W, 'w:r'), style = [...modele.children].find(c => c.localName === 'rPr');
  if (style) r.append(style.cloneNode(true));
  for (const bout of texte.split(/([\t\n])/)) {
    if (!bout) continue;
    const e = d.createElementNS(W, bout === '\t' ? 'w:tab' : bout === '\n' ? 'w:br' : 'w:t');
    if (bout !== '\t' && bout !== '\n') { e.textContent = bout; e.setAttribute('xml:space', 'preserve'); }
    r.append(e);
  }
  return r;
};

// Une suite de morceaux de texte voisins (une formule peut être coupée entre plusieurs).
function reparer(runs, o) {
  let tout = '';
  const places = runs.map(r => { const debut = tout.length; tout += lireRun(r); return { r, debut, fin: tout.length }; });
  const trouvees = [...tout.matchAll(FORMULE)].map(m => ({ debut: m.index, fin: m.index + m[0].length, math: omml(m[1] ?? m[2], o) })).filter(f => f.math);
  if (!trouvees.length) return 0;
  const sortie = [];
  const texte = (a, b) => places.forEach(p => {
    const x = Math.max(a, p.debut), y = Math.min(b, p.fin);
    if (x < y) sortie.push(nouveauRun(p.r, tout.slice(x, y)));
  });
  let fait = 0;
  for (const f of trouvees) {
    texte(fait, f.debut);
    sortie.push(runs[0].ownerDocument.importNode(f.math, true));
    fait = f.fin;
  }
  texte(fait, tout.length);
  runs[0].before(...sortie);
  runs.forEach(r => r.remove());
  return trouvees.length;
}

export async function reparerWord(octets) {
  const o = await charger(), contenu = await ouvrirZip(octets), nom = 'word/document.xml';
  if (!contenu[nom]) return { octets, formules: 0 };
  const x = new DOMParser().parseFromString(new TextDecoder().decode(contenu[nom]), 'application/xml');
  // Les descriptions de schémas ajoutées par MinerU (« [Diagram: P, n] ») ne sont pas dans le cours.
  let decrits = 0;
  for (const t of x.getElementsByTagNameNS(W, 't')) {
    const net = t.textContent.replace(/\s*\[Diagram:[^\]]*\]/g, '');
    if (net !== t.textContent) { t.textContent = net; decrits++; }
  }
  const simple = r => r.namespaceURI === W && r.localName === 'r' && [...r.children].every(c => ['rPr', 't', 'tab', 'br', 'lastRenderedPageBreak'].includes(c.localName)) && !r.querySelector('br[*|type]');
  let formules = 0;
  for (const p of [...x.getElementsByTagNameNS(W, 'p')]) {
    let suite = [];
    for (const e of [...p.children, null]) {
      if (e && simple(e)) suite.push(e);
      else if (e?.localName !== 'proofErr') { if (suite.length) formules += reparer(suite, o); suite = []; }
    }
  }
  if (!formules && !decrits) return { octets, formules };
  contenu[nom] = new TextEncoder().encode(new XMLSerializer().serializeToString(x));
  const zip = creerZip(Object.entries(contenu).map(([n, v]) => ({ nom: n, octets: v })));
  return { octets: new Uint8Array(await zip.arrayBuffer()), formules };
}
