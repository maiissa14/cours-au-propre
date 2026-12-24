# images-vers-markdown

Page web qui transcrit des PDF ou des images de cours de maths en Markdown (formules en LaTeX) avec le modèle
[GLM-OCR](https://huggingface.co/zai-org/GLM-OCR). Le calcul se fait sur l'appareil, dans le navigateur (WebGPU) :
les images ne sont pas envoyées à un serveur.

Fonctionnement : [PP-DocLayoutV3](https://huggingface.co/PaddlePaddle/PP-DocLayoutV3_onnx) repère les blocs
(paragraphes, formules, titres, figures), puis GLM-OCR lit chaque bloc en entier. Les figures sont découpées en images et jointes dans un `.zip`.

Chaque PDF donne un fichier `L1.md`, `L2.md`… avec une balise `<!-- p. N -->` avant chaque page.

Un lot interrompu peut être repris à la page où il s'est arrêté. Les modèles (environ 1,4 Go) restent sur l'appareil.

Adresse : https://maiissa14.github.io/images-vers-markdown/
