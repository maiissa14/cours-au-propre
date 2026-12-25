# Vos cours, remis au propre

Un site qui transforme des cours (PDF, scans, photos, notes à la main) en texte réutilisable : Markdown, Word,
LaTeX ou PDF, avec les formules, les tableaux et les figures. Il est pensé pour un **iPad**, sans ordinateur.

### [Essayer le site](https://maiissa14.github.io/images-vers-markdown/mineru.html)

> **Pour convertir un fichier, il faut un mot de passe.** Si vous ne souhaitez pas créer de compte MinerU,
> écrivez-moi à [oufkirmaissa@gmail.com](mailto:oufkirmaissa@gmail.com) : je vous enverrai le lien et le mot de passe.

![Page d’accueil du site](docs/accueil.jpg)

## En bref

| | |
|---|---|
| **Le besoin** | Faire lire mes cours scannés à une IA sans y passer tous mes *tokens* |
| **La contrainte** | Un iPad M1, pas d’ordinateur, et zéro euro |
| **Le résultat** | Un site en ligne, hébergé gratuitement, utilisable pour toutes les matières |
| **La méthode** | Plusieurs pistes essayées, mesurées, gardées ou abandonnées |

## Ma démarche

```mermaid
flowchart TD
    A["Problème : un PDF scanné envoyé à Claude<br/>consomme énormément de tokens"] --> B["1er essai : demander à Claude<br/>de le convertir en .md"]
    B -->|"encore trop de tokens, et très long"| C["Idée : avoir mon propre outil OCR"]
    C -->|"pas d’ordinateur"| D["2e essai : l’OCR tourne dans Safari,<br/>sur l’iPad"]
    D -->|"lent, plantages de mémoire"| E["3e essai : Google Colab"]
    E -->|"rapide, mais du code à l’écran<br/>et un temps gratuit limité"| F["4e essai : un autre OCR, MinerU"]
    F --> G["Solution actuelle : mon site,<br/>qui utilise l’API de MinerU"]
```

### 1. Le problème de départ

Je révise avec Claude. Quand je lui envoyais un PDF, surtout un PDF **scanné** (des pages en images), leur analyse
consommait beaucoup trop de *tokens*, l’unité qui mesure ce que l’IA lit et écrit.

J’ai d’abord demandé à Claude de convertir ces PDF en `.md` (Markdown, un texte simple). Cela consommait encore
beaucoup trop et prenait énormément de temps. D’où la question : **peut-on avoir un outil à part qui lit les pages
(un OCR), pour que Claude ne reçoive que du texte ?**

