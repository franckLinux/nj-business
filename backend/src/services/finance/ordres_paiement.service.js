'use strict';
// NJ FINANCE — autorisation de paiement des factures fournisseurs (migration 090, 01/12/2026).
//
// Décisions de Franck :
//   • le DIRECTEUR SEUL autorise le paiement d'une facture (en tout ou partie) ;
//   • l'ordre de paiement attend la caissière dans « Dépenses en attente » ;
//   • la caissière paie effectivement : la sortie de caisse ou de banque est écrite
//     à son nom (POST /api/journal, mêmes contrôles de période et de solde), reliée à
//     la facture dans la même transaction, et le bon de sortie s'imprime ;
//   • celui qui a autorisé ne paie pas lui-même (contrôlé en base) ;
//   • le paiement, déjà autorisé, ne repasse pas par le contrôle budgétaire.
// Plafond (reste à payer, ordres en attente compris) et intangibilité : en base (090).
const { sequelize } = require('../../models');
const achats = require('./achats.service');
const generation = require('../comptabilite/generation_caisse.service');
const notifs = require('../projets_notifications.service');

const T = sequelize.QueryTypes;
const Q = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: T.SELECT, transaction });
const X = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction });
const { ErreurAchat } = achats;
const err = (status, message, code) => new ErreurAchat(status, message, code ? { code } : {});

const CODES = { ORDRE_PLAFOND: 409, ORDRE_TRAITE: 409, ORDRE_INTANGIBLE: 409, FACTURE_NON_REGLABLE: 409, ORDRE_STATUT: 400, ORDRE_NON_SUPPRIMABLE: 409 };
const traduire = (e) => {
  if (e instanceof ErreurAchat) return e;
  const msg = e?.original?.message || e?.parent?.message || '';
  const m = /^([A-Z_]+): (.*)$/s.exec(msg);
  if (m && CODES[m[1]]) return err(CODES[m[1]], m[2], m[1]);
  if ((e?.original?.code || e?.parent?.code) === '23514' && /fin_ordres_paiement_check/.test(msg)) {
    return err(403, 'Vous avez autorisé ce paiement : une autre personne de la caisse doit payer.', 'MEME_PERSONNE');
  }
  return achats.traduire(e);
};
const enTransaction = async (fn) => { try { return await sequelize.transaction(fn); } catch (e) { throw traduire(e); } };

const cts = (v) => Math.round(Number(v || 0) * 100);
const mt = (c) => (c / 100).toFixed(2);
const fmt = (v) => Math.round(Number(v || 0)).toLocaleString('fr-FR').replace(/[  ]/g, ' ');
const MOIS = ['Janvier', 'Fevrier', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Aout', 'Septembre', 'Octobre', 'Novembre', 'Decembre'];
const idNum = (v, quoi) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw err(400, `${quoi} invalide.`);
  return n;
};
const texte = (v, max, quoi, obligatoire = false) => {
  const s = String(v ?? '').trim();
  if (obligatoire && !s) throw err(400, `${quoi} : obligatoire.`);
  if (s.length > max) throw err(400, `${quoi} : ${max} caractères au plus.`);
  return s;
};
const directeur = (role) => role === 'directeur';
const exigerDirecteur = (role) => {
  if (!directeur(role)) throw err(403, 'Seul le directeur autorise ou retire le paiement d\'une facture fournisseur.', 'DIRECTEUR_SEUL');
};

