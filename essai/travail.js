// Essai : MinerU2.5-Pro (version compressée int4) dans Safari, une moitié à la fois.
import { assurer, disponible, aLaDemande } from '../stockage.js?v=25';
import { nettoyer, enBoucle } from '../nettoyage.js?v=25';
const HF = 'https://huggingface.co/moonbox-dev/MinerU2.5-Pro-2605-1.2B-ONNX/resolve/main/int4/';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/';
const LARGEUR = 896, MOTS = 151936, IMAGE = 151655, FIN = [151645, 151643];
const AVANT = [151644, 8948, 198, 2610, 525, 264, 10950, 17847, 13, 151645, 198, 151644, 872, 198, 151652];
const CONSIGNE = { texte: [1178, 47598], formule: [52676, 47598] };
const dire = (type, v) => postMessage({ type, ...v });
let ort, moteur = 'webgpu', vocabulaire;

async function preparer({ processeur }) {
  if (processeur) moteur = 'wasm';
  else {
    if (!navigator.gpu || !await navigator.gpu.requestAdapter()) throw new Error('la puce graphique n’est pas accessible dans ce navigateur.');
  }
  if (!await disponible()) throw new Error('ouvrez la page dans un onglet normal, pas en navigation privée.');
  const recus = {};
  for (const f of ['vision.onnx', 'decoder.onnx', 'embed.onnx', 'vocab.json']) await assurer(HF + f, o => {
    const avant = Math.round(Object.values(recus).reduce((a, b) => a + b, 0) / 1e7);
    recus[f] = o;
    const t = Object.values(recus).reduce((a, b) => a + b, 0);
    if (Math.round(t / 1e7) !== avant) dire('telechargement', { mo: Math.round(t / 1e6) });
  });
  ort = await import(ORT + (processeur ? 'ort.wasm.min.mjs' : 'ort.webgpu.min.mjs'));
  if ('Suspending' in WebAssembly && !processeur) ort.env.wasm.wasmPaths = { mjs: ORT + 'ort-wasm-simd-threaded.jspi.mjs', wasm: ORT + 'ort-wasm-simd-threaded.jspi.wasm' };
  else ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
}
const session = async (plan, poids, options = {}) => ort.InferenceSession.create(new Uint8Array(await (await fetch(plan)).arrayBuffer()), {
  executionProviders: [moteur === 'webgpu' ? { name: 'webgpu', storageBufferCacheMode: 'lazyRelease' } : 'wasm'],
  extra: { optimization: { constant_folding_max_output_size_in_bytes: '1048576' } }, // les poids restent compressés
  externalData: [poids], ...options });

// L'image devient des carrés de 14 points, rangés par groupes de 2 × 2.
async function carres(url) {
  const im = await createImageBitmap(await (await fetch(url)).blob());
  const w = Math.max(28, Math.round(im.width / 28) * 28), h = Math.max(28, Math.round(im.height / 28) * 28);
  const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, gh = h / 14, gw = w / 14, P = gh * gw;
  const px = new Float32Array(P * 1176), pos = new BigInt64Array(P * 2);
  const M = [0.48145466, 0.4578275, 0.40821073], E = [0.26862954, 0.26130258, 0.27577711];
  let k = 0, n = 0;
  for (let by = 0; by < gh; by += 2) for (let bx = 0; bx < gw; bx += 2)
    for (let y = by; y < by + 2; y++) for (let x = bx; x < bx + 2; x++) {
      pos[n++] = BigInt(y); pos[n++] = BigInt(x);
      for (let c = 0; c < 3; c++) for (let t = 0; t < 2; t++) for (let v = 0; v < 14; v++) for (let u = 0; u < 14; u++)
        px[k++] = (d[((y * 14 + v) * w + x * 14 + u) * 4 + c] / 255 - M[c]) / E[c];
    }
  return { pixel_values: new ort.Tensor('float32', px, [P, 1176]), position_ids: new ort.Tensor('int64', pos, [P, 2]), gh, gw };
}

async function voir({ blocs }) {
  let t0 = performance.now();
  const f = await aLaDemande(HF + 'vision.onnx'), etapes = [];
  const passer = async (e, t) => Object.assign(t, await e.run(Object.fromEntries(e.inputNames.map(n => [n, t[n]]))));
  const petit = () => { const p = new BigInt64Array(32); for (let i = 0; i < 16; i++) { p[2 * i] = BigInt((i >> 3) * 2 + (i >> 1 & 1)); p[2 * i + 1] = BigInt((i >> 2 & 1) * 2 + (i & 1)); }
    return { pixel_values: new ort.Tensor('float32', new Float32Array(16 * 1176), [16, 1176]), position_ids: new ort.Tensor('int64', p, [16, 2]) }; };
  const essai = petit();
  for (let k = 1; k <= 8; k++) {
    dire('etat', { texte: `Chargement de la moitié « voir » : ${k} sur 8` });
    etapes.push(await session(`voir-${k}.onnx`, { path: 'vision.onnx', data: f.data }));
    await passer(etapes.at(-1), essai);
    if (moteur === 'webgpu') await (await ort.env.webgpu.device).queue.onSubmittedWorkDone();
  }
  f.fermer();
  dire('mesure', { texte: `charger « voir » : ${((performance.now() - t0) / 1000).toFixed(1)} s` });
  for (const [i, b] of blocs.entries()) {
    dire('etat', { texte: `Regarde le bloc ${i + 1} sur ${blocs.length}` });
    const t = await carres(b.image), { gh, gw } = t;
    let max = 0;
    t0 = performance.now();
    for (const e of etapes) { const d = performance.now(); await passer(e, t); max = Math.max(max, performance.now() - d); }
    const r = Float32Array.from(t.image_embeds.data);
    if (r.some(v => !Number.isFinite(v)) || r.every(v => v === 0)) throw new Error('calcul faux sur la puce graphique');
    const ms = performance.now() - t0;
    dire('vu', { i, traits: r, gh, gw, ms, texte: `voir ${i + 1} (${gw * 14}×${gh * 14}) : ${(ms / 1000).toFixed(1)} s, étape la plus longue ${(max / 1000).toFixed(1)} s` });
  }
}

