"""Reconstruit les plans de MinerU2.5-Pro (moonbox-dev, int4) avec les opérations groupées que Safari supporte bien.
Les poids restent dans les fichiers d'origine, retrouvés par leur position (vision : lus avec +128, voir travail.js).
Usage : python3 couper_mineru.py dossier_int4 ../essai"""
import sys
import numpy as np, onnx
from onnx import helper as H, numpy_helper as nh, TensorProto as T
src, dst = sys.argv[1], sys.argv[2]
MS = "com.microsoft"

class Plan:
    def __init__(s, brut): s.n, s.i, s.brut, s.vus = [], [], brut, set()
    def op(s, t, ent, nb=1, dom=None, **a):
        o = [f"t{len(s.n)}_{k}" for k in range(nb)]; s.n.append(H.make_node(t, ent, o, domain=dom, **a)); return o[0] if nb == 1 else o
    def mettre(s, nom, a):
        if nom not in s.vus: s.vus.add(nom); s.i.append(nh.from_array(a, nom))
        return nom
    def dehors(s, nom, type_, dims, fichier, o, n):
        if nom in s.vus: return nom
        s.vus.add(nom); t = T(name=nom, data_type=type_, dims=dims, data_location=T.EXTERNAL)
        for k, v in (("location", fichier), ("offset", o), ("length", n)):
            e = t.external_data.add(); e.key, e.value = k, str(v)
        s.i.append(t); return nom
    def finir(s, f, ent, sor):
        m = H.make_model(H.make_graph(s.n, "g", [H.make_tensor_value_info(*x) for x in ent], [H.make_tensor_value_info(*x) for x in sor], s.i),
                         opset_imports=[H.make_opsetid("", 17), H.make_opsetid(MS, 1)], ir_version=8)
        with open(f, "wb") as h: h.write(m.SerializeToString())

def lire(f):
    b = open(f"{src}/{f}.onnx", "rb").read(); return b, {t.name: t for t in onnx.load_from_string(b).graph.initializer}

