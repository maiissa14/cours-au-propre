"""Version Colab du site images-vers-markdown : même découpage en blocs, même mise au propre,
mais GLM-OCR non compressé et beaucoup de blocs lus en même temps sur la carte graphique."""
import io, re, time, zipfile
from collections import Counter

import numpy as np
from PIL import Image, ImageOps

LARGEUR = 1600          # largeur des pages, en pixels
AIRE_MAX = 230000       # un bloc plus grand est réduit, jamais coupé
LONGUEUR = 2048         # nombre maximal de morceaux de mots par bloc
MODELE, REPERAGE = 'zai-org/GLM-OCR', 'PaddlePaddle/PP-DocLayoutV3_onnx'

# ———————————————————————————— Blocs (même logique que blocs.js)
NOMS = ['abstract', 'algorithm', 'aside_text', 'chart', 'content', 'display_formula', 'doc_title', 'figure_title',
        'footer', 'footer_image', 'footnote', 'formula_number', 'header', 'header_image', 'image', 'inline_formula', 'number',
        'paragraph_title', 'reference', 'reference_content', 'seal', 'table', 'text', 'vertical_text', 'vision_footnote']
IGNORES = {'footer', 'footer_image', 'header', 'header_image', 'number'}
FIGURES = {'image', 'chart', 'seal'}
SEUIL = 0.4


def _suites(noir):
    """Suites de True le long de chaque ligne : (ligne, début, fin)."""
    n, m = noir.shape
    d = np.zeros((n, m + 2), np.int8)
    d[:, 1:-1] = noir
    d = np.diff(d, axis=1)
    y, a = np.nonzero(d == 1)
    return y, a, np.nonzero(d == -1)[1]


def _reconnaitre_titres(blocs, gris, L, fond):
    textes = [b for b in blocs if b['type'] in ('text', 'paragraph_title', 'doc_title', 'algorithm', 'abstract', 'content')]
    for b in textes:
        _, a, f = _suites(np.abs(gris[b['y1']:b['y2'], b['x1']:b['x2']] - fond) > 115)
        l = (f - a)[(f - a) < L / 70]
        b['trait'] = l.sum() / len(l) if len(l) else 0
    if len(textes) < 3:
        return
    trait = sorted(b['trait'] for b in textes)[len(textes) >> 1]
    ligne = min([b['y2'] - b['y1'] for b in textes if b['y2'] - b['y1'] > L / 80], default=float('inf'))
    for b in textes:
        h = b['y2'] - b['y1']
        if b['type'] == 'text' and b['trait'] > 1.5 * trait and h < 1.7 * ligne:
            b['type'] = 'paragraph_title' if h > 1.2 * ligne else 'sous_titre'


def _division_posee(b, gris, L, fond):
    encre = np.abs(gris[b['y1']:b['y2'], b['x1']:b['x2']] - fond) > 50
    h, l = encre.shape
    if l <= 16:
        return False
    xs, a, f = _suites(encre[:, 8:l - 8].T)
    for x, d, y in zip(xs + 8, a, f):
        if y - d > max(L / 23, 0.55 * h):
            for v in range(d + 8, y - 8):
                suite = encre[v, x + 3:]
                n = len(suite) if suite.all() else int(np.argmin(suite))
                if n > L / 18:
                    return True
    return False


