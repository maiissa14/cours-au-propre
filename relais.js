// Relais entre votre site et MinerU, à coller dans un « Worker » Cloudflare (gratuit).
// MinerU refuse les demandes envoyées directement par une page web : ce relais les transmet.
// Il ne garde rien, n'accepte que votre site et ne parle qu'aux serveurs de MinerU.
const SITES = ['https://maiissa14.github.io'];
const API = 'https://mineru.net/api/v4';

export default {
  async fetch(demande) {
    const origine = demande.headers.get('origin') || '';
    const permis = {
      'access-control-allow-origin': SITES.includes(origine) ? origine : SITES[0],
      'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '86400',
      vary: 'origin'
    };
    const dire = (statut, texte) => new Response(JSON.stringify({ relais: texte }), { status: statut, headers: { ...permis, 'content-type': 'application/json' } });
    if (demande.method === 'OPTIONS') return new Response(null, { status: 204, headers: permis });
    const url = new URL(demande.url);
    if (url.pathname === '/') return dire(200, 'pret');
    if (!SITES.includes(origine)) return dire(403, 'site refuse');
    try {
      let r;
      const cible = url.searchParams.get('u') || '', hote = /^https:\/\/([a-z0-9.-]+)\//.exec(cible)?.[1] || '';
      const suivi = /^\/suivi\/([\w-]+)$/.exec(url.pathname);
      const cle = { authorization: demande.headers.get('authorization') || '' };
      if (url.pathname === '/demande' && demande.method === 'POST') {
        r = await fetch(API + '/file-urls/batch', { method: 'POST', headers: { ...cle, 'content-type': 'application/json' }, body: await demande.text() });
      } else if (suivi && demande.method === 'GET') {
        r = await fetch(`${API}/extract-results/batch/${suivi[1]}`, { headers: cle });
      } else if (url.pathname === '/envoi' && demande.method === 'PUT' && /^mineru[a-z0-9-]*\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(hote)) {
        r = await fetch(cible, { method: 'PUT', body: demande.body, duplex: 'half' });
      } else if (url.pathname === '/resultat' && demande.method === 'GET' && /^([a-z0-9-]+\.)*openxlab\.org\.cn$/.test(hote)) {
        r = await fetch(cible);
      } else return dire(404, 'demande inconnue');
      return new Response(r.body, { status: r.status, headers: { ...permis, 'content-type': r.headers.get('content-type') || 'application/octet-stream' } });
    } catch (e) {
      return dire(502, 'MinerU ne repond pas : ' + e.message);
    }
  }
};
