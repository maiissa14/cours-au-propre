# images-vers-markdown

Page web qui transcrit des PDF ou des images de cours de maths en Markdown (formules en LaTeX) avec le modèle
[GLM-OCR](https://huggingface.co/zai-org/GLM-OCR). Le calcul se fait sur l'appareil, dans le navigateur (WebGPU) :
les images ne sont pas envoyées à un serveur.

Fonctionnement : [PP-DocLayoutV3](https://huggingface.co/PaddlePaddle/PP-DocLayoutV3_onnx) repère les blocs
(paragraphes, formules, titres, figures), puis GLM-OCR lit chaque bloc en entier. Les figures sont découpées en images et jointes dans un `.zip`.

Chaque PDF donne un fichier `L1.md`, `L2.md`… avec une balise `<!-- p. N -->` avant chaque page.

Un lot interrompu reprend au bloc où il s'est arrêté. Les modèles (environ 1,4 Go) restent sur l'appareil.

## Comment un lot se déroule

Safari limite fortement la mémoire d'un onglet et ne la rend vraiment qu'à l'actualisation. `conversion.js` suit donc une
seule règle : chaque passage de la page fait **une** chose, enregistre chaque bloc fini (IndexedDB), puis actualise la page.

1. repérer les blocs de toutes les pages (`reperage.js`, `blocs.js`) ;
2. pour 4 pages : regarder chaque bloc (encodeur visuel de GLM-OCR) ;
3. pour ces 4 pages : écrire chaque bloc (décodeur), puis recommencer en 2.

Les deux moitiés du modèle ne sont jamais chargées dans le même passage. Un bloc qui échoue 4 fois est gardé en photo.
La « Boîte noire », en bas de la page, garde les dernières actions et le bilan du lot.

Essayé puis abandonné sur iPad M1 : écrire quatre blocs à la fois (plus lent), échanger les deux moitiés sans actualiser
(plantages), le modèle entièrement compressé (colonnes de matrices perdues).

Adresse : https://maiissa14.github.io/images-vers-markdown/

## Version Colab, plus rapide

[Ouvrir dans Colab](https://colab.research.google.com/github/maiissa14/images-vers-markdown/blob/main/colab/convertir.ipynb) :
deux boutons, aucun code à lire. `colab/convertir.py` reprend le découpage et la mise au propre du site, mais lit beaucoup de
blocs en même temps avec le modèle non compressé. Les fichiers sont alors envoyés à une machine de Google, dont le temps gratuit est limité.

## Version MinerU

`mineru.html` fait lire les PDF par l'API de [MinerU](https://mineru.net) (OCR toujours activé) et ajoute les numéros de page.
L'API refuse les demandes venant d'une page web : `relais.js`, à coller dans un Worker Cloudflare gratuit, les transmet.
La clé se range dans le Worker (secret `CLE_MINERU`, et `MOT_DE_PASSE` facultatif) ; ne jamais écrire de clé dans ce dépôt.
