"""Coupe l'encodeur visuel de GLM-OCR en 8 étapes : Safari arrête un calcul de la puce graphique au bout de 3 s environ.
Usage : python3 couper_vision.py vision_encoder_fp16.onnx x ../vision/fp16   (les poids restent dans le fichier .onnx_data d'origine)"""
import onnx,re,sys
from onnx import helper as H,shape_inference
def couper(src,data,dst,N=8):
    m=onnx.load(src,load_external_data=False); g=m.graph; nodes=list(g.node)
    couche=lambda n:int(re.search(r"/layers\.(\d+)/",n.name)[1]) if re.search(r"/layers\.(\d+)/",n.name) else None
    nb=max(couche(n) for n in nodes if couche(n) is not None)+1
    # la partie d'un noeud : celle de sa couche ; avant la 1re couche -> 0 ; après la dernière -> N-1 (ordre topologique)
    prod={o:i for i,n in enumerate(nodes) for o in n.output if o}; part=[0]*len(nodes)
    for i,n in enumerate(nodes):
        c=couche(n); amont=max([part[prod[x]] for x in n.input if x in prod] or [0])
        part[i]=max(amont,c*N//nb) if c is not None else amont
        if n.name.startswith("/model/vision_rope") or "attn_bias" in n.name: part[i]=0
    init={t.name:t for t in g.initializer}; ty={}
    try:
        for v in list(shape_inference.infer_shapes(m).graph.value_info)+list(g.input)+list(g.output): ty[v.name]=v
    except Exception as e: print("inférence",e)
    ent=[i.name for i in g.input]; sorties=[o.name for o in g.output]; bilan=[]
    for k in range(N):
        ns=[n for i,n in enumerate(nodes) if part[i]==k]; faits={o for n in ns for o in n.output}
        besoins=[x for n in ns for x in n.input if x and x not in init and x not in faits]; besoins=list(dict.fromkeys(besoins))
        apres={x for i,n in enumerate(nodes) if part[i]>k for x in n.input}
        out=[o for n in ns for o in n.output if o in apres or o in sorties]
        inits=[init[x] for x in dict.fromkeys(x for n in ns for x in n.input) if x in init]
        vi=lambda x: ty[x] if x in ty and ty[x].type.tensor_type.elem_type else None
        manq=[x for x in besoins+out if vi(x) is None]
        if manq: print("type inconnu",manq)
        def val(x):
            v=vi(x); return H.make_tensor_value_info(x,v.type.tensor_type.elem_type if v else 10,[None]*len(v.type.tensor_type.shape.dim) if v and v.type.tensor_type.HasField("shape") else None)
        mm=H.make_model(H.make_graph(ns,f"p{k}",[val(x) for x in besoins],[val(x) for x in out],inits),opset_imports=m.opset_import,ir_version=m.ir_version)
        onnx.save(mm,f"{dst}-{k+1}.onnx"); bilan.append((len(ns),besoins,out))
    return bilan
for k,b in enumerate(couper(*sys.argv[1:4])): print(k+1,b[0],"noeuds\n   entrées",b[1],"\n   sorties",b[2])