// Ordres avec leur facture (NJ FINANCE ou NJ COMMERCIAL), le fournisseur et le mouvement payé.
const SELECT_ORDRE = `
  SELECT o.id::text AS id, o.facture_type, o.facture_id::text AS facture_id, o.montant, o.instructions, o.statut, o.motif,
         o.autorise_par, ua.username AS autorise_par_nom, o.autorise_le, o.traite_par, ut.username AS traite_par_nom, o.traite_le,
         o.mouvement_id::text AS mouvement_id, j.numero AS mouvement_numero, j.date::text AS mouvement_date,
         (j.annule_par_id IS NOT NULL) AS mouvement_annule, jo.code AS caisse_code, jo.nom AS caisse,
         coalesce(f.numero, cf.numero) AS numero, coalesce(f.reference, cf.reference_fournisseur) AS reference,
         coalesce(f.date_facture, cf.date_facture)::text AS date_facture, coalesce(f.date_echeance, cf.date_echeance)::text AS date_echeance,
         coalesce(f.total_ttc, cf.total_ttc) AS total_ttc, coalesce(f.objet, '') AS objet,
         t.id::text AS tiers_id, t.nom AS tiers_nom, t.nui AS tiers_nui, f.activite_id,
         fin_facture_reste(o.facture_type, o.facture_id) AS reste
    FROM fin_ordres_paiement o
    LEFT JOIN fin_factures f ON o.facture_type = 'fin' AND f.id = o.facture_id
    LEFT JOIN com_factures_fournisseurs cf ON o.facture_type = 'com_ff' AND cf.id = o.facture_id
    LEFT JOIN registre_tiers t ON t.id = coalesce(f.tiers_id, cf.fournisseur_id)
    LEFT JOIN users ua ON ua.id = o.autorise_par LEFT JOIN users ut ON ut.id = o.traite_par
    LEFT JOIN journal j ON j.id = o.mouvement_id LEFT JOIN journaux jo ON jo.id = j.journal_id`;
const STATUTS = { en_attente: 'À payer par la caisse', execute: 'Payé', refuse: 'Refusé par la caisse', annule: 'Retiré' };
const presenter = (o, userId) => ({ ...o, statut_libelle: STATUTS[o.statut], reste: mt(Math.max(cts(o.reste), 0)),
  autorise_par: undefined, traite_par: undefined, activite_id: undefined,
  par_moi: Boolean(userId && o.autorise_par === userId) });
const charger = async (tenantId, idBrut, transaction, verrou = false) => {
  const oid = idNum(idBrut, 'Ordre de paiement');
  if (verrou) await Q('SELECT id FROM fin_ordres_paiement WHERE id = :oid AND tenant_id = :tenantId FOR UPDATE', { oid, tenantId }, transaction);
  const [o] = await Q(`${SELECT_ORDRE} WHERE o.id = :oid AND o.tenant_id = :tenantId`, { oid, tenantId }, transaction);
  if (!o) throw err(404, 'Ordre de paiement introuvable.', 'ORDRE_INTROUVABLE');
  return o;
};
const tracer = (transaction, { tenantId, userId, action, id, v }) => X(
  `INSERT INTO audit_log (tenant_id, user_id, action, entite, entite_id, nouvelle_valeur)
   VALUES (:tenantId, :userId, :action, 'fin_ordres_paiement', :id, CAST(:v AS jsonb))`,
  { tenantId, userId, action, id: String(id), v: JSON.stringify(v) }, transaction);

// ── Factures à autoriser (directeur) ────────────────────────────────────────
// Factures fournisseurs non soldées, avec ce qui est déjà autorisé et en attente.
const aAutoriser = async ({ tenantId, role }) => {
  const ouvertes = await achats.facturesOuvertes(tenantId, {}, 'fournisseur');
  const attente = new Map((await Q(
    `SELECT facture_type || '-' || facture_id AS cle, sum(montant) AS montant, count(*)::int AS n
       FROM fin_ordres_paiement WHERE tenant_id = :tenantId AND statut = 'en_attente' GROUP BY 1`, { tenantId }))
    .map((r) => [r.cle, r]));
  const factures = ouvertes.map((f) => {
    const a = attente.get(`${f.origine}-${f.id}`);
    const autorise = a ? cts(a.montant) : 0;
    return { ...f, autorise: mt(autorise), ordres_en_attente: a ? a.n : 0, a_autoriser: mt(Math.max(cts(f.reste) - autorise, 0)) };
  });
  return {
    peut_autoriser: directeur(role), factures,
    totaux: { reste: mt(factures.reduce((t, f) => t + cts(f.reste), 0)), autorise: mt(factures.reduce((t, f) => t + cts(f.autorise), 0)),
      a_autoriser: mt(factures.reduce((t, f) => t + cts(f.a_autoriser), 0)) },
  };
};

