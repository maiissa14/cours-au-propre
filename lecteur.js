// Travailleur isolé qui fait marcher GLM-OCR, une moitié à la fois pour tenir dans la mémoire de Safari :
// « voir » transforme l'image d'un bloc en nombres, « ecrire » transforme ces nombres en texte.
// S'il plante (puce graphique perdue), la page le supprime et en crée un neuf.
import { nettoyer, enBoucle, vide } from './nettoyage.js?v=21';
import { assurer, disponible, cache, aLaDemande } from './stockage.js?v=8';
import { creerTable } from './table.js?v=20';
const ID = 'onnx-community/GLM-OCR-ONNX';
const FICHIERS = `https://huggingface.co/${ID}/resolve/main/`;
// Modèle ONNX minuscule qui prend la place de la moitié non utilisée.
const FACTICE = Uint8Array.from(atob('CAgSADo1Cg4KAXgKAXgSAXkiA011bBIBdloPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCBAoAEBE='), c => c.charCodeAt(0));
const PARTIES = { voir: ['vision_encoder'], ecrire: ['decoder_model_merged'] }; // la table des mots est lue par table.js
const ETAPES = 8;
let tf, processor, model, ort, etapes, fichierTable;
// Le moteur détruit sa connexion à la puce graphique quand sa dernière session se ferme. Safari fait alors le ménage
// environ 7 secondes plus tard, et coupe aussi la connexion suivante. Une minuscule session reste donc toujours ouverte.
const gardiens = {};
// En fermant une session, le moteur abandonne ses poids sans les détruire : Safari ne rendrait la mémoire que bien
// plus tard. On note donc les tampons créés pendant un chargement, pour les détruire au changement de moitié.
let enChargement = false;
const poidsPuce = new Set();
if (self.GPUDevice) {
  const creer = GPUDevice.prototype.createBuffer;
  GPUDevice.prototype.createBuffer = function (d) {
    const t = creer.call(this, d);
    if (enChargement && d.size >= 4096 && d.usage & GPUBufferUsage.STORAGE) poidsPuce.add(t);
    return t;
  };
}
const enChargeant = async f => {
  enChargement = true;
  try { return await f(); } finally { enChargement = false; }
};
const rendre = async env => {
  const puce = await env.webgpu.device;
  await puce?.queue.onSubmittedWorkDone();
  for (const t of poidsPuce) t.destroy();
  poidsPuce.clear();
  await puce?.queue.onSubmittedWorkDone();
};

// Vide la moitié en place, sans fermer la connexion à la puce graphique.
async function decharger() {
  if (etapes) {
    for (const e of etapes) await e.release();
    etapes = null;
    await rendre(ort.env);
  }
  if (model) {
    const { sessions } = model;
    model = null;
    fichierTable?.fermer();
    fichierTable = null;
    for (const [nom, session] of Object.entries(sessions)) {
      // Les parties factices de la première fois deviennent les gardiennes de la connexion.
      if (!gardiens.tf && session.inputNames.join() === 'x') { gardiens.tf = session; continue; }
      await session.release();
    }
    await rendre(tf.env.backends.onnx);
  }
}

