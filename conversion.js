// Le déroulement d'un lot.
//
// Règle : chaque passage de la page ne fait qu'UNE chose (repérer les blocs, regarder, ou écrire), enregistre chaque
// bloc dès qu'il est fini, puis actualise la page. Safari ne rend vraiment la mémoire et la puce graphique qu'à ce
// moment-là ; charger une moitié du modèle après l'autre dans le même passage le faisait planter.
// Après une coupure, quelle qu'en soit la cause, on reprend donc au bloc près.
import * as travail from './travail.js?v=25';
import { ouvrir, reduire, decouper, versCanvas, uniforme } from './image.js?v=25';
import { compacter } from './nettoyage.js?v=25';

const VERSION = '?v=25';
const LARGEUR = 1600; // largeur des pages, en pixels
const PAGES_PAR_TOUR = 4;
// Surface maximale d'un bloc : au-delà il est réduit, jamais coupé. La seconde sert au dernier essai d'un bloc qui échoue.
const AIRES = [230000, 150000];
const ESSAIS = 4; // échecs d'un même bloc avant de garder sa photo
const RELANCES = 8; // échecs de suite, tous blocs confondus, avant d'abandonner
const CALCUL = 'Calcul à recopier';
const pause = ms => new Promise(ok => setTimeout(ok, ms));
const lireJson = (cle, defaut) => { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } };
export const garder = (cle, v) => { try { localStorage.setItem(cle, typeof v === 'string' ? v : JSON.stringify(v)); } catch {} };

// ——— Boîte noire : chaque action est notée AVANT d'être faite, puis complétée par sa durée.
const ouverture = Date.now();
let journal = lireJson('journal', []);
export const lireJournal = () => [...journal].reverse().join('\n');
export function noter(texte) {
  journal.push(`${new Date().toLocaleTimeString('fr')} (+${Math.round((Date.now() - ouverture) / 1000)} s) ${texte}`);
  journal = journal.slice(-120);
  garder('journal', journal);
}
async function noterPendant(texte, f) {
  const t = performance.now(), i = (noter(texte), journal.at(-1));
  const finir = fin => {
    const k = journal.lastIndexOf(i);
    if (k >= 0) journal[k] = `${i} → ${fin} ${((performance.now() - t) / 1000).toFixed(1)} s`;
    garder('journal', journal);
  };
  try {
    const r = await f();
    finir(r?.texte ? `ok, ${r.texte.length} signes, ${Math.round(r.texte.length / (performance.now() - t) * 1000)} par seconde,` : 'ok');
    return r;
  } catch (e) { finir(`ÉCHEC « …${String(e.message).replace(/\s+/g, ' ').slice(-170)} »`); throw e; }
}

// ——— Mesures du lot, gardées d'un passage à l'autre. Le temps passé en veille n'est pas compté.
const VIDE = { total: 0, reperer: 0, charger: 0, regarder: 0, ecrire: 0, vus: 0, ecrits: 0, plantages: 0, echecs: 0, pauses: 0 };
let stats = { ...VIDE, ...lireJson('stats', {}) }, repere = Date.now();
function compter() {
  const t = Date.now();
  stats.total += t - repere;
  repere = t;
  garder('stats', stats);
}
async function chrono(nom, f) {
  const t = performance.now();
  try { return await f(); } finally { stats[nom] += performance.now() - t; }
}

// ——— Ce qui était en cours : s'il en reste une trace à l'ouverture, Safari a fermé la page.
const echecs = lireJson('echecs', {});
const clore = () => localStorage.removeItem('encours');
function rater(cle) {
  echecs[cle] = (echecs[cle] || 0) + 1;
  garder('echecs', echecs);
  garder('relances', String(Number(localStorage.getItem('relances') || 0) + 1));
}
function reussir() {
  clore();
  localStorage.removeItem('relances');
}
let enCours = false, resterFerme = false;
// À appeler à l'ouverture, avant tout. Renvoie faux si un autre onglet est déjà en train de convertir :
// dans ce cas, on ne touche à rien de ce qui est enregistré.
export async function demarrer() {
  if (localStorage.getItem('auto') && !await etreSeul()) return false;
  journal = lireJson('journal', []);
  const trace = localStorage.getItem('encours'), voulue = sessionStorage.getItem('voulue'), veille = localStorage.getItem('cachee');
  let comment = '';
  if (localStorage.getItem('auto')) {
    if (voulue) comment = `, ${voulue}`;
    else if (veille) { comment = ', retour après une pause'; stats.pauses++; }
    else if (trace) { comment = `, APRÈS UN PLANTAGE pendant : ${trace}`; stats.plantages++; rater(trace); }
    else comment = ', page rouverte';
    garder('stats', stats);
  }
  clore();
  localStorage.removeItem('cachee');
  sessionStorage.removeItem('voulue');
  noter(`— Ouverture, version 25${comment}`);
  return true;
}