const autoriser = async ({ tenantId, userId, role, body }) => {
  exigerDirecteur(role);
  const type = body?.facture_type === 'com_ff' ? 'com_ff' : 'fin';
  const fid = idNum(body?.facture_id, 'Facture');
  const instructions = texte(body?.instructions, 500, 'Instructions');
  const o = await enTransaction(async (t) => {
    let montant;
    if (body?.montant === undefined || body?.montant === null || body?.montant === '') {
      const [{ reste }] = await Q('SELECT fin_facture_reste(:type, :fid) AS reste', { type, fid }, t);
      const [{ att }] = await Q(`SELECT coalesce(sum(montant), 0) AS att FROM fin_ordres_paiement
                                  WHERE facture_type = :type AND facture_id = :fid AND statut = 'en_attente'`, { type, fid }, t);
      montant = Math.max(cts(reste) - cts(att), 0);
      if (montant <= 0) throw err(409, 'Rien à autoriser : la facture est réglée ou son reste est déjà autorisé.', 'ORDRE_PLAFOND');
    } else {
      const n = Number(String(body.montant).replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || n <= 0) throw err(400, 'Montant invalide.');
      montant = cts(n);
    }
    const [[r]] = await X(`INSERT INTO fin_ordres_paiement (tenant_id, facture_type, facture_id, montant, instructions, autorise_par)
                           SELECT :tenantId, :type, :fid, :montant, :instructions, :userId
                            WHERE EXISTS (SELECT 1 FROM fin_factures WHERE id = :fid AND tenant_id = :tenantId AND sens = 'fournisseur' AND :type = 'fin')
                               OR EXISTS (SELECT 1 FROM com_factures_fournisseurs WHERE id = :fid AND tenant_id = :tenantId AND :type = 'com_ff')
                           RETURNING id`, { tenantId, type, fid, montant: mt(montant), instructions, userId }, t);
    if (!r) throw err(404, 'Facture fournisseur introuvable.', 'FACTURE_INTROUVABLE');
    const ordre = await charger(tenantId, r.id, t);
    await tracer(t, { tenantId, userId, action: 'ORDRE_PAIEMENT_AUTORISE', id: r.id,
      v: { facture: ordre.numero, reference: ordre.reference, fournisseur: ordre.tiers_nom, montant: mt(montant) } });
    return ordre;
  });
  notifs.plusTard({ tenantId, auteurId: userId, destinataires: { permission: 'journal.create' }, type: 'paiement_autorise',
    titre: `Paiement autorisé : ${o.tiers_nom}, ${fmt(o.montant)} FCFA`,
    lignes: [`Le directeur a autorisé le paiement de la facture ${o.numero} (réf. ${o.reference}) de ${o.tiers_nom} : ${fmt(o.montant)} FCFA.`,
      ...(o.instructions ? [`Instructions : ${o.instructions}`] : []),
      'Payez le fournisseur puis validez la sortie dans Caisse Pro → Dépenses en attente ; le bon de sortie s\'imprime aussitôt.'],
    chemin: '/attente', refType: 'ordre_paiement', refId: o.id, rubrique: 'Achats' });
  return presenter(o, userId);
};

// Le directeur retire un paiement autorisé et pas encore payé.
const retirer = async ({ tenantId, userId, role, id, body }) => {
  exigerDirecteur(role);
  const motif = texte(body?.motif, 500, 'Motif', true);
  return enTransaction(async (t) => {
    const o = await charger(tenantId, id, t, true);
    if (o.statut !== 'en_attente') throw err(409, 'Ce paiement a déjà été traité.', 'ORDRE_TRAITE');
    await X(`UPDATE fin_ordres_paiement SET statut = 'annule', motif = :motif, traite_par = :userId, traite_le = NOW() WHERE id = :id`,
      { motif, userId, id: o.id }, t);
    await tracer(t, { tenantId, userId, action: 'ORDRE_PAIEMENT_RETIRE', id: o.id, v: { facture: o.numero, montant: o.montant, motif } });
    return { statut: 'annule' };
  });
};

