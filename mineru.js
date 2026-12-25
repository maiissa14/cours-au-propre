// Convertit des PDF avec l'API de MinerU, à travers le relais, et met le résultat au format du site.
import { nettoyer, compacter } from './nettoyage.js?v=25';

// ——— Demandes au relais
export class MinerU {
  constructor(relais, cle, mot) {
    this.relais = relais.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(this.relais)) this.relais = 'https://' + this.relais;
    this.mot = mot.trim() && { 'x-mot-de-passe': encodeURIComponent(mot.trim()) };
    this.tete = { ...this.mot, ...(cle.trim() && { authorization: 'Bearer ' + cle.trim().replace(/^Bearer\s+/i, '') }) };
  }
  async demander(chemin, options = {}) {
    let r;
    for (let essai = 1; ; essai++) {
      try { r = await fetch(this.relais + chemin, { ...options, headers: { ...options.headers, ...this.mot } }); } catch {
        if (essai < 4) { await new Promise(ok => setTimeout(ok, 2000 * essai)); continue; }
        throw new Error('Le relais ne répond pas. Vérifiez son adresse et votre connexion.');
      }
      if (r.status >= 500 && r.status !== 501 && essai < 4) { await new Promise(ok => setTimeout(ok, 2000 * essai)); continue; }
      return r;
    }
  }
  async json(chemin, options) {
    const r = await this.demander(chemin, options), t = await r.text();
    let j = {};
    try { j = JSON.parse(t); } catch {}
    if (j.relais === 'mot de passe') throw new Error('Mot de passe refusé : vérifiez-le dans les réglages.');
    const code = String(j.code ?? j.msgCode ?? '');
    if (r.status === 401 || /A02(02|11)/.test(code + t)) throw new Error(/A0211|expired/i.test(t) ? 'Votre clé MinerU a expiré : créez-en une nouvelle.' : 'Clé MinerU refusée : vérifiez que vous l’avez copiée en entier.');
    if (code === '-60018') throw new Error('Limite du jour atteinte chez MinerU. Réessayez demain.');
    if (j.relais && !r.ok) throw new Error('Relais : ' + j.relais);
    if (code !== '0') throw new Error('MinerU : ' + (j.msg || `erreur ${r.status}`));
    return j.data;
  }
  // docs : [{ nom, fichier, pages: '3-9,12' | '' }]. Renvoie le numéro du lot.
  async envoyer(docs, dire, formats = []) {
    dire('Préparation de l’envoi…');
    const d = await this.json('/demande', { method: 'POST', headers: { ...this.tete, 'content-type': 'application/json' }, body: JSON.stringify({
      model_version: 'vlm', enable_formula: true, enable_table: true,
      ...(formats.length && { extra_formats: formats }),
      files: docs.map((x, i) => ({ name: x.nom, is_ocr: true, data_id: 'd' + i, ...(x.pages && { page_ranges: x.pages }) })) }) });
    for (const [i, x] of docs.entries()) {
      dire(`Envoi de ${x.nom} (${i + 1} sur ${docs.length})…`);
      const r = await this.demander('/envoi?u=' + encodeURIComponent(d.file_urls[i]), { method: 'PUT', body: new Blob([x.fichier]) });
      if (!r.ok) throw new Error(r.status === 413 ? `${x.nom} est trop gros pour le relais (100 Mo au maximum).` : `L’envoi de ${x.nom} a échoué (${r.status}).`);
    }
    return d.batch_id;
  }
  // Attend la fin. Renvoie la liste de MinerU, dans l'ordre des documents.
  async attendre(lot, nombre, suivi) {
    for (let k = 0; ; k++) {
      const l = (await this.json('/suivi/' + lot, { headers: this.tete })).extract_result || [];
      const rang = x => Number(/^d(\d+)$/.exec(x.data_id || '')?.[1] ?? l.indexOf(x));
      const t = [];
      for (const x of l) t[rang(x)] = x;
      suivi(t);
      if (l.length >= nombre && l.every(x => ['done', 'failed'].includes(x.state))) return t;
      await new Promise(ok => setTimeout(ok, k < 5 ? 3000 : 6000));
    }
  }
  async resultat(url) {
    const r = await this.demander('/resultat?u=' + encodeURIComponent(url));
    if (!r.ok) throw new Error(`Le résultat n’a pas pu être téléchargé (${r.status}).`);
    return ouvrirZip(new Uint8Array(await r.arrayBuffer()));
  }
}