// Table des mots : 896 nombres par mot, sur 8 bits, et une échelle par mot.
function table(f) {
  const connus = new Map();
  return i => {
    let r = connus.get(i);
    if (r) return r;
    const o = 311 + i * LARGEUR, q = new Int8Array(f.data.subarray(o, o + LARGEUR).slice().buffer);
    const e = 136134999 + 4 * i, z = new Float32Array(f.data.subarray(e, e + 4).slice().buffer)[0];
    r = Float32Array.from(q, v => v * z);
    connus.set(i, r);
    return r;
  };
}
// Chaque lettre du vocabulaire représente un octet.
async function decodeur() {
  const v = JSON.parse(await (await import('../stockage.js?v=25')).lireFichier(HF + 'vocab.json').then(x => x.text()));
  const mots = []; for (const m in v) mots[v[m]] = m;
  const octet = new Map(); let n = 0;
  for (let b = 0; b < 256; b++) octet.set(String.fromCharCode((b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : 256 + n++), b);
  return ids => new TextDecoder().decode(Uint8Array.from(ids.filter(i => i < 151643).flatMap(i => [...mots[i] || ''].map(c => octet.get(c) ?? 63))));
}

async function ecrire({ blocs, vus }) {
  let t0 = performance.now();
  dire('etat', { texte: 'Chargement de la moitié « écrire »' });
  const f = await aLaDemande(HF + 'decoder.onnx'), memoire = moteur === 'webgpu' ? 'gpu-buffer' : 'cpu', sorties = {};
  for (let l = 0; l < 24; l++) for (const z of ['key', 'value']) sorties[`present.${l}.${z}`] = memoire;
  const s = await session('ecrire.onnx', { path: 'decoder.onnx', data: f.data }, { preferredOutputLocation: sorties });
  f.fermer();
  const fe = await aLaDemande(HF + 'embed.onnx'), mot = table(fe), decoder = await decodeur();
  dire('mesure', { texte: `charger « écrire » : ${((performance.now() - t0) / 1000).toFixed(1)} s` });
  for (const [i, b] of blocs.entries()) {
    dire('etat', { texte: `Écrit le bloc ${i + 1} sur ${blocs.length}` });
    const { traits, gh, gw } = vus[i], N = traits.length / LARGEUR, debut = AVANT.length, C = CONSIGNE[b.genre];
    const ids = [...AVANT, ...Array(N).fill(IMAGE), 151653, 198, ...C, 25, 151645, 198, 151644, 77091, 198], T = ids.length;
    const x = new Float32Array(T * LARGEUR), p = new BigInt64Array(3 * T), H = gh / 2, L = gw / 2;
    x.set(traits, debut * LARGEUR);
    let suivant = 0;
    ids.forEach((id, a) => {
      const r = a - debut, q = a < debut ? [a, a, a] : r < N ? [debut, debut + Math.floor(r / L), debut + r % L] : Array(3).fill(a - N + Math.max(H, L));
      if (id !== IMAGE) x.set(mot(id), a * LARGEUR);
      q.forEach((v, z) => { p[z * T + a] = BigInt(v); });
      suivant = q[0] + 1;
    });
    let passe = {}, X = new ort.Tensor('float32', x, [1, T, LARGEUR]), Q = new ort.Tensor('int64', p, [3, 1, T]), fini = false, premier = 0;
    for (let l = 0; l < 24; l++) for (const z of ['key', 'value']) passe[`past_key_values.${l}.${z}`] = new ort.Tensor('float32', new Float32Array(0), [1, 2, 0, 64]);
    const ecrits = [];
    t0 = performance.now();
    while (ecrits.length < 1500) {
      const o = await s.run({ inputs_embeds: X, position_ids: Q, ...passe }), d = o.logits.data, m = d.length - MOTS;
      let g = m;
      for (let k = m + 1; k < d.length; k++) if (d[k] > d[g]) g = k;
      for (const z in passe) { passe[z].dispose(); passe[z] = o[z.replace('past_key_values', 'present')]; }
      premier ||= performance.now() - t0;
      if (FIN.includes(g - m)) { fini = true; break; }
      ecrits.push(g - m);
      if (ecrits.length % 60 === 0 && enBoucle(decoder(ecrits))) break;
      X = new ort.Tensor('float32', mot(g - m), [1, 1, LARGEUR]);
      Q = new ort.Tensor('int64', BigInt64Array.of(BigInt(suivant), BigInt(suivant), BigInt(suivant)), [3, 1, 1]);
      suivant++;
    }
    for (const z in passe) passe[z].dispose();
    const ms = performance.now() - t0;
    dire('ecrit', { i, resultat: nettoyer(decoder(ecrits)), ms, texte: `écrire ${i + 1} : ${(ms / 1000).toFixed(1)} s, ${ecrits.length} mots, ${Math.round(ecrits.length / ms * 1000)} par seconde (premier : ${(premier / 1000).toFixed(1)} s)${fini ? '' : ' — PAS FINI'}` });
  }
  fe.fermer();
}

onmessage = async ({ data: m }) => {
  try { await preparer(m); await { voir, ecrire }[m.role](m); dire('fini', {}); } catch (e) { dire('erreur', { texte: String(e?.message || e).slice(0, 500) }); }
};