// La caisse refuse (fournisseur absent, montant contesté…) : le directeur est prévenu.
const refuser = async ({ tenantId, userId, id, body }) => {
  const motif = texte(body?.motif, 500, 'Motif du refus', true);
  const o = await enTransaction(async (t) => {
    const x = await charger(tenantId, id, t, true);
    if (x.statut !== 'en_attente') throw err(409, 'Ce paiement a déjà été traité.', 'ORDRE_TRAITE');
    await X(`UPDATE fin_ordres_paiement SET statut = 'refuse', motif = :motif, traite_par = :userId, traite_le = NOW() WHERE id = :id`,
      { motif, userId, id: x.id }, t);
    await tracer(t, { tenantId, userId, action: 'ORDRE_PAIEMENT_REFUSE', id: x.id, v: { facture: x.numero, montant: x.montant, motif } });
    return x;
  });
  notifs.plusTard({ tenantId, auteurId: userId, destinataires: { role: 'directeur' }, type: 'paiement_refuse',
    titre: `Paiement refusé par la caisse : ${o.tiers_nom}`,
    lignes: [`La caisse a refusé le paiement de la facture ${o.numero} (${fmt(o.montant)} FCFA) : ${motif}`],
    chemin: `/finance/achats/${o.facture_type}/${o.facture_id}`, refType: 'ordre_paiement', refId: o.id, rubrique: 'Achats' });
  return { statut: 'refuse' };
};

const lister = async ({ tenantId, userId, query }) => {
  const statut = Object.keys(STATUTS).includes(query?.statut) ? query.statut : null;
  const rows = await Q(`${SELECT_ORDRE} WHERE o.tenant_id = :tenantId AND (CAST(:statut AS TEXT) IS NULL OR o.statut = :statut)
                         ORDER BY (o.statut = 'en_attente') DESC, o.autorise_le DESC LIMIT 500`, { tenantId, statut });
  const ordres = rows.map((o) => presenter(o, userId));
  const attente = ordres.filter((o) => o.statut === 'en_attente');
  // Pour le paiement par la caisse : caisses et banques, rubriques de dépense.
  const [journaux, rubriques] = await Promise.all([
    Q('SELECT id::text AS id, code, nom, type FROM journaux WHERE tenant_id = :tenantId AND actif ORDER BY ordre, code', { tenantId }),
    Q(`SELECT code, intitule FROM rubriques WHERE tenant_id = :tenantId AND type = 'depense' AND coalesce(actif, true)
         AND NOT coalesce(est_virement_interne, false) ORDER BY code`, { tenantId }),
  ]);
  return { ordres, en_attente: attente.length, total_en_attente: mt(attente.reduce((t, o) => t + cts(o.montant), 0)), journaux, rubriques };
};
const compter = async (tenantId) => {
  const [{ n }] = await Q(`SELECT count(*)::int AS n FROM fin_ordres_paiement WHERE tenant_id = :tenantId AND statut = 'en_attente'`, { tenantId });
  return { count: n };
};
const pourFacture = async (tenantId, type, fid) => (await Q(
  `${SELECT_ORDRE} WHERE o.tenant_id = :tenantId AND o.facture_type = :type AND o.facture_id = :fid ORDER BY o.id`, { tenantId, type, fid }))
  .map((o) => presenter(o));