// ——— .zip : { nom: octets }
export async function ouvrirZip(o) {
  const v = new DataView(o.buffer, o.byteOffset, o.byteLength), r = {};
  let fin = o.length - 22;
  while (fin >= 0 && v.getUint32(fin, true) !== 0x06054b50) fin--;
  if (fin < 0) throw new Error('Le fichier reçu de MinerU est abîmé.');
  let p = v.getUint32(fin + 16, true);
  for (let n = v.getUint16(fin + 10, true); n > 0; n--) {
    const methode = v.getUint16(p + 10, true), taille = v.getUint32(p + 20, true), ln = v.getUint16(p + 28, true);
    const debut = v.getUint32(p + 42, true), nom = new TextDecoder().decode(o.subarray(p + 46, p + 46 + ln));
    const d = debut + 30 + v.getUint16(debut + 26, true) + v.getUint16(debut + 28, true), brut = o.subarray(d, d + taille);
    if (!nom.endsWith('/')) r[nom] = methode === 0 ? brut.slice()
      : new Uint8Array(await new Response(new Blob([brut]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    p += 46 + ln + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return r;
}

// ——— Mise au format du site
const texte = x => Array.isArray(x) ? x.map(texte).filter(Boolean).join('\n') : typeof x === 'string' ? x.trim() : '';
// MinerU sépare tous les chiffres : « 1 7 z » pour 17z. Après un signe ou en début de case, on recolle.
const nombres = f => f.replace(/((?:^|[=+\-&]|\\\\)\s*)(\d(?: \d)+)(?= ?(?:[a-zA-Z]|\\(?!quad|qquad|end|begin)[a-zA-Z]))/gm, (_, o, n) => o + n.replace(/ /g, ''))
  .replace(/\\in(?=[A-Z])/g, '\\in ');
const formules = t => t.replace(/\$\$[\s\S]+?\$\$|(?<!\\)\$[^$]+\$/g, nombres);
const propre = t => formules(compacter(nettoyer(t.replace(/\r/g, '').replace(/^\s*[■▪•]\s+/, '- ')))).replace(/[ \t]+$/gm, '').replace(/^\\-(?=\s)/gm, '-');
// Les encadrés arrivent parfois dans une balise HTML, avec des signes codés (&lt; pour <).
const deballer = t => /^\s*<div class="mineru/.test(t) ? t.replace(/^\s*<div[^>]*>\s*|\s*<\/div>\s*$/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(?:0?39|x27);/g, "'").replace(/&amp;/g, '&')
  .split(/\n+/).map(l => propre(l.trim())).filter(Boolean).join('\n\n') : null;
// Un encadré pris pour un tableau : une seule colonne. On rend le texte, un vrai tableau reste tel quel.
const tableau = h => {
  const lignes = [...h.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => c[1]));
  return lignes.length && lignes.every(l => l.length === 1) ? deballer(`<div class="mineru">${lignes.map(l => l[0]).join('\n')}</div>`) : h.trim();
};
const IGNORES = ['header', 'footer', 'page_number', 'aside_text'];

// Un même bloc répété, ou une matrice répétée quatre fois de suite : l'IA s'est emballée.
export const suspect = t => /(\\begin\{(?:array|pmatrix)\}(?:(?!\\begin)[\s\S])*?\\end\{(?:array|pmatrix)\})(?:(?:(?!\\begin)[\s\S]){0,40}\1){3}/.test(t);

// Le numéro de page donné par MinerU compte à partir de 0, dans tout le PDF ou seulement dans les pages demandées.
export function numeroter(index, voulues) {
  if (!voulues) return i => i + 1;
  const dansTout = index.every(i => voulues.includes(i + 1));
  return i => dansTout ? i + 1 : voulues[i] ?? i + 1;
}

const decoder = o => new TextDecoder().decode(o);
export function lireListe(zip) {
  const f = Object.keys(zip).find(f => /(^|_)content_list\.json$/.test(f.split('/').pop()));
  return f && JSON.parse(decoder(zip[f]));
}
export const numeros = (liste, voulues) => numeroter(liste.map(b => b.page_idx ?? 0), voulues);

// zip : contenu ouvert ; renvoie { texte, figures, pages }
export function mettreEnForme(zip, { cle, nom, voulues, total, entetes, decalage = 0 }, blocs = lireListe(zip)) {
  const entete = `<!-- ${cle} : ${nom.replace(/--+/g, '-')} -->\n`;
  const fichiers = Object.keys(zip);
  if (!blocs) {
    const md = fichiers.find(f => /\.md$/.test(f));
    if (!md) throw new Error(`Aucun texte dans le résultat de ${nom}.`);
    return { texte: entete + propre(decoder(zip[md])), figures: [], pages: 0, sansPages: true };
  }
  const figures = [], pages = new Map(), compte = {};
  const dans = numeros(blocs, voulues), page = i => dans(i) + decalage; // « décalage » : pages des fichiers précédents du même cours
  for (const n of voulues || Array.from({ length: total || 0 }, (_, i) => i + 1)) pages.set(n + decalage, []);
  const image = (b, n, legende) => {
    const f = b.img_path && fichiers.find(x => x === b.img_path || x.endsWith('/' + b.img_path.split('/').pop()) || x === b.img_path.split('/').pop());
    if (!f) return '';
    compte[n] = (compte[n] || 0) + 1;
    const cible = `figures/${cle}-p${n}-${compte[n]}.${f.split('.').pop().toLowerCase()}`;
    figures.push({ nom: cible, octets: zip[f] });
    return `![${legende}](${cible})`;
  };
  for (const b of blocs) {
    const n = page(b.page_idx ?? 0), t = texte(b.text);
    // Une « note de marge » avec une formule est du cours mal classé : on la garde.
    if (IGNORES.includes(b.type) && !(b.type === 'aside_text' ? t.includes('$') || t.length > 40 : entetes)) continue;
    let r = deballer(texte(b.code_body) || t);
    if (r) { /* encadré */ } else if (b.type === 'equation' || b.type === 'interline_equation') {
      const f = t.replace(/^\$\$\s*|\s*\$\$$/g, '');
      r = f && !suspect(f) ? propre(`$$\n${f}\n$$`) : image(b, n, 'Calcul à recopier') || (f ? propre(`$$\n${f}\n$$`) : '[ILLISIBLE]');
    } else if (b.type === 'image' || b.type === 'chart') {
      const legende = propre(texte([b.image_caption, b.chart_caption, b.image_footnote, b.chart_footnote].filter(Boolean)));
      r = [image(b, n, b.oubli ? 'Passage oublié, à recopier' : 'Figure'), legende].filter(Boolean).join('\n\n');
    } else if (b.type === 'table') {
      r = [propre(texte(b.table_caption)), b.table_body ? tableau(b.table_body) : image(b, n, 'Tableau'), propre(texte(b.table_footnote))].filter(Boolean).join('\n\n');
    } else if (b.list_items) {
      r = (b.list_items || []).map(x => propre(texte(x))).filter(Boolean).map(x => /^([-*•]|\(?\w{1,4}[.)])\s/.test(x) ? x.replace(/^[*•]\s+/, '- ') : '- ' + x).join('\n\n') || propre(t);
    } else if (b.type === 'code') {
      r = [propre(texte(b.code_caption)), texte(b.code_body)].filter(Boolean).join('\n\n');
    } else {
      r = propre(t);
      if (r && b.text_level) r = '#'.repeat(Math.min(6, b.text_level === 1 ? 2 : b.text_level + 1)) + ' ' + r.replace(/^(?:#+|-)\s*/, '').replace(/\s*\n\s*/g, ' ');
    }
    if (!pages.has(n)) pages.set(n, []);
    if (r) pages.get(n).push(r);
  }
  const ordre = [...pages.keys()].sort((a, b) => a - b);
  return { texte: entete + ordre.map(n => `<!-- p. ${n} -->\n${pages.get(n).join('\n\n')}`.trim()).join('\n\n'), figures, pages: ordre.length };
}