async function charger(qualite, leger, role) {
  await decharger();
  if (!navigator.gpu) throw new Error("Ce navigateur ne donne pas accès à la puce graphique (WebGPU). Mettez iPadOS à jour.");
  const adaptateur = await navigator.gpu.requestAdapter();
  if (!adaptateur) throw new Error('Puce graphique indisponible.');
  const f16 = adaptateur.features.has('shader-f16');
  tf ??= await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2');
  // Safari limite un onglet à environ 2 Go : la version JSPI du moteur en demande bien moins.
  const onnx = tf.env.backends.onnx;
  if (leger && 'Suspending' in WebAssembly) {
    const base = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${onnx.versions.web}/dist/ort-wasm-simd-threaded.jspi`;
    onnx.wasm.wasmPaths = { mjs: base + '.mjs', wasm: base + '.wasm' };
  }
  const petit = f16 ? 'q4f16' : 'q4';
  // Tout en version compressée, le modèle perd des colonnes de matrices : une des deux parties reste en fp16.
  const dtype = { embed_tokens: petit,
                  vision_encoder: qualite === 'max' ? petit : f16 ? 'fp16' : 'fp32',
                  decoder_model_merged: qualite === 'max' && f16 ? 'fp16' : petit };
  const garde = await disponible(), poids = [];
  if (garde) {
    tf.env.useBrowserCache = false;
    tf.env.useCustomCache = true;
    tf.env.customCache = {
      match: url => Object.keys(dtype).some(p => url.includes('/onnx/' + p) && !PARTIES[role].includes(p))
        ? new Response(FACTICE, { headers: { 'content-length': FACTICE.length } }) : cache.match(url),
      put: cache.put
    };
    const recus = {};
    let reseau = false;
    for (const [partie, d] of Object.entries(dtype)) for (const ext of ['.onnx', '.onnx_data']) {
      const f = `onnx/${partie}${d === 'fp32' ? '' : '_' + d}${ext}`;
      if (await assurer(FICHIERS + f, o => {
        const avant = Math.round(Object.values(recus).reduce((s, v) => s + v, 0) / 1e6);
        recus[f] = o;
        const mo = Math.round(Object.values(recus).reduce((s, v) => s + v, 0) / 1e6);
        if (mo !== avant) postMessage({ type: 'telechargement', mo });
      })) reseau = true;
    }
    await caches.delete('transformers-cache').catch(() => {}); // ancienne copie devenue inutile
    postMessage({ type: 'enregistre', reseau });
    for (const [partie, d] of Object.entries(dtype)) {
      if (!PARTIES[role].includes(partie)) continue;
      const f = `${partie}${d === 'fp32' ? '' : '_' + d}.onnx_data`;
      poids.push({ path: f, ...await aLaDemande(FICHIERS + 'onnx/' + f) });
    }
  } else postMessage({ type: 'sansStockage' });
  const recu = {};
  processor ??= await tf.AutoProcessor.from_pretrained(ID);
  if (garde && f16 && role === 'voir') {
    await chargerEtapes(dtype.vision_encoder, poids, onnx);
    poids.forEach(p => p.fermer());
    return { f16, tampon: adaptateur.limits.maxBufferSize, liaison: adaptateur.limits.maxStorageBufferBindingSize };
  }
  model = await enChargeant(() => tf.AutoModelForImageTextToText.from_pretrained(ID, {
    device: 'webgpu',
    use_external_data_format: !garde,
    session_options: {
      executionProviders: ['webgpu'], // réutilise ses tampons : l'écriture en redemande à chaque mot
      extra: { optimization: { constant_folding_max_output_size_in_bytes: '16777216' } }, // pas de copie des gros poids
      ...(garde && { externalData: poids.map(({ path, data }) => ({ path, data })) })
    },
    dtype,
    progress_callback: p => {
      if (p.status !== 'progress' || !p.file.includes('onnx')) return;
      recu[p.file] = p.loaded;
      postMessage({ type: 'chargement', mo: Math.round(Object.values(recu).reduce((s, v) => s + v, 0) / 1e6) });
    }
  }));
  poids.forEach(p => p.fermer());
  if (garde && role === 'ecrire') {
    fichierTable = await aLaDemande(`${FICHIERS}onnx/embed_tokens_${dtype.embed_tokens}.onnx_data`);
    const table = creerTable((a, b) => fichierTable.data.subarray(a, b), dtype.embed_tokens === 'q4f16');
    model.encode_text = async ({ input_ids }) => new tf.Tensor('float32', table(input_ids.data), [...input_ids.dims, 1536]);
  }
  const l = adaptateur.limits;
  return { tout: !garde, f16, tampon: l.maxBufferSize, liaison: l.maxStorageBufferBindingSize };
}

// L'encodeur visuel coupé en 8 calculs successifs. Safari arrête la puce graphique quand un calcul
// dépasse 3 secondes environ, puis finit par fermer la page ; le résultat est le même qu'en un seul calcul.
async function chargerEtapes(version, poids, onnx) {
  ort ??= await import(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${onnx.versions.web}/dist/ort.webgpu.min.mjs`);
  ort.env.wasm.wasmPaths = onnx.wasm.wasmPaths;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  gardiens.ort ??= await ort.InferenceSession.create(FACTICE.slice(), { executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'lazyRelease' }] });
  etapes = [];
  // Une minuscule image traverse chaque morceau dès qu'il est chargé. La puce doit alors avoir fini de ranger
  // ses poids (110 Mo) et rendre leur copie provisoire avant le morceau suivant, au lieu de 870 Mo d'un coup.
  const essai = { pixel_values: new ort.Tensor('float32', new Float32Array(64 * 1176), [64, 1176]),
                  image_grid_thw: new ort.Tensor('int64', BigInt64Array.of(1n, 8n, 8n), [1, 3]) };
  for (let k = 1; k <= ETAPES; k++) {
    const r = await fetch(`vision/${version}-${k}.onnx`);
    if (!r.ok) throw new Error(`Étape ${k} introuvable (${r.status}).`);
    const graphe = new Uint8Array(await r.arrayBuffer());
    etapes.push(await enChargeant(() => ort.InferenceSession.create(graphe, {
      executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'lazyRelease' }],
      externalData: poids.map(({ path, data }) => ({ path, data }))
    })));
    await avancer(etapes.at(-1), essai);
    await (await ort.env.webgpu.device)?.queue.onSubmittedWorkDone();
  }
}