# ——— Voir : 32 couches en 8 étapes
b, I = lire("vision"); arr = lambda n: nh.to_array(I[n])
def lin(p, x, nom, lignes=None, biais=True):  # l'échelle porte sur les colonnes : on l'applique à l'entrée
    q = I[nom + ".weight_q8"]; N, K = q.dims; a, z = lignes or (0, N); N = z - a; s = f"{nom}.{a}"
    x = p.op("Mul", [x, p.mettre(nom + ".s", arr(nom + ".weight_q8_scale"))])
    w = p.dehors(s + ".q", T.UINT8, [N, K // 32, 32], "vision", b.find(q.raw_data) + a * K, N * K)
    u = p.dehors(f"uns{N*K//32}", T.FLOAT, [N * K // 32], "uns", 0, N * K // 8)
    x = p.op("MatMulNBits", [x, w, u], dom=MS, K=K, N=N, bits=8, block_size=32)
    return p.op("Add", [x, p.mettre(s + ".b", arr(nom + ".bias")[a:z])]) if biais else x
def ln(p, x, nom): return p.op("LayerNormalization", [x, p.mettre(nom + ".w", arr(nom + ".weight")), p.mettre(nom + ".b", arr(nom + ".bias"))], axis=-1, epsilon=1e-6)
F = T.FLOAT
for k in range(8):
    p = Plan(b); x = "x"
    if k == 0:
        w = I["v.patch_embed.proj.weight_q8"]; ech = arr("v.patch_embed.proj.weight_q8_scale")
        x = p.op("MatMul", ["x", p.dehors("carres", F, [1176, 1280], "carres", 0, 1176 * 1280 * 4)])
        with open(f"{dst}/carres.bin", "wb") as h: h.write((np.array(b.find(w.raw_data), np.int32).tobytes() + ech.astype(np.float32).tobytes()))
    for c in range(4 * k, 4 * k + 4):
        v = f"v.blocks.{c}."; y = ln(p, x, v + "norm1")
        q, cle, val = (lin(p, y, v + "attn.qkv", (1280 * j, 1280 * j + 1280)) for j in range(3))
        q, cle = (p.op("RotaryEmbedding", [z, "pos", "cos", "sin"], dom=MS) for z in (q, cle))
        y = p.op("MultiHeadAttention", [q, cle, val], dom=MS, num_heads=16)
        x = p.op("Add", [x, lin(p, y, v + "attn.proj")])
        y = lin(p, ln(p, x, v + "norm2"), v + "mlp.fc1")
        y = p.op("Mul", [y, p.op("Sigmoid", [p.op("Mul", [y, p.mettre("c", np.array(1.702, np.float32))])])])
        x = p.op("Add", [x, lin(p, y, v + "mlp.fc2")])
    if k == 7:
        x = p.op("Reshape", [ln(p, x, "v.merger.ln_q"), p.mettre("forme", np.array([1, -1, 5120], np.int64))])
        x = lin(p, p.op("Gelu", [lin(p, x, "v.merger.mlp.0")], dom=MS), "v.merger.mlp.2")
    p.n[-1].output[0] = "y"
    p.finir(f"{dst}/voir-{k+1}.onnx", [("x", F, [1, None, 1280 if k else 1176]), ("pos", T.INT64, [1, None]), ("cos", F, [None, 40]), ("sin", F, [None, 40])], [("y", F, [1, None, None])])

# ——— Écrire : 24 couches
b, I = lire("decoder"); p = Plan(b)
def nb(x, nom, K, N, biais=None):
    e = [p.dehors(nom + s, I[nom + s].data_type, list(I[nom + s].dims), "decoder", b.find(I[nom + s].raw_data), len(I[nom + s].raw_data)) for s in ("_Q4", "_scales", "_zero_points")]
    x = p.op("MatMulNBits", [x, *e], dom=MS, K=K, N=N, bits=4, block_size=32)
    return p.op("Add", [x, p.mettre(biais, arr(biais))]) if biais else x
rms = lambda x, n: p.op("SimplifiedLayerNormalization", [x, p.mettre(n, arr(n))], axis=-1, epsilon=1e-6, stash_type=1)
x = "x"; ent = [("x", F, [1, None, 896]), ("pos", T.INT64, [1, None]), ("cos", F, [None, 32]), ("sin", F, [None, 32]), ("fin", T.INT32, [1]), ("total", T.INT32, [])]; sor = [("logits", F, [1, None, 151936])]
for c in range(24):
    l = f"/layers.{c}/"; t = "/Transpose_output_0__folded"; m = f"lm.layers.{c}."
    y = rms(x, m + "input_layernorm.weight")
    q, k, v = (nb(y, f"{l}self_attn/{z}_proj{t}", 896, n, f"{m}self_attn.{z}_proj.bias") for z, n in (("q", 896), ("k", 128), ("v", 128)))
    q, k = (p.op("RotaryEmbedding", [z, "pos", "cos", "sin"], dom=MS) for z in (q, k))
    p.n.append(H.make_node("GroupQueryAttention", [q, k, v, f"passe.{c}.k", f"passe.{c}.v", "fin", "total"], [f"a{c}", f"suite.{c}.k", f"suite.{c}.v"], domain=MS, num_heads=14, kv_num_heads=2))
    x = p.op("Add", [x, nb(f"a{c}", f"{l}self_attn/o_proj{t}", 896, 896)])
    y = rms(x, m + "post_attention_layernorm.weight")
    g, u = nb(y, f"{l}mlp/gate_proj{t}", 896, 4864), nb(y, f"{l}mlp/up_proj{t}", 896, 4864)
    x = p.op("Add", [x, nb(p.op("Mul", [p.op("Mul", [g, p.op("Sigmoid", [g])]), u]), f"{l}mlp/down_proj{t}", 4864, 896)])
    for z in "kv":
        ent.append((f"passe.{c}.{z}", F, [1, 2, None, 64])); sor.append((f"suite.{c}.{z}", F, [1, 2, None, 64]))
s = [p.mettre(n, np.array([v], np.int64)) for n, v in (("d", -1), ("f", 2**31 - 1), ("axe", 1))]
nb(p.op("Slice", [rms(x, "lm.norm.weight"), *s]), "/head/Transpose_output_0__folded", 896, 151936); p.n[-1].output[0] = "logits"
p.finir(f"{dst}/ecrire.onnx", ent, sor)
