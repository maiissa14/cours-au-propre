// Travailleur isolé : charge GLM-OCR et lit un bloc d'image à la fois.
// S'il plante (puce graphique perdue), la page le supprime et en crée un neuf.
import { nettoyer, enBoucle, vide } from './nettoyage.js?v=10';
import { assurer, disponible, cache, aLaDemande } from './stockage.js?v=8';
const ID = 'onnx-community/GLM-OCR-ONNX';
const FICHIERS = `https://huggingface.co/${ID}/resolve/main/`;
let tf, processor, model;

async function charger(qualite, leger) {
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
    tf.env.customCache = cache;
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
      const f = `${partie}${d === 'fp32' ? '' : '_' + d}.onnx_data`;
      poids.push({ path: f, ...await aLaDemande(FICHIERS + 'onnx/' + f) });
    }
  } else postMessage({ type: 'sansStockage' });
  const recu = {};
  processor = await tf.AutoProcessor.from_pretrained(ID);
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
  return { f16, tampon: l.maxBufferSize, liaison: l.maxStorageBufferBindingSize };
}

async function lire({ data, width, height, consigne }) {
  const image = new tf.RawImage(new Uint8ClampedArray(data), width, height, 4).rgb();
  const invite = processor.apply_chat_template(
    [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: consigne }] }],
    { add_generation_prompt: true });
  const entrees = await processor(invite, image);
  const px = entrees.pixel_values.data;
  let differents = false;
  for (let i = 7; i < px.length && !differents; i += 7) differents = Math.abs(px[i] - px[i - 7]) > 0.5;
  if (!differents) throw new Error('image vide');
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

onmessage = async ({ data: m }) => {
  try {
    postMessage({ type: 'fini', valeur: await (m.type === 'charger' ? charger(m.qualite, m.leger) : lire(m)) });
  } catch (e) {
    postMessage({ type: 'erreur', message: String(e?.message || e) });
  }
};