def _regrouper_calculs(blocs, gris, L, fond):
    calcul = lambda b: b['type'] == 'display_formula' or b.get('reste')
    formule = lambda b: b['type'] == 'display_formula'

    def touche(a, b):
        l = min(a['x2'], b['x2']) - max(a['x1'], b['x1'])
        ecart = max(a['y1'], b['y1']) - min(a['y2'], b['y2'])
        ha, hb = a['y2'] - a['y1'], b['y2'] - b['y1']
        if -L / 40 < l <= 0 and calcul(a) and calcul(b) and -ecart > 0.4 * min(ha, hb):
            return True
        if l <= 0 or ecart >= 6:
            return False
        if calcul(a) and calcul(b):
            return formule(a) or formule(b)
        return ((b if calcul(a) else a)['type'] == 'text' and (formule(a) or formule(b)) and abs(a['x1'] - b['x1']) < L / 130
                and abs(a['x2'] - b['x2']) < L / 20 and abs(ha - hb) < 0.3 * max(ha, hb))

    i = 0
    while i < len(blocs):
        membres, j = [blocs[i]], i + 1
        while j < len(blocs):
            if any(touche(m, blocs[j]) for m in membres):
                membres.append(blocs.pop(j))
                j = i
            j += 1
        if len(membres) > 1:
            milieux = sorted((m['y1'] + m['y2']) / 2 for m in membres)
            lignes = sum(1 for k, y in enumerate(milieux) if not k or y - milieux[k - 1] > L / 80)
            blocs[i] = dict(type='display_formula', lignes=lignes, calcul=lignes > 2,
                            x1=min(m['x1'] for m in membres), y1=min(m['y1'] for m in membres),
                            x2=max(m['x2'] for m in membres), y2=max(m['y2'] for m in membres))
        i += 1
    for b in blocs:
        if formule(b) and _division_posee(b, gris, L, fond):
            b['calcul'] = True


def construire_blocs(lignes, pixels):
    """lignes : [classe, score, x1, y1, x2, y2, ordre] ; pixels : tableau H×L×3."""
    H, L = pixels.shape[:2]
    gris = pixels[:, :, 0].astype(np.int16)
    blocs = [dict(type=NOMS[int(r[0])], score=float(r[1]), ordre=float(r[6]), x1=max(0, int(np.floor(r[2]))), y1=max(0, int(np.floor(r[3]))),
                  x2=min(L, int(np.ceil(r[4]))), y2=min(H, int(np.ceil(r[5]))))
             for r in lignes if r[1] >= SEUIL and NOMS[int(r[0])] != 'inline_formula']
    blocs = [b for b in blocs if b['x2'] > b['x1'] and b['y2'] > b['y1']]
    aire = lambda b: (b['x2'] - b['x1']) * (b['y2'] - b['y1'])
    blocs.sort(key=lambda b: -aire(b))
    gardes = []
    for b in blocs:
        parent = None
        for g in gardes:
            l = min(g['x2'], b['x2']) - max(g['x1'], b['x1'])
            h = min(g['y2'], b['y2']) - max(g['y1'], b['y1'])
            if l > 0 and h > 0 and l * h > (0.2 if g['type'] == b['type'] == 'text' else 0.7) * aire(b):
                parent = g
                break
        if parent is None:
            gardes.append(b)
            continue
        parent.update(x1=min(parent['x1'], b['x1']), y1=min(parent['y1'], b['y1']), x2=max(parent['x2'], b['x2']), y2=max(parent['y2'], b['y2']))
        if parent['type'] == 'table' and parent['score'] < 0.7:
            parent['type'] = 'text'
    blocs = sorted(gardes, key=lambda b: b['ordre'])

    # Filet de sécurité : l'encre qui n'appartient à aucun bloc.
    fond = int(np.bincount(pixels[:, :, 0].ravel(), minlength=256).argmax())
    couvert, M = np.zeros((H, L), bool), 8
    for b in blocs:
        couvert[max(0, b['y1'] - M):b['y2'] + M, max(0, b['x1'] - M):b['x2'] + M] = True
    encre = np.abs(gris - fond) > 90
    texte, TRAIT = encre.copy(), int(L / 20 + 0.5)
    for source, cible in ((encre, texte), (encre.T, texte.T)):
        for y, a, f in zip(*_suites(source)):
            if f - a >= TRAIT:
                cible[y, a:f] = False
    libre, ECART = texte & ~couvert, int(L / 90 + 0.5)
    comptes, g, dernier, restes = libre.sum(1), None, 0, []
    for y in range(H + 1):
        n = comptes[y] if y < H else 0
        if n > 2:
            xs = np.nonzero(libre[y])[0]
            if g is None:
                g = dict(type='text', reste=True, y1=y, x1=int(xs[0]), x2=int(xs[-1]) + 1, encre=0)
            g['x1'], g['x2'] = min(g['x1'], int(xs[0])), max(g['x2'], int(xs[-1]) + 1)
            g['encre'] += int(n)
            dernier = y + 1
        elif g is not None and (y == H or y - dernier > ECART):
            g['y2'] = dernier
            l, h = g['x2'] - g['x1'], g['y2'] - g['y1']
            puce = g['encre'] > 0.8 * l * h
            pied = any(b['type'] in IGNORES and min(b['y2'], g['y2']) - max(b['y1'], g['y1']) > 0.5 * h for b in blocs)
            coin = (g['x1'] < 12 or g['x2'] > L - 12) and (g['y1'] < 12 or g['y2'] > H - 12) and l < L / 20
            cadre = l > L / 10 and g['encre'] < 8 * h
            if h >= 9 and l >= 9 and g['encre'] > 60 and not (puce or pied or coin or cadre):
                restes.append(g)
            g = None
    for r in restes:
        milieu = (r['y1'] + r['y2']) / 2
        i = next((k for k, b in enumerate(blocs) if not b.get('reste') and (b['y1'] + b['y2']) / 2 > milieu), len(blocs))
        blocs.insert(i, r)
    for b in blocs:  # titre courant écrit verticalement dans la marge
        if b['type'] in ('aside_text', 'vertical_text') and b['y2'] - b['y1'] > 2 * (b['x2'] - b['x1']):
            b['type'] = 'header'
    _regrouper_calculs(blocs, gris, L, fond)
    _reconnaitre_titres(blocs, gris, L, fond)
    for i, b in enumerate(blocs):
        petit = b['type'] in FIGURES and b['x2'] - b['x1'] < L / 28 and b['y2'] - b['y1'] < L / 28
        b.update(numero=i + 1, ignore=b['type'] in IGNORES or petit, figure=b['type'] in FIGURES or bool(b.get('calcul')))
    return blocs


