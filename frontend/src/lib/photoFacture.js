// Photo d'une facture prise au téléphone (30/11/2026, décision de Franck).
//  • preparerPhoto : remet la photo à l'endroit (orientation de l'appareil), la réduit
//    à 2 200 px au plus et la ré-encode en JPEG : l'envoi est plus léger en 3G et
//    l'OCR du serveur lit aussi bien.
//  • pdfDepuisPhotos : assemble plusieurs pages en un PDF (une image JPEG par page),
//    que le serveur lit comme un PDF scanné. Écrit à la main : aucune bibliothèque.
const COTE_MAX = 2200;
const QUALITE = 0.85;

const chargerImage = async (fichier) => {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(fichier, { imageOrientation: 'from-image' }); } catch (e) {
      // Certains navigateurs refusent l'option : on retombe sur <img>, qui applique l'orientation EXIF.
      if (!(e instanceof TypeError)) throw e;
    }
  }
  const url = URL.createObjectURL(fichier);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
};

export const preparerPhoto = async (fichier) => {
  const img = await chargerImage(fichier);
  const l0 = img.width; const h0 = img.height;
  if (!l0 || !h0) throw new Error('Photo illisible.');
  const k = Math.min(1, COTE_MAX / Math.max(l0, h0));
  const largeur = Math.round(l0 * k); const hauteur = Math.round(h0 * k);
  const canvas = document.createElement('canvas');
  canvas.width = largeur; canvas.height = hauteur;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, largeur, hauteur);
  ctx.drawImage(img, 0, 0, largeur, hauteur);
  if (typeof img.close === 'function') img.close();
  const blob = await new Promise((ok, ko) => canvas.toBlob((b) => (b ? ok(b) : ko(new Error('Conversion de la photo impossible.'))), 'image/jpeg', QUALITE));
  return { blob, largeur, hauteur, apercu: URL.createObjectURL(blob) };
};

const ascii = (s) => new TextEncoder().encode(s);

export const pdfDepuisPhotos = async (pages) => {
  // Objets : 1 catalogue, 2 arbre des pages, puis par page : page, contenu, image.
  const morceaux = [];
  const decalages = [];
  let taille = 0;
  const pousser = (octets) => { morceaux.push(octets); taille += octets.length; };
  const objet = (num, corps) => { decalages[num] = taille; pousser(ascii(`${num} 0 obj\n`)); corps(); pousser(ascii('\nendobj\n')); };
  pousser(ascii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
  const enfants = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  objet(1, () => pousser(ascii('<< /Type /Catalog /Pages 2 0 R >>')));
  objet(2, () => pousser(ascii(`<< /Type /Pages /Kids [${enfants}] /Count ${pages.length} >>`)));
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    const n = 3 + i * 3;
    // Page à 595 points de large (A4), hauteur dans la proportion de la photo.
    const lp = 595; const hp = Math.round((595 * p.hauteur) / p.largeur);
    const jpeg = new Uint8Array(await p.blob.arrayBuffer());
    const dessin = ascii(`q ${lp} 0 0 ${hp} 0 0 cm /Im${i} Do Q`);
    objet(n, () => pousser(ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${lp} ${hp}] /Resources << /XObject << /Im${i} ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`)));
    objet(n + 1, () => { pousser(ascii(`<< /Length ${dessin.length} >>\nstream\n`)); pousser(dessin); pousser(ascii('\nendstream')); });
    objet(n + 2, () => {
      pousser(ascii(`<< /Type /XObject /Subtype /Image /Width ${p.largeur} /Height ${p.hauteur} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`));
      pousser(jpeg); pousser(ascii('\nendstream'));
    });
  }
  const nb = 3 + pages.length * 3;
  const xref = taille;
  let table = `xref\n0 ${nb}\n0000000000 65535 f \n`;
  for (let i = 1; i < nb; i += 1) table += `${String(decalages[i]).padStart(10, '0')} 00000 n \n`;
  pousser(ascii(`${table}trailer\n<< /Size ${nb} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Blob(morceaux, { type: 'application/pdf' });
};