// ── Paiement par la caisse ──────────────────────────────────────────────────
/** Appelé par la saisie de caisse (journal.controller) quand le corps porte ordre_paiement_id. */
const lienCaisse = async (tenantId, ordreId, { entree, sortie, userId }) => {
  const o = await charger(tenantId, ordreId);
  if (Number(entree) > 0 || !(Number(sortie) > 0)) throw err(400, 'Le paiement d\'une facture est une sortie de caisse ou de banque.', 'SAISIE');
  if (o.statut !== 'en_attente') throw err(409, 'Ce paiement a déjà été traité.', 'ORDRE_TRAITE');
  if (cts(sortie) !== cts(o.montant)) throw err(409, `La sortie doit être de ${fmt(o.montant)} FCFA, le montant autorisé.`, 'ORDRE_MONTANT');
  if (o.autorise_par && o.autorise_par === userId) throw err(403, 'Vous avez autorisé ce paiement : une autre personne de la caisse doit payer.', 'MEME_PERSONNE');
  return { ordreId: Number(o.id), factureType: o.facture_type, factureId: Number(o.facture_id), montant: o.montant,
    tiersId: o.tiers_id ? Number(o.tiers_id) : null, activiteId: o.activite_id ? Number(o.activite_id) : null };
};
/** Dans la transaction de la saisie : la sortie règle la facture et l'ordre passe « payé ». */
const relierMouvement = async (tenantId, lien, journalId, userId, transaction) => {
  await X(`INSERT INTO fin_reglement_affectations (tenant_id, mouvement_id, facture_type, facture_id, montant, cree_par)
           VALUES (:tenantId, :journalId, :type, :fid, :montant, :userId)`,
  { tenantId, journalId, type: lien.factureType, fid: lien.factureId, montant: lien.montant, userId }, transaction);
  const [, meta] = await X(`UPDATE fin_ordres_paiement SET statut = 'execute', mouvement_id = :journalId, traite_par = :userId, traite_le = NOW()
                             WHERE id = :oid AND tenant_id = :tenantId AND statut = 'en_attente'`,
  { journalId, userId, oid: lien.ordreId, tenantId }, transaction);
  if (meta.rowCount !== 1) throw err(409, 'Ce paiement vient d\'être traité par quelqu\'un d\'autre.', 'ORDRE_TRAITE');
  await tracer(transaction, { tenantId, userId, action: 'ORDRE_PAIEMENT_EXECUTE', id: lien.ordreId, v: { mouvement_id: String(journalId), montant: lien.montant } });
};

// `creerMouvement(corps)` appelle POST /api/journal pour la même personne (période,
// ordre chronologique, solde) ; le lien à la facture est posé dans sa transaction.
const payer = async ({ tenantId, userId, id, body, creerMouvement }) => {
  const o = await charger(tenantId, id);
  if (o.statut !== 'en_attente') throw err(409, 'Ce paiement a déjà été traité.', 'ORDRE_TRAITE');
  if (o.autorise_par && o.autorise_par === userId) throw err(403, 'Vous avez autorisé ce paiement : une autre personne de la caisse doit payer.', 'MEME_PERSONNE');
  const journalId = idNum(body?.journal_id, 'Caisse ou banque');
  const rubrique = texte(body?.rubrique_code, 40, 'Rubrique', true);
  const jour = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.date || '')) ? body.date : new Date().toISOString().slice(0, 10);
  const [r] = await Q('SELECT type FROM rubriques WHERE tenant_id = :tenantId AND code = :rubrique', { tenantId, rubrique });
  if (!r || r.type !== 'depense') throw err(400, 'Choisissez une rubrique de dépense pour ce paiement.', 'RUBRIQUE');
  const [j] = await Q('SELECT id FROM journaux WHERE id = :journalId AND tenant_id = :tenantId AND actif', { journalId, tenantId });
  if (!j) throw err(400, 'Caisse ou banque introuvable.', 'CAISSE');
  const res = await creerMouvement({
    date: jour, mois: MOIS[Number(jour.slice(5, 7)) - 1], annee: Number(jour.slice(0, 4)), journal_id: journalId, rubrique_code: rubrique,
    intitule: `Règlement facture ${o.numero} (réf. ${o.reference})`.slice(0, 200),
    objet: texte(body?.reference_paiement, 200, 'Référence du paiement') || o.objet || '', beneficiaire: o.tiers_nom, tiers_id: o.tiers_id,
    nui: o.tiers_nui || '', entree: 0, sortie: Number(o.montant), ordre_paiement_id: o.id,
    ...(o.activite_id ? { activite_id: o.activite_id } : {}),
  });
  if (res.status !== 201 || !res.data?.id) {
    throw err(res.status >= 400 && res.status < 600 ? res.status : 400, res.data?.error || 'La caisse a refusé ce mouvement.', res.data?.code);
  }
  // Écritures de caisse : la part réglée passe au compte du fournisseur (F3).
  await generation.synchroniser({ tenantId, userId, force: true });
  return { mouvement_id: String(res.data.id), numero: res.data.numero, ordre_id: o.id, statut: 'execute' };
};

