// Met au propre le LaTeX produit par le modèle.
export function nettoyer(t) {
  return t.trim().replace(/^[■□❑▪]\s*/, '')
    .replace(/(?<!\\)\\[\[\]]/g, () => '$$')            // \[ \] devient $$
    .replace(/(?<!\\)\\\( ?| ?(?<!\\)\\\)/g, () => '$') // \( \) devient $
    // « $ x $ » ne s'affiche pas partout comme une formule : on écrit « $x$ »
    .replace(/(?<![\\$])\$(?!\$)([^$]+?)(?<![\\$])\$(?!\$)/g, (_, f) => '$' + f.trim() + '$')
    .replace(/(\$) (?=[,.](?:\s|$))/g, '$1')
    // \operatorname {V e c t} devient \operatorname{Vect}
    .replace(/\\(operatorname|mathrm)\s*\{([A-Za-z](?: [A-Za-z])+)\}/g, (_, c, m) => `\\${c}{${m.replace(/ /g, '')}}`)
    // le nombre de colonnes annoncé doit correspondre à la matrice
    .replace(/\\begin\{array\}\s*\{([c ]+)\}((?:(?!\\begin\{array\})[\s\S])*?)\\end\{array\}/g, (_, spec, corps) => {
      const n = Math.max(...corps.split('\\\\').map(l => (l.match(/(?<!\\)&/g) || []).length + 1));
      return `\\begin{array}{${'c'.repeat(Math.max(n, 1))}}${corps}\\end{array}`;
    });
}

// Le modèle écrit parfois « 1 4 » pour 14. On ne recolle que si le doute est impossible :
// - une case de tableau qui ne contient qu'un nombre, dans une ligne qui a le bon nombre de cases ;
// - un nombre seul entre accolades, ou en fin de calcul après =, + ou -.
// Jamais devant une parenthèse fermante : (1 -2 5) est une matrice ligne.
const coller = x => x.replace(/(\d) (?=\d)/g, '$1');
export const recollerNombres = f => f
  .replace(/\\begin\{array\}\{([lcr]+)\}((?:(?!\\begin\{array\})[\s\S])*?)\\end\{array\}/g, (tout, spec, corps) => {
    if (spec.length < 2) return tout;
    const lignes = corps.split('\\\\').map(l => {
      const cases = l.split(/(?<!\\)&/);
      return cases.length === spec.length ? cases.map(c => /^\s*-? ?\d(?: \d){1,3}\s*$/.test(c) ? coller(c).replace(/- (?=\d)/, '-') : c).join('&') : l;
    });
    return `\\begin{array}{${spec}}${lignes.join('\\\\')}\\end{array}`;
  })
  .replace(/\{(\d(?: \d){1,3})\}/g, (_, n) => `{${coller(n)}}`)
  .replace(/([=+] ?-? ?|- ?)(\d(?: \d){1,3})(?= *(?:\\end|\\\\|[=+\-.,;$]|\n|$))/g, (_, o, n) => o + coller(n));

// Enlève les espaces inutiles dans les formules : « E _ {1 1} » devient « E_{11} ».
export const compacter = t => t.replace(/\\mathrm\s*\{\s*o\s*u\s*t\s*\}/g, '\\text{ où }')
  .replace(/\$\$[\s\S]+?\$\$|(?<!\\)\$[^$]+\$/g, f => f
  .replace(/ *([_^]) */g, '$1')
  .replace(/([_^])\{([^{}]*)\}/g, (_, s, x) => `${s}{${x.trim().replace(/(\d) (?=\d)/g, '$1')}}`)
  .replace(/([&({,=]|\\\\) *- (?=[\d.a-zA-Z\\])/g, (_, a) => `${a}${/[&=]|\\/.test(a) ? ' ' : ''}-`)
  .replace(/ {2,}/g, ' ')).replace(/\$\$[\s\S]+?\$\$|(?<!\\)\$[^$]+\$/g, recollerNombres);

// Vrai si la fin du texte répète le même motif sans s'arrêter.
export function enBoucle(t) {
  // Même gabarit répété, seuls les lettres ou les chiffres changent : « \frac{1}{2} f_A + \frac{1}{2} f_B + … »
  return repete(t.slice(-700), 20, 240, 60) ||
    repete(t.slice(-1600).replace(/(?<![\\A-Za-z])[A-Za-z0-9](?![A-Za-z])/g, 'x'), 12, 450, 100);
}

// Un vrai passage ne donne jamais seulement des tirets : le modèle répond « --- » quand il ne voit rien.
export const vide = t => !/[\p{L}\p{N}]/u.test(t.replace(/^#+/, ''));

function repete(fin, fois, mini, periodeMax) {
  for (let p = 2; p <= periodeMax; p++) {
    const n = Math.max(fois * p, mini);
    if (n > fin.length) continue;
    let i = fin.length - 1;
    const stop = fin.length - n;
    while (i - p >= stop && fin[i] === fin[i - p]) i--;
    if (i - p < stop) return true;
  }
  return false;
}