def _dedans(b, g):
    l, h = min(b['x2'], g['x2']) - max(b['x1'], g['x1']), min(b['y2'], g['y2']) - max(b['y1'], g['y1'])
    return l > 0 and h > 0 and l * h > 0.7 * (b['x2'] - b['x1']) * (b['y2'] - b['y1'])


def decouper(pixels, bloc, blocs):
    """Le bloc avec une marge de la couleur du fond, à des dimensions multiples de 28 : le modèle le lit tel quel."""
    M, (H, L) = 8, pixels.shape[:2]
    c = pixels[::7, ::11].reshape(-1, 3)
    fond = Counter(map(tuple, c.tolist())).most_common(1)[0][0]
    x1, y1, x2, y2 = max(0, bloc['x1'] - M), max(0, bloc['y1'] - M), min(L, bloc['x2'] + M), min(H, bloc['y2'] + M)
    c = pixels[y1:y2, x1:x2].copy()
    if bloc.get('reste'):
        for b in blocs:
            if not b.get('reste') and _dedans(b, bloc):
                c[max(0, b['y1'] - M - y1):max(0, b['y2'] + M - y1), max(0, b['x1'] - M - x1):max(0, b['x2'] + M - x1)] = fond
    image = Image.fromarray(c)
    k = min(1, (AIRE_MAX / (image.width * image.height)) ** 0.5)
    if k < 1:
        image = image.resize((int(image.width * k), int(image.height * k)), Image.BILINEAR)
    m28 = lambda v, mini: max(mini, int(-(-v // 28) * 28))
    h = m28(image.height, 56)
    r = Image.new('RGB', (m28(max(image.width, 12544 / h), 112), h), fond)
    r.paste(image, ((r.width - image.width) >> 1, (h - image.height) >> 1))
    return r


# ———————————————————————————— Mise au propre (même logique que nettoyage.js)
def nettoyer(t):
    t = re.sub(r'^[■□❑▪]\s*', '', t.strip())
    t = re.sub(r'(?<!\\)\\[\[\]]', '$$', t)
    t = re.sub(r'(?<!\\)\\\( ?| ?(?<!\\)\\\)', '$', t)
    t = re.sub(r'(?<![\\$])\$(?!\$)([^$]+?)(?<![\\$])\$(?!\$)', lambda m: '$' + m[1].strip() + '$', t)
    t = re.sub(r'(\$) (?=[,.](?:\s|\Z))', r'\1', t)
    t = re.sub(r'\\(operatorname|mathrm)\s*\{([A-Za-z](?: [A-Za-z])+)\}', lambda m: '\\' + m[1] + '{' + m[2].replace(' ', '') + '}', t)

    def colonnes(m):
        n = max(len(re.findall(r'(?<!\\)&', l)) + 1 for l in m[2].split('\\\\'))
        return '\\begin{array}{' + 'c' * max(n, 1) + '}' + m[2] + '\\end{array}'
    return re.sub(r'\\begin\{array\}\s*\{([c ]+)\}((?:(?!\\begin\{array\})[\s\S])*?)\\end\{array\}', colonnes, t)


def _coller(x):
    return re.sub(r'(\d) (?=\d)', r'\1', x)


def _recoller_nombres(f):
    def tableau(m):
        if len(m[1]) < 2:
            return m[0]
        lignes = []
        for l in m[2].split('\\\\'):
            cases = re.split(r'(?<!\\)&', l)
            if len(cases) == len(m[1]):
                cases = [re.sub(r'- (?=\d)', '-', _coller(c), count=1) if re.match(r'\s*-? ?\d(?: \d){1,3}\s*\Z', c) else c for c in cases]
            lignes.append('&'.join(cases))
        return '\\begin{array}{' + m[1] + '}' + '\\\\'.join(lignes) + '\\end{array}'
    f = re.sub(r'\\begin\{array\}\{([lcr]+)\}((?:(?!\\begin\{array\})[\s\S])*?)\\end\{array\}', tableau, f)
    f = re.sub(r'\{(\d(?: \d){1,3})\}', lambda m: '{' + _coller(m[1]) + '}', f)
    return re.sub(r'([=+] ?-? ?|- ?)(\d(?: \d){1,3})(?= *(?:\\end|\\\\|[=+\-.,;$]|\n|\Z))', lambda m: m[1] + _coller(m[2]), f)


_FORMULE = re.compile(r'\$\$[\s\S]+?\$\$|(?<!\\)\$[^$]+\$')


def compacter(t):
    def court(m):
        f = re.sub(r' *([_^]) *', r'\1', m[0])
        f = re.sub(r'([_^])\{([^{}]*)\}', lambda k: k[1] + '{' + _coller(k[2].strip()) + '}', f)
        f = re.sub(r'([&({,=]|\\\\) *- (?=[\d.a-zA-Z\\])', lambda k: k[1] + (' ' if re.search(r'[&=]|\\', k[1]) else '') + '-', f)
        return re.sub(r' {2,}', ' ', f)
    t = re.sub(r'\\mathrm\s*\{\s*o\s*u\s*t\s*\}', lambda m: '\\text{ où }', t)
    return _FORMULE.sub(lambda m: _recoller_nombres(m[0]), _FORMULE.sub(court, t))


def _repete(fin, fois, mini, periode_max):
    for p in range(2, periode_max + 1):
        n = max(fois * p, mini)
        if n <= len(fin) and fin[len(fin) - n + p:] == fin[len(fin) - n:-p]:
            return True
    return False


def en_boucle(t):
    return _repete(t[-700:], 20, 240, 60) or _repete(re.sub(r'(?<![\\A-Za-z])[A-Za-z0-9](?![A-Za-z])', 'x', t[-1600:]), 12, 450, 100)


def vide(t):
    return not any(c.isalnum() for c in re.sub(r'^#+', '', t))


def mettre_en_forme(bloc, t):
    if not t:
        return ''
    if bloc['type'] == 'display_formula':
        return t if t.startswith('$$') else '$$\n' + re.sub(r'^\$|\$\Z', '', t) + '\n$$'
    if bloc['type'] in ('doc_title', 'sous_titre', 'paragraph_title'):
        t = re.sub(r'^#+\s*', '', t)
        if bloc['type'] == 'sous_titre':
            t = t.replace('**', '')
        return {'doc_title': '# ', 'sous_titre': '### ', 'paragraph_title': '## '}[bloc['type']] + re.sub(r'\s*\n\s*', ' ', t)
    return t


def douteux(b, t):
    """Flèche écrite des deux côtés, ou ligne perdue dans un calcul de deux lignes : mieux vaut une photo."""
    return bool(re.search(r'\\xrightarrow\s*\[\s*[^\]\s][^\]]*\]\s*\{\s*[^}\s]', t)) or (b.get('lignes') == 2 and '\\\\' not in t)


# ———————————————————————————— Modèles
processeur = modele = reperage = None


def charger(verifier_carte=True):
    """Télécharge et prépare les deux modèles (une fois par séance)."""
    global processeur, modele, reperage
    import onnxruntime, torch
    from huggingface_hub import hf_hub_download
    from transformers import AutoModelForImageTextToText, AutoProcessor
    if verifier_carte and not torch.cuda.is_available():
        raise SystemExit('❌ La carte graphique n’est pas activée.\nMenu « Exécution » → « Modifier le type d’exécution » → « GPU T4 » → Enregistrer, puis relancez ce bouton.')
    options = onnxruntime.SessionOptions()
    options.log_severity_level = 3
    reperage = onnxruntime.InferenceSession(hf_hub_download(REPERAGE, 'inference.onnx'), options, providers=['CPUExecutionProvider'])
    processeur = AutoProcessor.from_pretrained(MODELE)
    processeur.tokenizer.padding_side = 'left'
    # Précision complète : la T4 gère mal le format « bfloat16 », et la version compressée se trompe sur les petites matrices.
    modele = AutoModelForImageTextToText.from_pretrained(MODELE, dtype=torch.float32).eval().to('cuda' if torch.cuda.is_available() else 'cpu')
    print('✅ Prêt. Passez au bouton 2.')


def reperer(pixels):
    H, L = pixels.shape[:2]
    petite = np.asarray(Image.fromarray(pixels).resize((800, 800), Image.BILINEAR), np.float32).transpose(2, 0, 1)[None] / 255
    r = reperage.run(None, {'image': petite, 'im_shape': np.array([[800, 800]], np.float32), 'scale_factor': np.array([[800 / H, 800 / L]], np.float32)})[0]
    return construire_blocs(r.tolist(), pixels)


def lire(demandes):
    """demandes : [(image, consigne)]. Renvoie [(texte, raté)], tous lus en même temps."""
    import torch
    from transformers import StoppingCriteria
    messages = [[{'role': 'user', 'content': [{'type': 'image', 'image': i}, {'type': 'text', 'text': c}]}] for i, c in demandes]
    x = processeur.apply_chat_template(messages, tokenize=True, add_generation_prompt=True, return_dict=True, return_tensors='pt',
                                       processor_kwargs={'padding': True}).to(modele.device)
    x.pop('token_type_ids', None)
    debut, n = x['input_ids'].shape[1], len(demandes)
    boucles, fins = [False] * n, torch.tensor(modele.generation_config.eos_token_id, device=modele.device).view(-1)

    class Boucles(StoppingCriteria):  # arrête un bloc qui se répète sans fin
        def __call__(self, ids, scores, **_):
            if (ids.shape[1] - debut) % 48 == 0:
                for i in range(n):
                    if not boucles[i] and not torch.isin(ids[i, debut:], fins).any():
                        boucles[i] = en_boucle(processeur.decode(ids[i, debut:], skip_special_tokens=True))
            return torch.tensor(boucles, device=ids.device)

    with torch.inference_mode():
        y = modele.generate(**x, max_new_tokens=LONGUEUR, do_sample=False, stopping_criteria=[Boucles()])[:, debut:]
    resultats = []
    for i in range(n):
        t = processeur.decode(y[i], skip_special_tokens=True)
        fini = bool(torch.isin(y[i], fins).any())
        resultats.append((nettoyer(t), boucles[i] or not fini or vide(t) or en_boucle(t)))
    return resultats


def _en_lots(taches):
    """Des blocs de tailles proches ensemble : un lot dure autant que son bloc le plus long."""
    lots, lot = [], []
    for t in sorted(taches, key=lambda t: -t['image'].width * t['image'].height):
        if lot and (len(lot) >= 32 or lot[0]['image'].width * lot[0]['image'].height * (len(lot) + 1) > 32 * 150000):
            lots.append(lot)
            lot = []
        lot.append(t)
    return lots + ([lot] if lot else [])


# ———————————————————————————— Documents
def lire_pages(texte, total):
    """« 3-9, 12 » donne [3, …, 9, 12] ; vide donne toutes les pages."""
    if not texte.strip():
        return list(range(1, total + 1))
    r = set()
    for m in re.split(r'[,;]', texte):
        k = re.fullmatch(r'\s*(\d+)\s*(?:[-–à]\s*(\d+)\s*)?', m)
        d, f = (int(k[1]), int(k[2] or k[1])) if k else (0, 0)
        if not 1 <= d <= f <= total:
            raise SystemExit(f'❌ Pages « {texte} » : écrivez par exemple 3-9, 12 (il y a {total} pages).')
        r.update(range(d, f + 1))
    return sorted(r)


def _ordre(nom):
    return [int(x) if x.isdigit() else x.lower() for x in re.split(r'(\d+)', nom)]


def ouvrir(fichiers, pages=''):
    """fichiers : {nom: octets}. Un document par PDF, un seul pour toutes les images. rendu(k, largeur) donne une page."""
    import pypdfium2 as pdfium
    noms = sorted(fichiers, key=_ordre)
    pdfs, images = [n for n in noms if n.lower().endswith('.pdf')], [n for n in noms if not n.lower().endswith('.pdf')]
    if pages.strip() and len(pdfs) + bool(images) > 1:
        raise SystemExit('❌ « Pages à lire » ne marche qu’avec un seul PDF à la fois.')
    docs = []
    for n in pdfs:
        pdf = pdfium.PdfDocument(fichiers[n])
        docs.append(dict(nom=n, pages=lire_pages(pages, len(pdf)),
                         rendu=lambda k, l, pdf=pdf: pdf[k - 1].render(scale=l / pdf[k - 1].get_width()).to_pil().convert('RGB')))
    if images:
        def rendu(k, l):
            i = ImageOps.exif_transpose(Image.open(io.BytesIO(fichiers[images[k - 1]]))).convert('RGB')
            return i.resize((l, round(i.height * l / i.width)), Image.BILINEAR) if i.width > l else i
        docs.append(dict(nom='images', pages=lire_pages(pages, len(images)), rendu=rendu))
    return docs


def convertir(fichiers, pages='', premier=1, entetes=False, cours_maths=False, dire=print):
    """Renvoie {nom de fichier: octets} : les .md et les figures."""
    import torch
    debut, sorties, taches, prevues = time.time(), {}, [], []
    for d, doc in enumerate(ouvrir(fichiers, pages)):
        cle = f'L{premier + d}'
        for k, numero in enumerate(doc['pages'], 1):
            dire(f'{doc["nom"]} : repère les blocs, page {k} sur {len(doc["pages"])}')
            pixels = np.asarray(doc['rendu'](numero, LARGEUR))
            tous = reperer(pixels)
            blocs = [b for b in tous if not b['ignore'] or (entetes and b['type'] in ('header', 'footer', 'number'))]
            p = dict(cle=cle, numero=numero, doc=doc, largeur=pixels.shape[1], blocs=blocs, nom=doc['nom'], premiere=k == 1)
            prevues.append(p)
            for b in blocs:
                if b['figure']:
                    b['photo'] = 'Calcul à recopier' if b.get('calcul') else 'Figure'
                else:
                    consigne = {'display_formula': 'Formula', 'table': 'Table'}.get(b['type'], 'Text') + ' Recognition:'
                    taches.append(dict(bloc=b, image=decouper(pixels, b, tous), consigne=consigne))
    reperes, total = time.time() - debut, len(taches)

    # Un bloc raté est relu une fois avec l'autre consigne, puis gardé en photo.
    faits = 0
    for passage in (1, 2):
        rates, lots = [], _en_lots(taches)
        while lots:
            lot = lots.pop(0)
            dire(f'Lit {len(lot)} blocs à la fois : {faits} faits sur {total}')
            try:
                resultats = lire([(t['image'], t['consigne']) for t in lot])
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                if len(lot) == 1:
                    resultats = [('', True)]
                else:
                    lots[:0] = [lot[:len(lot) // 2], lot[len(lot) // 2:]]
                    continue
            for t, (texte, rate) in zip(lot, resultats):
                b = t['bloc']
                if rate and passage == 1:
                    rates.append({**t, 'consigne': 'Formula Recognition:' if t['consigne'].startswith('Text') else 'Text Recognition:'})
                    continue
                faits += 1
                texte = '' if rate else compacter(mettre_en_forme(b, texte))
                if rate or douteux(b, texte):
                    b['photo'] = 'Calcul à recopier' if b['type'] == 'display_formula' else 'Passage à recopier'
                else:
                    b['texte'] = texte
        taches = rates

    textes = {}
    for p in prevues:
        grande, morceaux = None, []
        for b in p['blocs']:
            if 'photo' in b:
                if grande is None:
                    grande = p['doc']['rendu'](p['numero'], 2400)
                k, nom = grande.width / p['largeur'], f'figures/{p["cle"]}-p{p["numero"]}-{b["numero"]}.png'
                boite = [max(0, b['x1'] - 10) * k, max(0, b['y1'] - 10) * k, min(p['largeur'], b['x2'] + 10) * k, min(grande.height, (b['y2'] + 10) * k)]
                tampon = io.BytesIO()
                grande.crop([round(v) for v in boite]).save(tampon, 'PNG')
                sorties[nom] = tampon.getvalue()
                legende = 'à décrire' if b['photo'] == 'Figure' else b['photo'].lower()
                b['texte'] = f'[FIGURE p.{p["numero"]} : {legende}, voir {nom}]' if cours_maths else f'![{b["photo"]}]({nom})'
            if b.get('texte'):
                morceaux.append(b['texte'])
        textes.setdefault(p['cle'], []).append(f'<!-- p. {p["numero"]} -->\n' + '\n\n'.join(morceaux))
    for cle, l in textes.items():
        sorties[cle + '.md'] = ('\n\n'.join(l).strip() + '\n').encode()
    duree, photos = time.time() - debut, [b for p in prevues for b in p['blocs'] if 'photo' in b]
    recopier = sum(b['photo'] != 'Figure' for b in photos)
    dire(f'✅ Terminé : {len(prevues)} page(s) en {duree / 60:.1f} min, soit {duree / max(1, len(prevues)):.0f} s par page '
         f'(repérer {reperes / max(1, len(prevues)):.1f}, lire {(duree - reperes) / max(1, len(prevues)):.1f}). '
         f'{total} blocs, {len(photos) - recopier} figure(s), {recopier} passage(s) à recopier.')
    return sorties


def emballer(sorties):
    """Un seul .md tel quel, sinon un .zip."""
    if len(sorties) == 1:
        return next(iter(sorties.items()))
    tampon = io.BytesIO()
    with zipfile.ZipFile(tampon, 'w', zipfile.ZIP_DEFLATED) as z:
        for nom, octets in sorted(sorties.items()):
            z.writestr(nom, octets)
    return 'texte-et-figures.zip', tampon.getvalue()