// Actualise la page, qui continue toute seule.
async function repartir(pourquoi) {
  compter();
  noter(`actualise : ${pourquoi}`);
  await fermerLecteur();
  sessionStorage.setItem('defilement', scrollY);
  recharger(pourquoi);
  await new Promise(() => {});
}
function recharger(pourquoi) {
  resterFerme = true;
  clore();
  sessionStorage.setItem('voulue', pourquoi);
  location.reload();
}

// Page cachée ou écran éteint : iPadOS suspend la puce graphique, et la reprendre telle quelle fait planter Safari.
let cacheeDepuis = 0;
document.addEventListener('visibilitychange', () => {
  if (!enCours || resterFerme) return;
  if (document.hidden) {
    cacheeDepuis = Date.now();
    compter();
    garder('cachee', '1');
  } else {
    localStorage.removeItem('cachee');
    if (cacheeDepuis && Date.now() - cacheeDepuis > 2000) {
      stats.pauses++;
      garder('stats', stats);
      noter(`retour après ${Math.round((Date.now() - cacheeDepuis) / 1000)} s de pause`);
      recharger('retour après une pause');
    } else repere = Date.now();
  }
});
// Fermeture ou actualisation par l'utilisateur : ce n'est pas un plantage.
addEventListener('pagehide', () => { if (enCours) clore(); });

// Empêche l'écran de s'éteindre. Safari peut exiger qu'on touche d'abord l'écran.
let ecranAllume = null;
async function garderAllume() {
  if (ecranAllume && !ecranAllume.released) return;
  try { ecranAllume = await navigator.wakeLock.request('screen'); } catch { ecranAllume = null; }
}
addEventListener('pointerdown', () => { if (enCours) garderAllume(); });

// Un seul onglet à la fois : deux lots en même temps satureraient la mémoire et se mélangeraient.
let verrou = !navigator.locks;
export async function etreSeul() {
  for (let k = 0; !verrou && k < 6; k++) {
    if (k) await pause(700);
    verrou = await new Promise(ok => navigator.locks.request('lot', { ifAvailable: true },
      l => { ok(!!l); return l ? new Promise(() => {}) : undefined; }).catch(() => ok(true)));
  }
  return verrou;
}

// Erreur qu'il ne sert à rien de réessayer.
const arret = message => Object.assign(new Error(message), { arret: true });
const INUTILE = /ne donne pas accès|Navigation privée|Pas assez de place|Connexion perdue|Téléchargement (refusé|interrompu)|PDF/;

// ——— Programme isolé (worker).
class Aide {
  constructor(fichier) { this.w = new Worker(fichier + VERSION, { type: 'module' }); }
  demander(message, suivi = () => {}) {
    return new Promise((ok, echec) => {
      this.w.onmessage = ({ data }) => {
        if (data.type === 'fini') ok(data.valeur);
        else if (data.type === 'erreur') echec(new Error(data.message));
        else suivi(data);
      };
      this.w.onerror = e => echec(new Error(e.message || 'Le programme s’est arrêté.'));
      this.w.postMessage(message);
    });
  }
  arreter() { this.w.terminate(); }
}

// Repère les blocs de chaque page de la liste [{ fichier() }].
export async function reperer(liste, { dire, apres = () => {}, apercu = () => {} }) {
  const aide = new Aide('reperage.js');
  try {
    dire('Préparation du repérage…');
    await aide.demander({ type: 'charger' }, d => dire(`Modèle de repérage : ${d.mo} / 131 Mo`));
    const resultats = [];
    for (const [i, f] of liste.entries()) {
      dire(`Repérage des blocs : page ${i + 1} sur ${liste.length}`);
      const page = await ouvrir(await f.fichier(), LARGEUR), petite = reduire(page, 800, 800);
      const blocs = await aide.demander({ type: 'reperer', page: page.data.slice().buffer, petite: petite.data.buffer,
        largeur: page.width, hauteur: page.height });
      resultats.push(blocs);
      await apres(i, blocs, page);
      apercu(i, page, blocs);
    }
    return resultats;
  } finally { aide.arreter(); }
}

