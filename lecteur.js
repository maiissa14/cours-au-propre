// Travailleur isolé qui fait marcher UNE moitié de GLM-OCR, pour tenir dans la mémoire de Safari :
// « voir » transforme l'image d'un bloc en nombres, « ecrire » transforme ces nombres en texte.
// La page est actualisée avant de charger l'autre moitié.
import { nettoyer, enBoucle, vide } from './nettoyage.js?v=25';
import { assurer, disponible, cache, aLaDemande } from './stockage.js?v=25';
import { creerTable } from './table.js?v=25';
const ID = 'onnx-community/GLM-OCR-ONNX';
const FICHIERS = `https://huggingface.co/${ID}/resolve/main/`;
// Modèle ONNX minuscule qui prend la place de la moitié non utilisée.
const FACTICE = Uint8Array.from(atob('CAg6NwoQCgF4EgF5IghJZGVudGl0eRIBdloPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCBAoAEBE='), c => c.charCodeAt(0));
const PARTIES = { voir: ['vision_encoder'], ecrire: ['decoder_model_merged'] }; // la table des mots est lue par table.js
const ETAPES = 8, LONGUEUR = 2048;
let tf, processor, model, ort, etapes, fichierTable;

async function charger({ qualite, leger, role }) {
  if (!navigator.gpu) throw new Error('Ce navigateur ne donne pas accès à la puce graphique. Mettez iPadOS à jour.');
  if (!await disponible()) throw new Error('Navigation privée : le modèle ne peut pas être gardé. Ouvrez le site dans un onglet normal.');
  const adaptateur = await navigator.gpu.requestAdapter();
  if (!adaptateur) throw new Error('la puce graphique ne répond pas.');
  const f16 = adaptateur.features.has('shader-f16');
  tf = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2');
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
  const fichier = (partie, ext) => `${partie}${dtype[partie] === 'fp32' ? '' : '_' + dtype[partie]}${ext}`;
  tf.env.useBrowserCache = false;
  tf.env.useCustomCache = true;
  tf.env.customCache = {
    match: url => Object.keys(dtype).some(p => url.includes('/onnx/' + p) && !PARTIES[role].includes(p))
      ? new Response(FACTICE, { headers: { 'content-length': FACTICE.length } }) : cache.match(url),
    put: cache.put
  };

  // Tout est téléchargé la première fois, puis relu sur l'appareil.
  const recus = {}, total = () => Math.round(Object.values(recus).reduce((s, v) => s + v, 0) / 1e6);
  let reseau = false;
  for (const partie of Object.keys(dtype)) for (const ext of ['.onnx', '.onnx_data']) {
    const f = 'onnx/' + fichier(partie, ext);
    if (await assurer(FICHIERS + f, o => {
      const avant = total();
      recus[f] = o;
      if (total() !== avant) postMessage({ type: 'telechargement', mo: total() });
    })) reseau = true;
  }
  postMessage({ type: 'enregistre', reseau });
  const poids = [];
  for (const partie of PARTIES[role]) {
    const path = fichier(partie, '.onnx_data');
    poids.push({ path, ...await aLaDemande(FICHIERS + 'onnx/' + path) });
  }
  const externalData = poids.map(({ path, data }) => ({ path, data }));

  processor = await tf.AutoProcessor.from_pretrained(ID);
  if (role === 'voir' && f16) await chargerEtapes(dtype.vision_encoder, externalData, onnx);
  else model = await tf.AutoModelForImageTextToText.from_pretrained(ID, {
    device: 'webgpu', dtype, use_external_data_format: false,
    session_options: {
      executionProviders: ['webgpu'], // réutilise ses tampons : l'écriture en redemande à chaque mot
      extra: { optimization: { constant_folding_max_output_size_in_bytes: '16777216' } }, // pas de copie des gros poids
      externalData
    }
  });
  poids.forEach(p => p.fermer());
  if (role === 'ecrire') {
    fichierTable = await aLaDemande(`${FICHIERS}onnx/${fichier('embed_tokens', '.onnx_data')}`);
    const table = creerTable((a, b) => fichierTable.data.subarray(a, b), dtype.embed_tokens === 'q4f16');
    model.encode_text = async ({ input_ids }) => new tf.Tensor('float32', table(input_ids.data), [...input_ids.dims, 1536]);
  }
}