/** Bon de sortie de caisse : signé par la caissière et par le fournisseur (« reçu la somme »). */
const bonPdf = async (tenantId, id) => {
  const o = await charger(tenantId, id);
  if (o.statut !== 'execute') throw err(409, 'Le bon de sortie s\'imprime une fois le paiement fait par la caisse.', 'ORDRE_NON_EXECUTE');
  const { dateFr, montantEnLettres, COULEURS } = require('../commercial/bc_pdf.service');
  const mp = require('../commercial/ventes_pdf.service');
  const s = await require('../entreprise.service').identitePour(tenantId, null);
  const numero = `N° ${o.mouvement_numero}`;
  const { doc, fin } = mp.nouveauDoc(`Bon de sortie ${numero}`, s);
  const m = (v) => fmt(v);
  const d = (x) => dateFr(String(x?.toISOString ? x.toISOString() : x).slice(0, 10));
  let y = mp.entete(doc, s, 'BON DE SORTIE DE CAISSE', numero, [
    `Date : ${dateFr(o.mouvement_date)}`, `Caisse : ${o.caisse}${o.caisse_code ? ` (${o.caisse_code})` : ''}`, 'Montants en FCFA']);
  y = mp.boites(doc, y, ['Bénéficiaire (fournisseur)', [o.tiers_nom || '—', o.tiers_nui ? `NIU : ${o.tiers_nui}` : '']],
    ['Facture réglée', [`${o.numero} — réf. ${o.reference}`, `Du ${dateFr(o.date_facture)} · TTC ${m(o.total_ttc)}`]]);
  y = mp.tableau(doc, y, [['Facture', 90, 'left'], ['Objet', 325, 'left'], ['Montant', 100, 'right']],
    [[o.numero, `${o.objet || `Règlement de la facture ${o.reference}`}${o.instructions ? `\n${o.instructions}` : ''}`, m(o.montant)]]);
  const lettres = montantEnLettres(o.montant, 'XAF');
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a')
    .text(`Arrêté le présent bon à la somme de ${lettres.charAt(0).toUpperCase()}${lettres.slice(1)}.`, 40, y + 12, { width: 515 });
  doc.font('Helvetica').fontSize(8.3).fillColor('#475569').text([
    `Paiement autorisé par ${o.autorise_par_nom || '—'} (directeur) le ${d(o.autorise_le)}.`,
    `Payé par ${o.traite_par_nom || '—'} (caisse) le ${d(o.traite_le)}.`,
  ].join('\n'), 40, doc.y + 6, { width: 515, lineGap: 1 });
  y = doc.y + 18;
  if (y > 650) { doc.addPage(); y = 50; }
  const wZ = (515 - 24) / 3;
  mp.zoneSignature(doc, 40, y, wZ, 92, `Le caissier / la caissière — ${o.traite_par_nom || ''}\nfonds remis`);
  mp.zoneSignature(doc, 40 + wZ + 12, y, wZ, 92, 'Le fournisseur — « reçu la somme ci-dessus », date et signature');
  mp.zoneSignature(doc, 40 + 2 * (wZ + 12), y, wZ, 92, `Le directeur — ${o.autorise_par_nom || ''}\nvisa`);
  doc.fillColor(COULEURS.GRIS);
  mp.finaliser(doc, s, numero, o.mouvement_annule ? 'MOUVEMENT ANNULÉ' : '');
  return { contenu: await fin, nom: `bon-de-sortie-${String(o.mouvement_numero).replace(/[^\w-]/g, '_')}.pdf` };
};

// ── Dettes fournisseurs : total, par fournisseur, factures non payées ───────
// Règlements d'une liste de factures fournisseurs : sorties de caisse ou de banque non
// annulées, et règlements hors caisse validés (tiers payeur, compensation…).
const reglementsDe = async (tenantId) => {
  const rows = await Q(
    `SELECT a.facture_type || '-' || a.facture_id AS cle, a.montant, j.date::text AS date, jo.code || '-' || j.numero AS piece,
            'caisse' AS mode, coalesce(nullif(j.objet, ''), j.intitule) AS libelle
       FROM fin_reglement_affectations a JOIN journal j ON j.id = a.mouvement_id JOIN journaux jo ON jo.id = j.journal_id
      WHERE a.tenant_id = :tenantId AND j.annule_par_id IS NULL
     UNION ALL
     SELECT h.facture_type || '-' || h.facture_id, h.montant, h.date_reglement::text, h.compte,
            h.nature, coalesce(nullif(h.reference, ''), h.motif)
       FROM fin_reglements_hors_caisse h WHERE h.tenant_id = :tenantId AND h.statut = 'valide'
      ORDER BY 3, 4`, { tenantId });
  const parFacture = new Map();
  for (const r of rows) {
    if (!parFacture.has(r.cle)) parFacture.set(r.cle, []);
    parFacture.get(r.cle).push({ date: r.date, piece: r.piece, montant: r.montant, libelle: r.libelle,
      mode: r.mode === 'caisse' ? 'Caisse / banque' : r.mode === 'tiers_payeur' ? 'Tiers payeur' : 'Hors caisse' });
  }
  return parFacture;
};