Je suis partie d’un exemple, [extractfromimg.com](https://extractfromimg.com) : gratuit, mais je voulais traiter
**plusieurs fichiers à la fois** et garder les formules de maths.

### 2. L’OCR directement sur l’iPad

N’ayant pas d’ordinateur, j’ai voulu faire tourner le modèle [GLM-OCR](https://huggingface.co/zai-org/GLM-OCR)
dans le navigateur de la tablette. Les fichiers ne quittent pas l’appareil.

**[Voir cette première version](https://maiissa14.github.io/images-vers-markdown/)**

<img src="docs/version-ipad.jpg" alt="La première version, qui calcule sur l’iPad" width="520">

Le problème : Safari laisse très peu de mémoire à un onglet. La page plantait, et il fallait la relancer.
Pour tenir, il a fallu :

- découper chaque page en blocs (paragraphe, formule, figure), lus un par un ;
- couper le modèle en deux moitiés, qui ne sont jamais chargées en même temps ;
- enregistrer chaque bloc fini, puis actualiser la page pour libérer la mémoire ;
- reprendre automatiquement après un plantage ;
- garder le modèle sur l’appareil, pour ne pas le retélécharger ;
- ajouter une « boîte noire » qui note les dernières actions, pour comprendre les pannes depuis l’iPad.

Cela a fini par aller au bout, mais beaucoup trop lentement pour 300 pages.

### 3. Google Colab

Le même modèle, sur une carte graphique prêtée par Google
([carnet Colab](https://colab.research.google.com/github/maiissa14/images-vers-markdown/blob/main/colab/convertir.ipynb)).
Environ **dix fois plus rapide**. Mais l’écran plein de code est déroutant, et le temps gratuit est limité.

### 4. Changer d’OCR

J’ai comparé avec d’autres lecteurs, dont PaddleOCR et [MinerU](https://mineru.net), sur le même cours de calcul
matriciel. MinerU propose une API (une porte d’entrée pour les programmes) avec un quota gratuit.

Faire tourner MinerU sur l’iPad a aussi été essayé :

- le **petit** modèle, testé hors de l’iPad, abîmait les matrices, parfois jusqu’à en perdre une ;
- le **gros** modèle, compressé, lisait bien sur l’iPad et ne plantait pas, mais restait trop lent.

J’ai donc choisi **mon propre site, relié à l’API de MinerU**.

## Les performances mesurées

Cours de calcul matriciel de 24 pages :

| Solution | Où le calcul se fait | Temps | Remarque |
|---|---|---|---|
| GLM-OCR dans Safari | sur l’iPad | **37 min** (92 s par page) | 1 plantage, reprise automatique |
| GLM-OCR sur Colab | chez Google | **3,8 min** (9 s par page) | 479 blocs lus |
| MinerU, gros modèle compressé | sur l’iPad | environ 95 s pour **6 blocs** | essai arrêté là : trop lent |
| MinerU par son API | chez MinerU | non chronométré | solution retenue |

```mermaid
xychart-beta
    title "Temps pour 24 pages avec GLM-OCR, en minutes"
    x-axis ["iPad (Safari)", "Google Colab"]
    y-axis "minutes" 0 --> 40
    bar [37, 3.8]
```

## Ce que fait le site

- Lit des **PDF, des photos et des notes manuscrites**, plusieurs à la fois.
- Réunit plusieurs photos en **un seul cours**, ou garde des cours séparés.
- Donne au choix : PDF identique à l’original (avec un texte que l’on peut chercher), PDF retapé au propre,
  Markdown avec ses figures, Word, LaTeX, page web.
- **Cherche les oublis** : de l’écriture qui n’est dans aucune zone lue est ajoutée en photo, à recopier.
  Lors d’un test, 172 passages retirés volontairement ont tous été retrouvés.
- Répare les formules restées en code dans les encadrés du Word.

Exemple illustré présenté sur le site :

![Exemple illustré : d’une page manuscrite à un document propre](docs/manuscrit.jpg)

![Choix des formats](docs/convertir.jpg)

## Comment ça marche

![L’OCR : des boîtes autour de chaque zone](docs/comment.jpg)

```mermaid
flowchart LR
    iPad["iPad<br/>(le site, sur GitHub Pages)"] -->|fichiers| Relais["Relais<br/>(Cloudflare Worker)<br/>garde la clé secrète"]
    Relais --> MinerU["MinerU<br/>lit les pages"]
    MinerU --> Relais --> iPad
    iPad --> Sorties["PDF, Markdown,<br/>Word, LaTeX"]
```

Une page web ne peut pas appeler directement l’API de MinerU : un petit relais transmet les demandes. La clé d’accès
reste dans ce relais et **n’est jamais écrite dans ce dépôt**.

## Les limites

- Avec la version MinerU, les fichiers sont envoyés sur des serveurs situés en Chine : **rien de confidentiel**.
- L’API gratuite a un quota quotidien, et la clé doit être renouvelée tous les 90 jours.
- Une lecture automatique se trompe parfois : il faut relire, surtout les formules et l’écriture à la main.

## Ce que le projet m’a appris

- Mesurer avant de conclure : temps et plantages ont été relevés, pas supposés.
- Une solution « gratuite » a toujours un coût ailleurs : lenteur, quota ou envoi des données.
- Savoir abandonner une piste qui fonctionne mais ne répond pas au besoin.

## Mon rôle

J’ai mené ce projet avec [Claude Code](https://claude.com/claude-code), un assistant de programmation. J’ai défini
le besoin, choisi entre les solutions, testé sur l’iPad et signalé les problèmes. Le code a été écrit avec l’assistant.

## Pour les développeurs

Site statique, sans serveur ni étape de construction.

| Fichiers | Rôle |
|---|---|
| `mineru.html`, `mineru.js` | le site actuel et le dialogue avec MinerU |
| `relais.js` | le relais, à coller dans un Worker Cloudflare (secrets `CLE_MINERU`, `MOT_DE_PASSE` facultatif) |
| `oublis.js`, `blocs.js` | recherche des passages oubliés |
| `copie.js`, `rendu.js`, `word.js` | les deux PDF et la réparation du Word |
| `index.html`, `conversion.js`, `lecteur.js`, `reperage.js` | la version qui calcule sur l’iPad (GLM-OCR, WebGPU, [PP-DocLayoutV3](https://huggingface.co/PaddlePaddle/PP-DocLayoutV3_onnx)) |
| `colab/` | la version Google Colab |
| `essai/`, `outils/` | l’essai de MinerU sur l’iPad |