// L'encodeur visuel coupé en 8 calculs successifs. Safari arrête la puce graphique quand un calcul
// dépasse 3 secondes environ, puis finit par fermer la page ; le résultat est le même qu'en un seul calcul.
async function chargerEtapes(version, externalData, onnx) {
  ort = await import(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${onnx.versions.web}/dist/ort.webgpu.min.mjs`);
  ort.env.wasm.wasmPaths = onnx.wasm.wasmPaths;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  etapes = [];
  // Une minuscule image traverse chaque morceau dès qu'il est chargé. La puce doit alors avoir fini de ranger
  // ses poids (110 Mo) et rendre leur copie provisoire avant le morceau suivant, au lieu de 870 Mo d'un coup.
  const essai = { pixel_values: new ort.Tensor('float32', new Float32Array(64 * 1176), [64, 1176]),
                  image_grid_thw: new ort.Tensor('int64', BigInt64Array.of(1n, 8n, 8n), [1, 3]) };
  for (let k = 1; k <= ETAPES; k++) {
    const r = await fetch(`vision/${version}-${k}.onnx`);
    if (!r.ok) throw new Error(`Étape ${k} introuvable (${r.status}).`);
    etapes.push(await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), {
      executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'lazyRelease' }],
      externalData
    }));
    await avancer(etapes.at(-1), essai);
    await (await ort.env.webgpu.device)?.queue.onSubmittedWorkDone();
  }
}

// Fait un des calculs ; les résultats reviennent en mémoire centrale, donc il est fini quand la fonction rend la main.
const avancer = async (e, t) => Object.assign(t, await e.run(Object.fromEntries(e.inputNames.map(n => [n, t[n]]))));

async function voirParEtapes({ pixel_values, image_grid_thw }) {
  const t = { pixel_values: new ort.Tensor('float32', pixel_values.data, pixel_values.dims),
              image_grid_thw: new ort.Tensor('int64', image_grid_thw.data, image_grid_thw.dims) };
  for (const e of etapes) await avancer(e, t);
  return t.image_features;
}

async function voir({ data, width, height }) {
  const image = new tf.RawImage(new Uint8ClampedArray(data), width, height, 4).rgb();
  const { pixel_values, image_grid_thw } = await processor.image_processor([image]), px = pixel_values.data;
  let differents = false;
  for (let i = 7; i < px.length && !differents; i += 7) differents = Math.abs(px[i] - px[i - 7]) > 0.5;
  if (!differents) throw new Error('image vide');
  const r = await (etapes ? voirParEtapes({ pixel_values, image_grid_thw }) : model.encode_image({ pixel_values, image_grid_thw }));
  const traits = Float32Array.from(r.data), dims = [...r.dims];
  r.dispose?.();
  // Une puce graphique saturée peut rendre n'importe quoi sans erreur.
  let nuls = 0;
  for (let i = 0; i < traits.length; i += 101) { if (!Number.isFinite(traits[i])) throw new Error('calcul faux'); if (traits[i] === 0) nuls++; }
  if (nuls > traits.length / 101 / 2) throw new Error('calcul vide');
  return { traits, dims, grille: BigInt64Array.from(image_grid_thw.data) };
}

// Écrit le texte d'un bloc à partir de ce qui a été regardé : l'image elle-même n'est plus utile.
async function lire({ traits, dims, grille, consigne }) {
  const IMAGE = processor.constructor.image_token;
  const invite = processor.apply_chat_template(
    [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: consigne }] }], { add_generation_prompt: true });
  const jetons = processor.tokenizer([invite.replace(IMAGE, IMAGE.repeat(dims[0]))]);
  model.encode_image = async () => new tf.Tensor('float32', traits, dims);
  let texte = '', boucle = false, mots = 0, envoi = Date.now();
  const arret = new tf.InterruptableStoppingCriteria();
  const streamer = new tf.TextStreamer(processor.tokenizer, {
    skip_prompt: true, skip_special_tokens: true,
    token_callback_function: () => { mots++; },
    callback_function: t => { texte += t;
      if (!boucle && enBoucle(texte)) { boucle = true; arret.interrupt(); }
      if (Date.now() - envoi > 500) { envoi = Date.now(); postMessage({ type: 'texte', texte }); } }
  });
  const sortie = await model.generate({ ...jetons, image_grid_thw: new tf.Tensor('int64', grille, [1, 3]),
    pixel_values: new tf.Tensor('float32', new Float32Array(1), [1, 1]), // seulement pour dire « il y a une image »
    max_new_tokens: LONGUEUR, streamer, stopping_criteria: arret });
  sortie?.dispose?.();
  // Un texte coupé par la limite de longueur n'est pas complet : il compte comme raté.
  return { texte: nettoyer(texte), boucle: boucle || vide(texte) || mots >= LONGUEUR };
}

// Rend la mémoire de la puce graphique tout de suite, sans attendre Safari.
async function fermer() {
  fichierTable?.fermer();
  await model?.dispose().catch(() => {});
  for (const e of etapes || []) await e.release().catch(() => {});
  (await (ort?.env || tf?.env.backends.onnx).webgpu?.device)?.destroy?.();
}

const ACTIONS = { charger, voir, lire, fermer };
onmessage = async ({ data: m }) => {
  try {
    postMessage({ type: 'fini', valeur: await ACTIONS[m.type](m) });
  } catch (e) {
    postMessage({ type: 'erreur', message: String(e?.message || e) });
  }
};