// ── Dettes fournisseurs : total, par fournisseur, factures non payées et payées ──
// Les factures non payées sont toutes reprises (la dette n'a pas de période) ; les
// factures déjà payées sont celles datées dans la période choisie (année en cours par défaut).
const dettes = async ({ tenantId, query = {} }) => {
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const an = new Date().getFullYear();
  const du = ISO.test(String(query.du || '')) ? query.du : `${an}-01-01`;
  const au = ISO.test(String(query.au || '')) ? query.au : `${an}-12-31`;
  const { factures, totaux } = await aAutoriser({ tenantId, role: null });
  const { factures: periode } = await achats.lister(tenantId, { du, au });
  const payees = periode.filter((f) => f.type === 'facture' && f.statut === 'validee' && f.impute && f.reste !== null && cts(f.reste) <= 0);
  const reglements = await reglementsDe(tenantId);
  const jour = new Date().toISOString().slice(0, 10);
  const parTiers = new Map();
  const groupe = (f) => {
    if (!parTiers.has(f.tiers_id)) {
      parTiers.set(f.tiers_id, { tiers_id: f.tiers_id, tiers_nom: f.tiers_nom, nombre: 0, total_ttc: 0, reste: 0, echu: 0, autorise: 0,
        nombre_payees: 0, paye_periode: 0, factures: [], payees: [] });
    }
    return parTiers.get(f.tiers_id);
  };
  const ligne = (f) => ({ origine: f.origine, id: f.id, numero: f.numero, reference: f.reference, date_facture: f.date_facture, date_echeance: f.date_echeance,
    objet: f.objet, categorie: f.categorie, total_ttc: f.total_ttc, paye: mt(cts(f.total_ttc) - Math.max(cts(f.reste), 0)), reste: f.reste,
    reglements: reglements.get(`${f.origine}-${f.id}`) || [] });
  for (const f of factures) {
    const g = groupe(f);
    g.nombre += 1;
    g.total_ttc += cts(f.total_ttc); g.reste += cts(f.reste); g.autorise += cts(f.autorise);
    if (f.date_echeance && f.date_echeance < jour) g.echu += cts(f.reste);
    g.factures.push({ ...ligne(f), autorise: f.autorise, echue: f.echue, jours_retard: f.jours_retard });
  }
  for (const f of payees) {
    const g = groupe(f);
    const l = ligne(f);
    g.nombre_payees += 1; g.paye_periode += cts(l.paye);
    g.payees.push({ ...l, paye_le: l.reglements.length ? l.reglements[l.reglements.length - 1].date : null });
  }
  const fournisseurs = [...parTiers.values()]
    .map((g) => ({ ...g, total_ttc: mt(g.total_ttc), reste: mt(g.reste), echu: mt(g.echu), autorise: mt(g.autorise), paye_periode: mt(g.paye_periode) }))
    .sort((a, b) => cts(b.reste) - cts(a.reste) || a.tiers_nom.localeCompare(b.tiers_nom));
  return { au: jour, periode: { du, au }, total: totaux.reste, echu: mt(fournisseurs.reduce((t, g) => t + cts(g.echu), 0)), autorise: totaux.autorise,
    nombre_factures: factures.length, nombre_payees: payees.length, paye_periode: mt(fournisseurs.reduce((t, g) => t + cts(g.paye_periode), 0)), fournisseurs };
};

module.exports = { traduire, aAutoriser, autoriser, retirer, refuser, lister, compter, pourFacture, lienCaisse, relierMouvement, payer, bonPdf, dettes };
