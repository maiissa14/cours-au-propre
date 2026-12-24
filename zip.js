// Fabrique un .zip simple (sans compression : les images le sont déjà).
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = o => { let c = ~0; for (const b of o) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };

// fichiers : [{ nom, octets: Uint8Array }]
export function creerZip(fichiers) {
  const enc = new TextEncoder(), morceaux = [], index = [];
  let position = 0;
  const d = new Date();
  const heure = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
  const jour = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
  for (const { nom, octets } of fichiers) {
    const n = enc.encode(nom), c = crc(octets);
    const commun = v => { // champs partagés par les deux en-têtes
      v.setUint16(0, 20, true); v.setUint16(2, 0x800, true); v.setUint16(6, heure, true); v.setUint16(8, jour, true);
      v.setUint32(10, c, true); v.setUint32(14, octets.length, true); v.setUint32(18, octets.length, true); v.setUint16(22, n.length, true);
    };
    const local = new Uint8Array(30), central = new Uint8Array(46);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    commun(new DataView(local.buffer, 4));
    const vc = new DataView(central.buffer);
    vc.setUint32(0, 0x02014b50, true); vc.setUint16(4, 20, true);
    commun(new DataView(central.buffer, 6));
    vc.setUint32(42, position, true);
    morceaux.push(local, n, octets);
    index.push(central, n);
    position += 30 + n.length + octets.length;
  }
  const taille = index.reduce((s, m) => s + m.length, 0), fin = new Uint8Array(22), v = new DataView(fin.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, fichiers.length, true); v.setUint16(10, fichiers.length, true);
  v.setUint32(12, taille, true); v.setUint32(16, position, true);
  return new Blob([...morceaux, ...index, fin], { type: 'application/zip' });
}