// Fait un des calculs ; les résultats reviennent en mémoire centrale, donc il est fini quand la fonction rend la main.
const avancer = async (e, t) => Object.assign(t, await e.run(Object.fromEntries(e.inputNames.map(n => [n, t[n]]))));

async function voirParEtapes({ pixel_values, image_grid_thw }) {
  const t = { pixel_values: new ort.Tensor('float32', pixel_values.data, pixel_values.dims),
              image_grid_thw: new ort.Tensor('int64', image_grid_thw.data, image_grid_thw.dims) };
  let pire = 0;
  for (const e of etapes) {
    const debut = performance.now();
    await avancer(e, t);
    pire = Math.max(pire, performance.now() - debut);
  }
  return { data: t.image_features.data, dims: t.image_features.dims, pire };
}

function preparer({ data, width, height, consigne = 'Text Recognition:' }) {
  const image = new tf.RawImage(new Uint8ClampedArray(data), width, height, 4).rgb();
  const invite = processor.apply_chat_template(
    [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: consigne }] }],
    { add_generation_prompt: true });
  return processor(invite, image);
}

async function voir(m) {
  const { pixel_values, image_grid_thw } = await preparer(m), px = pixel_values.data;
  let differents = false;
  for (let i = 7; i < px.length && !differents; i += 7) differents = Math.abs(px[i] - px[i - 7]) > 0.5;
  if (!differents) throw new Error('image vide');
  const r = etapes ? await voirParEtapes({ pixel_values, image_grid_thw }) : await model.encode_image({ pixel_values, image_grid_thw });
  const traits = Float32Array.from(r.data), dims = [...r.dims];
  r.dispose?.();
  // Une puce graphique saturée peut rendre n'importe quoi sans erreur.
  let nuls = 0;
  for (let i = 0; i < traits.length; i += 101) { if (!Number.isFinite(traits[i])) throw new Error('calcul faux'); if (traits[i] === 0) nuls++; }
  if (nuls > traits.length / 101 / 2) throw new Error('calcul vide');
  return { traits, dims, pire: r.pire };
}

async function lire(m) {
  const entrees = await preparer(m);
  if (m.traits) model.encode_image = async () => new tf.Tensor('float32', m.traits, m.dims);
  let texte = '', boucle = false;
  const arret = new tf.InterruptableStoppingCriteria();
  const streamer = new tf.TextStreamer(processor.tokenizer, {
    skip_prompt: true, skip_special_tokens: true,
    callback_function: t => { texte += t;
      if (!boucle && enBoucle(texte)) { boucle = true; arret.interrupt(); }
      postMessage({ type: 'texte', texte }); }
  });
  const sortie = await model.generate({ ...entrees, max_new_tokens: 2048, streamer, stopping_criteria: arret });
  sortie?.dispose?.();
  Object.values(entrees).forEach(t => t?.dispose?.());
  return { texte: nettoyer(texte), boucle: boucle || vide(texte) };
}