let lecteur = null;
async function chargerLecteur(role, dire) {
  const qualite = localStorage.getItem('qualite') || 'normal', total = qualite === 'max' ? 1480 : 1260;
  garder('encours', `charge ${role}`);
  lecteur = new Aide('lecteur.js');
  await noterPendant(`charge la moitié « ${role} »`, () => chrono('charger', () => lecteur.demander(
    { type: 'charger', qualite, leger: localStorage.getItem('moteur') !== 'classique', role }, d => {
      if (d.type === 'telechargement' && d.mo < total * 0.97) dire(`Modèle : ${d.mo} Mo sur environ ${total}`);
      if (d.type === 'enregistre' && d.reseau) dire('Modèle enregistré sur l’appareil. Préparation…');
    })));
  clore();
}
async function fermerLecteur() {
  const l = lecteur;
  lecteur = null;
  if (!l) return;
  await Promise.race([l.demander({ type: 'fermer' }).catch(() => {}), pause(3000)]);
  l.arreter();
}

// ——— Blocs
const ENTETES = ['header', 'footer', 'number'];
const cleVue = (p, b) => `v-${p.i}-${b.numero}`, cleTexte = (p, b) => `t-${p.i}-${b.numero}`;
const consigne = b => b.type === 'display_formula' ? 'Formula Recognition:' : b.type === 'table' ? 'Table Recognition:' : 'Text Recognition:';
const autre = c => c === 'Text Recognition:' ? 'Formula Recognition:' : 'Text Recognition:';

// Un bloc voisin n'est effacé que s'il est vraiment à l'intérieur : sinon on rognerait des lettres.
function dedans(b, g) {
  const l = Math.min(b.x2, g.x2) - Math.max(b.x1, g.x1), h = Math.min(b.y2, g.y2) - Math.max(b.y1, g.y1);
  return l > 0 && h > 0 && l * h > 0.7 * (b.x2 - b.x1) * (b.y2 - b.y1);
}

function mettreEnForme(bloc, t) {
  if (!t) return '';
  if (bloc.type === 'display_formula') return /^\$\$/.test(t) ? t : `$$\n${t.replace(/^\$|\$$/g, '')}\n$$`;
  if (bloc.type === 'doc_title') return '# ' + t.replace(/^#+\s*/, '').replace(/\s*\n\s*/g, ' ');
  if (bloc.type === 'sous_titre') return '### ' + t.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/\s*\n\s*/g, ' ');
  if (bloc.type === 'paragraph_title') return '## ' + t.replace(/^#+\s*/, '').replace(/\s*\n\s*/g, ' ');
  return t;
}
// Flèche écrite des deux côtés, ou ligne perdue dans un calcul de deux lignes : mieux vaut une photo qu'un texte faux.
const douteux = (b, t) => /\\xrightarrow\s*\[\s*[^\]\s][^\]]*\]\s*\{\s*[^}\s]/.test(t) || (b.lignes === 2 && !/\\\\/.test(t));
const legendePhoto = b => b.type === 'display_formula' ? CALCUL : 'Passage à recopier';

// Découpe une figure dans l'image agrandie, en vérifiant que Safari ne l'a pas effacée.
async function decouperFigure(grande, k, b) {
  const M = 10, x = Math.round(Math.max(0, b.x1 - M) * k), y = Math.round(Math.max(0, b.y1 - M) * k);
  const l = Math.min(grande.width, Math.floor((b.x2 + M) * k)) - x, h = Math.min(grande.height, Math.floor((b.y2 + M) * k)) - y;
  const z = { data: new Uint8ClampedArray(l * h * 4), width: l, height: h };
  for (let j = 0; j < h; j++) z.data.set(grande.data.subarray(((y + j) * grande.width + x) * 4, ((y + j) * grande.width + x + l) * 4), j * l * 4);
  for (let essai = 1; ; essai++) {
    const png = await new Promise(ok => versCanvas(z).toBlob(ok, 'image/png'));
    if (png && (uniforme(z) || !uniforme(await ouvrir(png, 1e9)))) return new Uint8Array(await png.arrayBuffer());
    if (essai === 3) throw new Error('mémoire pleine (figure).');
    await pause(1500);
  }
}

