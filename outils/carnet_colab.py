import json,sys
dest=sys.argv[1]
B='https://raw.githubusercontent.com/maiissa14/images-vers-markdown/main/colab/convertir.py'
c1=f'''#@title ▶ 1. Préparer (une fois par séance, environ 3 minutes) {{ display-mode: "form" }}
#@markdown Appuyez sur ▶ à gauche et attendez « ✅ Prêt ». Les messages rouges pendant l'installation ne sont pas graves.
!pip install -q -U transformers accelerate onnxruntime pypdfium2
!wget -q -O convertir.py {B}
import importlib, convertir
importlib.reload(convertir)
convertir.charger()'''
c2='''#@title ▶ 2. Convertir mes PDF ou images { display-mode: "form" }
#@markdown Appuyez sur ▶, puis sur le bouton de choix des fichiers qui apparaît **en dessous**. Le résultat se télécharge à la fin.
#@markdown Pour un autre PDF, appuyez de nouveau sur ▶.
pages_a_lire = "" #@param {type:"string", placeholder:"vide = toutes, sinon par exemple 3-9, 12"}
premier_fichier_L = 1 #@param {type:"integer"}
garder_en_tetes = False #@param {type:"boolean"}
format_CoursMaths = False #@param {type:"boolean"}
from google.colab import files
from IPython.display import HTML, display
if "convertir" not in globals() or convertir.modele is None:
    raise SystemExit("❌ Appuyez d'abord sur le bouton 1 et attendez « ✅ Prêt ».")
envoi = files.upload()
if envoi:
    ligne = display(HTML(""), display_id=True)
    dire = lambda m: ligne.update(HTML(f"<p style='font-size:17px'>{m}</p>"))
    nom, octets = convertir.emballer(convertir.convertir(envoi, pages_a_lire, premier_fichier_L, garder_en_tetes, format_CoursMaths, dire))
    with open(nom, "wb") as f:
        f.write(octets)
    files.download(nom)'''
t='''# PDF ou images de maths → Markdown

1. Appuyez sur ▶ du **bouton 1** et attendez « ✅ Prêt ».
2. Appuyez sur ▶ du **bouton 2**, puis choisissez vos fichiers.

Gratuit, avec un compte Google. Vos fichiers sont envoyés à la machine que Google vous prête, qui est effacée après la séance.'''
def cell(k,src,i):
    c=dict(cell_type=k,id=f"c{i}",metadata={},source=src.splitlines(True))
    if k=="code": c.update(execution_count=None,outputs=[]); c["metadata"]={"cellView":"form"}
    return c
json.dump(dict(nbformat=4,nbformat_minor=5,metadata=dict(accelerator="GPU",colab=dict(name="PDF vers Markdown",provenance=[],gpuType="T4"),kernelspec=dict(name="python3",display_name="Python 3"),language_info=dict(name="python")),cells=[cell("markdown",t,0),cell("code",c1,1),cell("code",c2,2)]),open(dest,"w"),ensure_ascii=False,indent=1)