// Écrit plusieurs blocs en même temps : la puce graphique passe l'essentiel de son temps à attendre entre deux mots.
// Les blocs plus courts sont complétés par du vide, que le modèle ignore : chaque texte est le même que seul.
async function lireLot({ blocs }) {
  const entrees = [];
  for (const b of blocs) entrees.push(await preparer(b));
  const tailles = entrees.map(e => e.input_ids.dims[1]), long = Math.max(...tailles);
  const jetons = [], masque = [], n = blocs.length;
  const fins = new Set([].concat(model.generation_config.eos_token_id).map(Number));
  const vide1 = BigInt([...fins][0]);
  entrees.forEach((e, i) => {
    // Le vide se place après le premier jeton : tout au début, il n'aurait rien à regarder, et le calcul en
    // demi-précision de la puce graphique pourrait donner « pas un nombre ».
    const [premier, ...suite] = e.input_ids.data, trou = long - tailles[i];
    jetons.push(premier, ...Array(trou).fill(vide1), ...suite);
    masque.push(1n, ...Array(trou).fill(0n), ...suite.map(() => 1n));
  });
  const t64 = d => new tf.Tensor('int64', BigInt64Array.from(d), [n, long]);
  const traits = new Float32Array(blocs.reduce((s, b) => s + b.traits.length, 0));
  let place = 0;
  for (const b of blocs) { traits.set(b.traits, place); place += b.traits.length; }
  model.encode_image = async () => new tf.Tensor('float32', traits, [traits.length / 1536, 1536]);

  const etats = blocs.map(() => ({ fini: false, boucle: false, fin: null })), textes = blocs.map(() => '');
  const decoder = (suite, i) => processor.tokenizer.decode(suite.slice(long, etats[i].fin ?? undefined), { skip_special_tokens: true });
  let pas = 0;
  class Fins extends tf.StoppingCriteria {
    _call(suites) {
      pas++;
      suites.forEach((s, i) => {
        const e = etats[i];
        if (e.fini) return;
        if (fins.has(Number(s.at(-1)))) { e.fini = true; e.fin = s.length - 1; }
        if (e.fini || pas % 12 === 0) {
          textes[i] = decoder(s, i);
          if (!e.fini && enBoucle(textes[i])) { e.boucle = e.fini = true; e.fin = s.length; }
        }
      });
      if (pas % 12 === 0) postMessage({ type: 'texte', textes });
      return etats.map(e => e.fini);
    }
  }
  // La bibliothèque oublie d'ignorer le vide après le premier mot si on lui redonne l'image : on la retire ensuite.
  const avancerModele = model.forward;
  model.forward = function (a) {
    if (!a.past_key_values) return avancerModele.call(this, a);
    const { pixel_values, ...reste } = a;
    return avancerModele.call(this, reste);
  };
  try {
    const sortie = await model.generate({
      input_ids: t64(jetons), attention_mask: t64(masque), pixel_values: entrees[0].pixel_values,
      image_grid_thw: tf.cat(entrees.map(e => e.image_grid_thw), 0), max_new_tokens: 2048, stopping_criteria: new Fins()
    });
    sortie.tolist().forEach((s, i) => { textes[i] = decoder(s, i); });
    sortie.dispose?.();
  } finally {
    model.forward = avancerModele;
    for (const e of entrees) Object.values(e).forEach(t => t?.dispose?.());
  }
  return { texte: textes.join(''), lus: textes.map((t, i) => ({ texte: nettoyer(t), boucle: etats[i].boucle || vide(t) })) };
}

// Rend la mémoire de la puce graphique tout de suite, sans attendre Safari.
async function fermer() {
  fichierTable?.fermer();
  await model?.dispose().catch(() => {});
  for (const e of etapes || []) await e.release().catch(() => {});
  (await (ort?.env || tf?.env.backends.onnx).webgpu?.device)?.destroy?.();
}

const ACTIONS = { charger: m => charger(m.qualite, m.leger, m.role), voir, lire, lireLot, fermer };
onmessage = async ({ data: m }) => {
  try {
    postMessage({ type: 'fini', valeur: await ACTIONS[m.type](m) });
  } catch (e) {
    postMessage({ type: 'erreur', message: String(e?.message || e) });
  }
};
