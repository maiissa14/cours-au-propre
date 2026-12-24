// Travailleur isolé qui fait marcher GLM-OCR, une moitié à la fois pour tenir dans la mémoire de Safari :
// « voir » transforme l'image d'un bloc en nombres, « ecrire » transforme ces nombres en texte.
// S'il plante (puce graphique perdue), la page le supprime et en crée un neuf.
import { nettoyer, enBoucle, vide } from './nettoyage.js?v=10';
import { assurer, disponible, cache, aLaDemande } from './stockage.js?v=8';
const ID = 'onnx-community/GLM-OCR-ONNX';
const FICHIERS = `https://huggingface.co/${ID}/resolve/main/`;
// Modèle ONNX minuscule qui prend la place de la moitié non utilisée.
const FACTICE = Uint8Array.from(atob('CAg6NwoQCgF4EgF5IghJZGVudGl0eRIBdloPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCBAoAEBE='), c => c.charCodeAt(0));
const PARTIES = { voir: ['vision_encoder'], ecrire: ['embed_tokens', 'decoder_model_merged'] };
const ETAPES = 8;
let tf, processor, model, ort, etapes;

async function charger(qualite, leger, role) {
  if (!navigator.gpu) throw new Error("Ce navigateur ne donne pas accès à la puce graphique (WebGPU). Mettez iPadOS à jour.");
  const adaptateur = await navigator.gpu.requestAdapter();
  if (!adaptateur) throw new Error('Puce graphique indisponible.');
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
  processor = await tf.AutoProcessor.from_pretrained(ID);
  if (garde && f16 && role === 'voir') {
    await chargerEtapes(dtype.vision_encoder, poids, onnx);
    poids.forEach(p => p.fermer());
    return { f16, tampon: adaptateur.limits.maxBufferSize, liaison: adaptateur.limits.maxStorageBufferBindingSize };
  }
  model = await tf.AutoModelForImageTextToText.from_pretrained(ID, {
    device: 'webgpu',
    use_external_data_format: !garde,
    session_options: {
      executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'lazyRelease' }], // rend la mémoire après chaque calcul
      extra: { optimization: { constant_folding_max_output_size_in_bytes: '16777216' } }, // pas de copie des gros poids
      ...(garde && { externalData: poids.map(({ path, data }) => ({ path, data })) })
    },
    dtype,
    progress_callback: p => {
      if (p.status !== 'progress' || !p.file.includes('onnx')) return;
      recu[p.file] = p.loaded;
      postMessage({ type: 'chargement', mo: Math.round(Object.values(recu).reduce((s, v) => s + v, 0) / 1e6) });
    }
  });
  poids.forEach(p => p.fermer());
  const l = adaptateur.limits;
  return { tout: !garde, f16, tampon: l.maxBufferSize, liaison: l.maxStorageBufferBindingSize };
}

// L'encodeur visuel coupé en 8 calculs successifs. Safari arrête la puce graphique quand un calcul
// dépasse 3 secondes environ, puis finit par fermer la page ; le résultat est le même qu'en un seul calcul.
async function chargerEtapes(version, poids, onnx) {
  ort = await import(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${onnx.versions.web}/dist/ort.webgpu.min.mjs`);
  ort.env.wasm.wasmPaths = onnx.wasm.wasmPaths;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  etapes = [];
  for (let k = 1; k <= ETAPES; k++) {
    const r = await fetch(`vision/${version}-${k}.onnx`);
    if (!r.ok) throw new Error(`Étape ${k} introuvable (${r.status}).`);
    etapes.push(await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), {
      executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'lazyRelease' }],
      externalData: poids.map(({ path, data }) => ({ path, data }))
    }));
  }
}

async function voirParEtapes({ pixel_values, image_grid_thw }) {
  const t = { pixel_values: new ort.Tensor('float32', pixel_values.data, pixel_values.dims),
              image_grid_thw: new ort.Tensor('int64', image_grid_thw.data, image_grid_thw.dims) };
  let pire = 0;
  for (const e of etapes) {
    const debut = performance.now();
    // Les résultats reviennent en mémoire centrale : l'étape suivante ne part que quand celle-ci est finie.
    Object.assign(t, await e.run(Object.fromEntries(e.inputNames.map(n => [n, t[n]]))));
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

// Rend la mémoire de la puce graphique tout de suite, sans attendre Safari.
async function fermer() {
  await model?.dispose().catch(() => {});
  for (const e of etapes || []) await e.release().catch(() => {});
  (await (ort?.env || tf?.env.backends.onnx).webgpu?.device)?.destroy?.();
}

const ACTIONS = { charger: m => charger(m.qualite, m.leger, m.role), voir, lire, fermer };
onmessage = async ({ data: m }) => {
  try {
    postMessage({ type: 'fini', valeur: await ACTIONS[m.type](m) });
  } catch (e) {
    postMessage({ type: 'erreur', message: String(e?.message || e) });
  }
};
