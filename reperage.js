// Repère les blocs d'une page (PP-DocLayoutV3) sur le processeur, sans la puce graphique.
import { construireBlocs } from './blocs.js?v=3';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/';
const MODELE = 'https://huggingface.co/PaddlePaddle/PP-DocLayoutV3_onnx/resolve/main/inference.onnx';
let ort, session;

async function telecharger() {
  const cache = await caches.open('reperage-v1').catch(() => null);
  const deja = await cache?.match(MODELE);
  if (deja) return deja.arrayBuffer();
  const r = await fetch(MODELE);
  if (!r.ok) throw new Error(`Téléchargement refusé (${r.status})`);
  const morceaux = [], lecteur = r.body.getReader();
  let recu = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    morceaux.push(value);
    recu += value.length;
    postMessage({ type: 'chargement', mo: Math.round(recu / 1e6) });
  }
  const blob = new Blob(morceaux);
  await cache?.put(MODELE, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}

async function charger() {
  ort = await import(ORT + 'ort.wasm.min.mjs');
  ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = 1;
  session = await ort.InferenceSession.create(new Uint8Array(await telecharger()), { executionProviders: ['wasm'] });
}

async function reperer({ page, petite, largeur, hauteur }) {
  const p = new Uint8ClampedArray(petite), n = 800 * 800, image = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) image[c * n + i] = p[i * 4 + c] / 255;
  const r = await session.run({
    image: new ort.Tensor('float32', image, [1, 3, 800, 800]),
    im_shape: new ort.Tensor('float32', [800, 800], [1, 2]),
    scale_factor: new ort.Tensor('float32', [800 / hauteur, 800 / largeur], [1, 2])
  });
  const t = r.fetch_name_0, lignes = [];
  for (let i = 0; i < t.dims[0]; i++) lignes.push(Array.from(t.data.subarray(i * 7, i * 7 + 7)));
  return construireBlocs(lignes, new Uint8ClampedArray(page), largeur, hauteur);
}

onmessage = async ({ data: m }) => {
  try {
    postMessage({ type: 'fini', valeur: await (m.type === 'charger' ? charger() : reperer(m)) });
  } catch (e) {
    postMessage({ type: 'erreur', message: String(e?.message || e) });
  }
};