export const duree = s => s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1).replace('.', ',')} h`;

// ——— Le lot
export function nouveauLot() {
  stats = { ...VIDE };
  garder('stats', stats);
  for (const c of Object.keys(echecs)) delete echecs[c];
  for (const c of ['echecs', 'relances', 'md', 'encours', 'vue']) localStorage.removeItem(c);
}

// Convertit le lot enregistré. ecran : { suivre({…}), montrer(texte) }
export async function convertir(ecran) {
  enCours = true;
  garder('auto', '1');
  try {
    if (document.hidden) await new Promise(ok => document.addEventListener('visibilitychange', ok, { once: true }));
    repere = Date.now();
    await garderAllume();
    noter(`écran maintenu allumé : ${ecranAllume ? 'oui' : 'non'}`);
    if (Number(localStorage.getItem('relances')) >= RELANCES) {
      localStorage.removeItem('relances');
      throw arret(`trop d’échecs de suite${stats.derniere ? ` (${stats.derniere})` : ''}. Les blocs déjà lus sont gardés : fermez Safari complètement, rouvrez le site et touchez « Reprendre le lot ».`);
    }
    return await tour(ecran);
  } catch (e) {
    if (resterFerme) await new Promise(() => {});
    if (e.arret || INUTILE.test(e.message)) throw e;
    // Tout le reste (puce graphique perdue, mémoire pleine, chargement coupé) se règle presque toujours en repartant à neuf.
    const encours = localStorage.getItem('encours') || 'préparation';
    stats.echecs++;
    stats.derniere = String(e.message).replace(/\s+/g, ' ').slice(-120);
    rater(encours);
    if (localStorage.getItem('moteurOk') !== '1' && /^(charge|voir|ecrire)/.test(encours))
      garder('moteur', localStorage.getItem('moteur') === 'classique' ? 'leger' : 'classique'); // l'autre version du moteur
    noter(`ÉCHEC pendant : ${encours} « ${stats.derniere} »`);
    ecran.suivre({ detail: 'Un incident : je reprends tout seul…' });
    await pause(1000 * Math.min(8, Number(localStorage.getItem('relances')))); // laisse à Safari le temps de rendre la mémoire
    await repartir(`reprise après un échec (${encours})`);
  } finally {
    enCours = false;
    ecranAllume?.release().catch(() => {});
    ecranAllume = null;
  }
}

async function tour({ suivre, montrer }) {
  const pages = await travail.pages(true), aFaire = pages.filter(p => !p.fini);
  if (!pages.length) throw arret('aucun lot enregistré.');
  const nomDe = p => p.nom === 'images' ? 'Vos images' : p.nom, dire = detail => suivre({ detail });
  suivre({ nom: nomDe(aFaire[0] || pages[0]), faites: pages.length - aFaire.length, total: pages.length });

  // 1. Repérer les blocs de toutes les pages.
  const sansBlocs = aFaire.filter(p => !p.blocs || p.largeur !== LARGEUR);
  if (sansBlocs.length) {
    garder('encours', 'repérage');
    await noterPendant(`repère les blocs de ${sansBlocs.length} page(s)`, () => chrono('reperer', () =>
      reperer(sansBlocs.map(p => ({ fichier: () => travail.image(p, LARGEUR) })), { dire, apres: async (n, blocs, page) => {
        await travail.noter(Object.assign(sansBlocs[n], { blocs, largeur: LARGEUR, largeurLue: page.width })); // une petite image n'est pas agrandie
        localStorage.removeItem('relances');
        compter();
      } })));
    await repartir('repérage fini');
  }

  const entetes = localStorage.getItem('entetes') === '1';
  const utiles = p => p.blocs.filter(b => !b.ignore || (entetes && ENTETES.includes(b.type)));
  const cles = new Set(await travail.cles()), groupe = aFaire.slice(0, PAGES_PAR_TOUR);
  const textes = new Map(); // ce qui est déjà écrit dans ce groupe : { texte } ou { photo: légende }
  for (const p of groupe) for (const b of utiles(p)) if (cles.has(cleTexte(p, b))) textes.set(cleTexte(p, b), await travail.prendre(cleTexte(p, b)));

  // Le texte affiché : pages finies, puis ce qui est déjà écrit du groupe.
  const cleDe = p => p.cle || 'L1', numeroDe = p => p.page || p.i + 1;
  const entete = p => (pages.some(q => q.i < p.i && cleDe(q) === cleDe(p)) ? '' : `<!-- ${cleDe(p)} : ${p.nom.replace(/--+/g, '-')} -->\n`) +
    `<!-- p. ${numeroDe(p)} -->\n`;
  const assembler = p => entete(p) + utiles(p).map(b => textes.get(cleTexte(p, b))?.texte).filter(Boolean).join('\n\n');
  const finies = () => pages.filter(p => p.fini && p.texte).map(p => p.texte);
  const afficher = (p, extra = '') => montrer([...finies(), ...groupe.filter(q => !q.fini && q.i <= p.i).map(assembler), extra].filter(Boolean).join('\n\n'));

  // La barre avance de 0,3 page quand tous ses blocs sont regardés, et de 0,7 quand ils sont écrits.
  const restant = { voir: 0, ecrire: 0 };
  function avancer(detail) {
    let avance = 0;
    restant.voir = restant.ecrire = 0;
    for (const p of pages) {
      if (p.fini) { avance++; continue; }
      const l = utiles(p).filter(b => !b.figure), ecrits = l.filter(b => cles.has(cleTexte(p, b))).length;
      const vus = l.filter(b => cles.has(cleTexte(p, b)) || cles.has(cleVue(p, b))).length;
      restant.voir += l.length - vus;
      restant.ecrire += l.length - ecrits;
      if (l.length) avance += (0.3 * vus + 0.7 * ecrits) / l.length;
    }
    const voir = stats.regarder / Math.max(1, stats.vus), ecrire = stats.ecrits >= 5 ? stats.ecrire / stats.ecrits : 2.3 * voir;
    const autour = stats.vus ? stats.charger / stats.vus : 0;
    suivre({ faites: pages.filter(p => p.fini).length, avance, detail,
      temps: stats.vus < 5 ? 'Calcul du temps…' : `Encore environ ${duree((restant.voir * (voir + autour) + restant.ecrire * ecrire) / 1000)}` });
  }

  if (groupe.length) afficher(groupe.at(-1));
  avancer('Préparation…');

  // 2. Photos (figures, calculs trop compliqués), avant de charger le modèle ; puis pages complètes.
  async function photographier(p) {
    const aPrendre = utiles(p).filter(b => { const t = textes.get(cleTexte(p, b)); return t ? t.photo : b.figure; });
    if (!aPrendre.length) return;
    garder('encours', `photos p${p.i + 1}`);
    avancer(`Page ${p.i + 1} : découpe les figures`);
    if (!utiles(p).some(b => textes.has(cleTexte(p, b)))) p.figures = [];
    const grande = await ouvrir(await travail.image(p, 2400), 4000);
    await travail.oublierPdf();
    for (const b of aPrendre) {
      const legende = textes.get(cleTexte(p, b))?.photo || (b.calcul ? CALCUL : 'Figure'), nom = `figures/${cleDe(p)}-p${numeroDe(p)}-${b.numero}.png`;
      p.figures = [...p.figures.filter(f => f.nom !== nom), { nom, octets: await decouperFigure(grande, grande.width / (p.largeurLue || LARGEUR), b) }];
      await travail.noter(p);
      await ecrit(p, b, { texte: `![${legende}](${nom})` });
    }
    reussir();
  }
  async function ecrit(p, b, valeur) {
    await travail.poser(cleTexte(p, b), valeur, cleVue(p, b));
    textes.set(cleTexte(p, b), valeur);
    cles.add(cleTexte(p, b));
  }
  async function finir(p) {
    if (!utiles(p).every(b => textes.get(cleTexte(p, b))?.texte != null)) return;
    p.texte = assembler(p);
    p.fini = true;
    await travail.finir(p);
    localStorage.removeItem('relances');
    garder('md', finies().join('\n\n'));
    avancer(`Page ${p.i + 1} terminée`);
  }
  for (const p of groupe) { await photographier(p); await finir(p); }

  const aLire = quoi => groupe.filter(p => !p.fini).flatMap(p => utiles(p).filter(b => !b.figure && !cles.has(cleTexte(p, b)) && quoi(p, b)).map(b => ({ p, b })));
  // Un bloc qui a trop échoué est gardé en photo : le reste du lot ne doit pas être bloqué.
  for (const { p, b } of aLire(() => true)) if ((echecs[`voir ${nomBloc(p, b)}`] || 0) + (echecs[`ecrire ${nomBloc(p, b)}`] || 0) >= ESSAIS) await ecrit(p, b, { photo: legendePhoto(b) });

  // 3. Regarder : chaque bloc du groupe devient des nombres, enregistrés sur l'appareil.
  const aVoir = aLire((p, b) => !cles.has(cleVue(p, b)));
  if (aVoir.length) {
    for (const p of new Set(aVoir.map(t => t.p))) { // tout est découpé avant de charger le modèle
      garder('encours', `découpe p${p.i + 1}`);
      const page = await ouvrir(await travail.image(p, LARGEUR), LARGEUR);
      for (const t of aVoir) if (t.p === p) {
        const niveau = echecs[`voir ${nomBloc(p, t.b)}`] >= ESSAIS - 1 ? 1 : 0;
        t.image = decouper(page, t.b, t.b.reste ? p.blocs.filter(b => !b.reste && dedans(b, t.b)) : [], AIRES[niveau]);
      }
    }
    await travail.oublierPdf();
    dire('Préparation…');
    await chargerLecteur('voir', dire);
    for (const t of aVoir) {
      const { p, b, image } = t, nom = `voir ${nomBloc(p, b)}`;
      avancer(`Page ${p.i + 1} : regarde le bloc ${b.numero} sur ${p.blocs.length}`);
      garder('encours', nom);
      const vue = await noterPendant(`${nom} ${image.width}×${image.height}`, () => chrono('regarder', () => lecteur.demander({ type: 'voir', ...image })));
      await travail.poser(cleVue(p, b), vue);
      cles.add(cleVue(p, b));
      t.image = null;
      stats.vus++;
      reussir();
      garder('moteurOk', '1');
      compter();
    }
    await repartir('blocs regardés');
  }

  // 4. Écrire.
  const aEcrire = aLire(() => true);
  if (aEcrire.length) {
    dire('Préparation…');
    await chargerLecteur('ecrire', dire);
    let affiche = 0;
    for (const { p, b } of aEcrire) {
      const nom = `ecrire ${nomBloc(p, b)}`;
      avancer(`Page ${p.i + 1} : écrit le bloc ${b.numero} sur ${p.blocs.length}`);
      const vue = await travail.prendre(cleVue(p, b));
      garder('encours', nom);
      let demande = consigne(b), valeur = { photo: legendePhoto(b) };
      for (let essai = 1; essai <= 2; essai++, demande = autre(demande)) { // rien de lisible : on essaie l'autre consigne
        const r = await noterPendant(nom, () => chrono('ecrire', () => lecteur.demander({ type: 'lire', ...vue, consigne: demande }, d => {
          if (d.type === 'texte' && Date.now() - affiche > 1000) { affiche = Date.now(); afficher(p, d.texte); }
        })));
        if (r.boucle) continue;
        const t = compacter(mettreEnForme(b, r.texte));
        if (!douteux(b, t)) valeur = { texte: t };
        break;
      }
      await ecrit(p, b, valeur);
      stats.ecrits++;
      reussir();
      afficher(p);
      await finir(p);
      compter();
    }
  }
  if (pages.some(p => !p.fini)) await repartir(aEcrire.length ? 'blocs écrits' : 'suite');

  await fermerLecteur();
  localStorage.removeItem('auto');
  compter();
  const s = nom => Math.round(stats[nom] / 1000 / Math.max(1, pages.length)), photos = pages.reduce((n, p) => n + p.figures.length, 0);
  const texte = finies().join('\n\n'), calculs = (texte.match(/!\[(?:Calcul|Passage|Page) à recopier\]/g) || []).length;
  montrer(texte);
  const bilan = `Terminé : ${pages.length} page(s) en ${duree(stats.total / 1000)}, soit ${s('total')} s par page (repérer ${s('reperer')}, charger ${s('charger')}, regarder ${s('regarder')}, écrire ${s('ecrire')}). ` +
    `${stats.plantages} plantage(s), ${stats.echecs} échec(s), ${stats.pauses} pause(s). ${photos - calculs} figure(s), ${calculs} passage(s) gardé(s) en photo, à recopier.`;
  noter(bilan);
  return bilan + (photos ? ' Prenez le .zip pour avoir les images.' : '');
}
const nomBloc = (p, b) => `p${p.i + 1} b${b.numero}`;
