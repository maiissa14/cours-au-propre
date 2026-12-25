"""Prépare MinerU2.5-Pro (moonbox-dev, int4) pour l'essai dans Safari : l'encodeur visuel en 8 étapes, le reste entier.
Seuls les plans sont écrits ici ; les poids restent dans les fichiers d'origine, retrouvés par leur position.
Usage : python3 couper_mineru.py dossier_int4 ../essai"""
import re, sys
import onnx
from onnx import helper as H, shape_inference
src, dst, N = sys.argv[1], sys.argv[2], 8

def sortir(m, nom, brut):
    """Remplace les gros poids par leur position dans le fichier d'origine."""
    for t in m.graph.initializer:
        if len(t.raw_data) >= 4096:
            o, n = brut.find(t.raw_data), len(t.raw_data)
            assert o >= 0
            t.ClearField("raw_data"); t.data_location = onnx.TensorProto.EXTERNAL; del t.external_data[:]
            for k, v in (("location", nom), ("offset", o), ("length", n)):
                e = t.external_data.add(); e.key, e.value = k, str(v)
    return m

def ecrire(m, f):
    with open(f, "wb") as h: h.write(m.SerializeToString())

brut = open(f"{src}/vision.onnx", "rb").read()
m = onnx.load_from_string(brut); g = m.graph; nodes = list(g.node)
def couche(n):
    r = re.search(r"blocks\.(\d+)\.?/?", n.name + " " + " ".join(n.output)); return int(r[1]) if r else None
nb = max(c for c in map(couche, nodes) if c is not None) + 1
prod = {o: i for i, n in enumerate(nodes) for o in n.output}; part = [0] * len(nodes)
for i, n in enumerate(nodes):
    amont = max([part[prod[x]] for x in n.input if x in prod] or [0]); c = couche(n)
    part[i] = max(amont, c * N // nb) if c is not None else amont
for i in reversed(range(len(nodes))):  # un poids sans couche va avec le calcul qui s'en sert
    if couche(nodes[i]) is None and not any(x in prod for x in nodes[i].input):
        s = [part[j] for j, n in enumerate(nodes) if set(nodes[i].output) & set(n.input)]
        if s and nodes[i].op_type in ("DequantizeLinear", "Constant"): part[i] = min(s)
inits = {t.name: t for t in g.initializer}
petit = onnx.load_from_string(brut); sortir(petit, "x", brut)
ty = {v.name: v for v in list(shape_inference.infer_shapes(petit).graph.value_info) + list(g.input) + list(g.output)}
sorties = [o.name for o in g.output]
for k in range(N):
    ns = [n for i, n in enumerate(nodes) if part[i] == k]; faits = {o for n in ns for o in n.output}
    ent = list(dict.fromkeys(x for n in ns for x in n.input if x and x not in inits and x not in faits))
    apres = {x for i, n in enumerate(nodes) if part[i] > k for x in n.input}
    out = [o for n in ns for o in n.output if o in apres or o in sorties]
    val = lambda x: H.make_tensor_value_info(x, ty[x].type.tensor_type.elem_type, None)
    mm = H.make_model(H.make_graph(ns, f"p{k}", list(map(val, ent)), list(map(val, out)),
        [inits[x] for x in dict.fromkeys(x for n in ns for x in n.input) if x in inits]), opset_imports=m.opset_import, ir_version=m.ir_version)
    ecrire(sortir(mm, "vision.onnx", brut), f"{dst}/voir-{k+1}.onnx"); print(k + 1, len(ns), ent, out)
brut = open(f"{src}/decoder.onnx", "rb").read()
ecrire(sortir(onnx.load_from_string(brut), "decoder.onnx", brut), f"{dst}/ecrire.onnx")
brut = open(f"{src}/embed.onnx", "rb").read()
for t in onnx.load_from_string(brut).graph.initializer: print(t.name, t.dims, "position", brut.find(t.raw_data), len(t.raw_data))
