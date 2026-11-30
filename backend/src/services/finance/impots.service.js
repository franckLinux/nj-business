'use strict';
// NJ FINANCE — État des impôts payés (migration 089, 30/11/2026).
//
// Décision de Franck : état des impôts payés par la caisse ou la banque, REMPLI
// PAR LE CLIENT. Registre déclaratif : impôt, période concernée (mois, ou année
// pour un impôt annuel), date, montant, caisse ou banque, référence de la
// quittance, pièce. Il peut être relié au mouvement de caisse ou de banque déjà
// saisi (un virement peut régler plusieurs impôts, jamais au-delà de son montant).
// Le registre n'écrit rien en comptabilité : l'écriture est celle du mouvement.
const fs = require('fs');
const { sequelize } = require('../../models');
const { userHasPermission } = require('../permission.service');
const pv = require('../pv_storage.service');

const T = sequelize.QueryTypes;
const Q = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: T.SELECT, transaction });
const X = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction });
const n = (v) => Number(v || 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

class ErreurImpots extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const err = (status, message, code) => new ErreurImpots(status, message, code);

// Impôts proposés au premier passage ; le client les complète ou les désactive.
const STANDARD = [
  ['TVA', 'TVA reversée'], ['IRPP', 'IRPP retenu sur salaires'], ['ACOMPTE_IS', 'Acomptes d\'impôt sur les sociétés'],
  ['IS', 'Impôt sur les sociétés (solde)'], ['PRECOMPTE', 'Précomptes et retenues à la source'], ['PATENTE', 'Patente'],
  ['FONCIER', 'Taxe foncière'], ['ENREG', 'Droits d\'enregistrement et timbre'], ['CNPS', 'Cotisations sociales (CNPS)'],
  ['AUTRE', 'Autres impôts et taxes'],
];

const texte = (v, max, quoi, { obligatoire = false } = {}) => {
  const s = String(v ?? '').trim();
  if (obligatoire && !s) throw err(400, `${quoi} : obligatoire.`, 'SAISIE');
  if (s.length > max) throw err(400, `${quoi} : ${max} caractères au plus.`, 'SAISIE');
  return s;
};
const entier = (v, quoi, min, max, { obligatoire = true } = {}) => {
  if ((v === undefined || v === null || v === '') && !obligatoire) return null;
  const x = Number(v);
  if (!Number.isInteger(x) || x < min || x > max) throw err(400, `${quoi} invalide.`, 'SAISIE');
  return x;
};

const droits = async (req) => {
  const ctx = { tenantId: req.tenantId, userId: req.user.id, role: req.user.role };
  const [voir, saisir] = await Promise.all([userHasPermission(ctx, 'finance.impots.voir'), userHasPermission(ctx, 'finance.impots.saisir')]);
  if (!voir && !saisir) throw err(403, 'Permission requise : voir l\'état des impôts payés.', 'IMPOTS_INTERDIT');
  return { voir: true, saisir, directeur: req.user.role === 'directeur' };
};
const exigerSaisie = (d) => { if (!d.saisir) throw err(403, 'Permission requise : remplir l\'état des impôts payés.', 'IMPOTS_INTERDIT'); };

const assurerTypes = async (tenantId) => {
  const [{ nb }] = await Q('SELECT count(*)::int AS nb FROM fin_impots_types WHERE tenant_id = :t', { t: tenantId });
  if (nb > 0) return;
  await sequelize.transaction(async (t) => {
    let ordre = 0;
    for (const [code, libelle] of STANDARD) {
      ordre += 1;
      await X(`INSERT INTO fin_impots_types (tenant_id, code, libelle, ordre) VALUES (:t, :code, :libelle, :ordre)
               ON CONFLICT (tenant_id, code) DO NOTHING`, { t: tenantId, code, libelle, ordre }, t);
    }
  });
};

const SELECT_PAIEMENT = `
  SELECT p.id::text AS id, p.impot_id::text AS impot_id, it.libelle AS impot, it.code AS impot_code, p.annee, p.mois,
         p.date_paiement::text AS date_paiement, p.montant, p.mode, p.journal_id::text AS journal_id, jo.code AS journal_code,
         jo.nom AS journal_nom, p.mouvement_id::text AS mouvement_id, j.numero AS mouvement_numero, coalesce(j.annule, false) AS mouvement_annule,
         p.reference, p.observation, p.fichier_nom, (p.fichier_chemin IS NOT NULL) AS a_piece, p.saisi_par, u.username AS saisi_par_nom, p.saisi_le
    FROM fin_impots_paiements p JOIN fin_impots_types it ON it.id = p.impot_id
    LEFT JOIN journaux jo ON jo.id = p.journal_id LEFT JOIN journal j ON j.id = p.mouvement_id
    LEFT JOIN users u ON u.id = p.saisi_par`;

const etat = async (req) => {
  const d = await droits(req);
  await assurerTypes(req.tenantId);
  const annee = entier(req.query.annee || new Date().getFullYear(), 'Année', 2000, 2100);
  const [types, paiements, journaux] = await Promise.all([
    Q(`SELECT id::text AS id, code, libelle, ordre, actif FROM fin_impots_types WHERE tenant_id = :t ORDER BY ordre, libelle`, { t: req.tenantId }),
    Q(`${SELECT_PAIEMENT} WHERE p.tenant_id = :t AND p.annee = :a ORDER BY p.date_paiement DESC, p.id DESC`, { t: req.tenantId, a: annee }),
    Q(`SELECT id::text AS id, code, nom, type FROM journaux WHERE tenant_id = :t AND actif ORDER BY code`, { t: req.tenantId }),
  ]);
  // Grille : une ligne par impôt, une colonne par mois (période concernée) + annuel.
  const grille = types.map((ty) => {
    const lignes = paiements.filter((p) => p.impot_id === ty.id);
    const mois = Array.from({ length: 12 }, (_, i) => r2(lignes.filter((p) => p.mois === i + 1).reduce((s, p) => s + n(p.montant), 0)));
    const annuel = r2(lignes.filter((p) => !p.mois).reduce((s, p) => s + n(p.montant), 0));
    return { impot_id: ty.id, impot: ty.libelle, actif: ty.actif, mois, annuel, total: r2(mois.reduce((s, v) => s + v, 0) + annuel) };
  }).filter((g) => g.total > 0 || g.actif);
  const totalMois = Array.from({ length: 12 }, (_, i) => r2(grille.reduce((s, g) => s + g.mois[i], 0)));
  const totalAnnuel = r2(grille.reduce((s, g) => s + g.annuel, 0));
  const parMode = {};
  for (const p of paiements) parMode[p.mode] = r2((parMode[p.mode] || 0) + n(p.montant));
  return {
    annee, types, journaux, droits: d,
    paiements: paiements.map(({ saisi_par: sp, ...p }) => ({ ...p, montant: n(p.montant), modifiable: d.saisir && (sp === req.user.id || d.directeur) })),
    grille, total_mois: totalMois, total_annuel: totalAnnuel, total: r2(totalMois.reduce((s, v) => s + v, 0) + totalAnnuel), par_mode: parMode,
  };
};

// Sorties de la caisse ou de la banque proches de la date, avec la part non encore reliée.
const mouvementsCandidats = async (req) => {
  await droits(req);
  const journalId = entier(req.query.journal_id, 'Caisse ou banque', 1, Number.MAX_SAFE_INTEGER);
  const date = ISO.test(String(req.query.date || '')) ? req.query.date : new Date().toISOString().slice(0, 10);
  const sauf = /^\d+$/.test(String(req.query.sauf || '')) ? req.query.sauf : null;
  const rows = await Q(
    `SELECT j.id::text AS id, j.numero, j.date::text AS date, j.sortie, coalesce(j.intitule, '') AS intitule, coalesce(j.beneficiaire, '') AS beneficiaire,
            j.rubrique_code, (SELECT coalesce(sum(p.montant), 0) FROM fin_impots_paiements p
                               WHERE p.mouvement_id = j.id AND (CAST(:sauf AS BIGINT) IS NULL OR p.id <> CAST(:sauf AS BIGINT))) AS deja
       FROM journal j
      WHERE j.tenant_id = :t AND j.journal_id = :jid AND coalesce(j.sortie, 0) > 0 AND NOT coalesce(j.annule, false)
        AND j.annulation_de_id IS NULL AND j.date BETWEEN CAST(:d AS DATE) - 45 AND CAST(:d AS DATE) + 15
      ORDER BY abs(j.date - CAST(:d AS DATE)), j.id DESC LIMIT 60`, { t: req.tenantId, jid: journalId, d: date, sauf });
  return rows.map((r) => ({ ...r, sortie: n(r.sortie), deja: n(r.deja), disponible: r2(n(r.sortie) - n(r.deja)) })).filter((r) => r.disponible > 0);
};

const lireSaisie = async (req, b, t, sauf = null) => {
  const [ty] = await Q('SELECT id FROM fin_impots_types WHERE id = :i AND tenant_id = :t', { i: entier(b.impot_id, 'Impôt', 1, Number.MAX_SAFE_INTEGER), t: req.tenantId }, t);
  if (!ty) throw err(400, 'Impôt introuvable.', 'SAISIE');
  const date = String(b.date_paiement || '').trim();
  if (!ISO.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw err(400, 'Date du paiement invalide.', 'SAISIE');
  const montant = r2(String(b.montant ?? '').replace(/[\s  ]/g, '').replace(',', '.'));
  if (!(montant > 0)) throw err(400, 'Montant invalide.', 'SAISIE');
  const mode = ['caisse', 'banque', 'autre'].includes(b.mode) ? b.mode : null;
  if (!mode) throw err(400, 'Mode de paiement : caisse, banque ou autre.', 'SAISIE');
  let journalId = null; let mouvementId = null;
  if (mode !== 'autre') {
    journalId = entier(b.journal_id, 'Caisse ou banque', 1, Number.MAX_SAFE_INTEGER);
    const [jo] = await Q('SELECT id, type FROM journaux WHERE id = :j AND tenant_id = :t', { j: journalId, t: req.tenantId }, t);
    if (!jo) throw err(400, 'Caisse ou banque introuvable.', 'SAISIE');
    if (b.mouvement_id) {
      mouvementId = entier(b.mouvement_id, 'Mouvement', 1, Number.MAX_SAFE_INTEGER);
      await X('SELECT pg_advisory_xact_lock(hashtext(:k))', { k: `impots_mouvement:${mouvementId}` }, t);
      const [mv] = await Q(`SELECT id, sortie, coalesce(annule, false) AS annule, annulation_de_id FROM journal
                             WHERE id = :m AND tenant_id = :t AND journal_id = :j`, { m: mouvementId, t: req.tenantId, j: journalId }, t);
      if (!mv || !(n(mv.sortie) > 0) || mv.annule || mv.annulation_de_id) {
        throw err(400, 'Le mouvement choisi n\'est pas une sortie valide de cette caisse ou banque.', 'MOUVEMENT');
      }
      const [{ deja }] = await Q(`SELECT coalesce(sum(montant), 0) AS deja FROM fin_impots_paiements
                                   WHERE mouvement_id = :m AND (CAST(:sauf AS BIGINT) IS NULL OR id <> CAST(:sauf AS BIGINT))`, { m: mouvementId, sauf }, t);
      if (montant > r2(n(mv.sortie) - n(deja)) + 0.004) {
        throw err(409, `Le mouvement ne couvre que ${Math.round(n(mv.sortie) - n(deja)).toLocaleString('fr-FR')} FCFA d'impôts encore.`, 'MOUVEMENT');
      }
    }
  }
  return {
    impot_id: ty.id, annee: entier(b.annee, 'Année', 2000, 2100), mois: entier(b.mois, 'Mois', 1, 12, { obligatoire: false }),
    date_paiement: date, montant, mode, journal_id: journalId, mouvement_id: mouvementId,
    reference: texte(b.reference, 100, 'Référence de la quittance'), observation: texte(b.observation, 500, 'Observation'),
  };
};
const lireFichier = (b) => {
  if (!b.data_base64) return null;
  try { return pv.preparer({ nom_fichier: b.nom_fichier, data_base64: b.data_base64 }); } catch (e) {
    throw err(e.status || 400, e.message.replace(/PV/g, 'quittance'), 'FICHIER');
  }
};

const enregistrer = async (req, id = null) => {
  const d = await droits(req);
  exigerSaisie(d);
  const b = req.body || {};
  const fichier = lireFichier(b);
  const pid = id ? entier(id, 'Paiement', 1, Number.MAX_SAFE_INTEGER) : null;
  const r = await sequelize.transaction(async (t) => {
    if (pid) {
      const [p] = await Q('SELECT id, saisi_par FROM fin_impots_paiements WHERE id = :p AND tenant_id = :t FOR UPDATE', { p: pid, t: req.tenantId }, t);
      if (!p) throw err(404, 'Paiement introuvable.', 'INTROUVABLE');
      if (p.saisi_par !== req.user.id && !d.directeur) throw err(403, 'Seuls son auteur et le directeur modifient ce paiement.', 'AUTEUR_SEUL');
    }
    const s = await lireSaisie(req, b, t, pid);
    let rid = pid;
    if (pid) {
      await X(`UPDATE fin_impots_paiements SET impot_id = :impot_id, annee = :annee, mois = :mois, date_paiement = :date_paiement, montant = :montant,
                      mode = :mode, journal_id = :journal_id, mouvement_id = :mouvement_id, reference = :reference, observation = :observation,
                      modifie_par = :u, modifie_le = NOW() WHERE id = :id`, { ...s, u: req.user.id, id: pid }, t);
    } else {
      const [[x]] = await X(`INSERT INTO fin_impots_paiements (tenant_id, impot_id, annee, mois, date_paiement, montant, mode, journal_id, mouvement_id,
                                                              reference, observation, saisi_par)
                             VALUES (:t, :impot_id, :annee, :mois, :date_paiement, :montant, :mode, :journal_id, :mouvement_id, :reference, :observation, :u)
                             RETURNING id`, { ...s, t: req.tenantId, u: req.user.id }, t);
      rid = x.id;
    }
    if (fichier) {
      const chemin = await pv.enregistrer(req.tenantId, 'impots', rid, fichier);
      await X('UPDATE fin_impots_paiements SET fichier_chemin = :c, fichier_nom = :nom, mime = :mime, sha256 = :sha WHERE id = :id',
        { c: chemin, nom: fichier.nom, mime: fichier.mime, sha: fichier.sha256, id: rid }, t);
    }
    await X(`INSERT INTO audit_log (tenant_id, user_id, action, entite, entite_id, nouvelle_valeur)
             VALUES (:t, :u, :a, 'fin_impots_paiements', :id, CAST(:v AS jsonb))`,
    { t: req.tenantId, u: req.user.id, a: pid ? 'IMPOT_MODIFIE' : 'IMPOT_SAISI', id: String(rid), v: JSON.stringify(s) }, t);
    return String(rid);
  });
  const [p] = await Q(`${SELECT_PAIEMENT} WHERE p.id = :id`, { id: r });
  return { ...p, montant: n(p.montant), saisi_par: undefined };
};

const supprimer = async (req, id) => {
  const d = await droits(req);
  exigerSaisie(d);
  const pid = entier(id, 'Paiement', 1, Number.MAX_SAFE_INTEGER);
  return sequelize.transaction(async (t) => {
    const [p] = await Q('SELECT * FROM fin_impots_paiements WHERE id = :p AND tenant_id = :t FOR UPDATE', { p: pid, t: req.tenantId }, t);
    if (!p) throw err(404, 'Paiement introuvable.', 'INTROUVABLE');
    if (p.saisi_par !== req.user.id && !d.directeur) throw err(403, 'Seuls son auteur et le directeur retirent ce paiement.', 'AUTEUR_SEUL');
    await X('DELETE FROM fin_impots_paiements WHERE id = :p', { p: pid }, t);
    await X(`INSERT INTO audit_log (tenant_id, user_id, action, entite, entite_id, ancienne_valeur)
             VALUES (:t, :u, 'IMPOT_RETIRE', 'fin_impots_paiements', :id, CAST(:v AS jsonb))`,
    { t: req.tenantId, u: req.user.id, id: String(pid), v: JSON.stringify({ impot_id: p.impot_id, annee: p.annee, mois: p.mois, montant: p.montant, reference: p.reference }) }, t);
    return { supprime: true };
  });
};

const enregistrerType = async (req, id = null) => {
  const d = await droits(req);
  exigerSaisie(d);
  const b = req.body || {};
  const code = String(b.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_]{1,16}$/.test(code)) throw err(400, 'Code : lettres majuscules, chiffres et _ (16 au plus).', 'SAISIE');
  const champs = { code, libelle: texte(b.libelle, 120, 'Libellé', { obligatoire: true }), ordre: Number.isInteger(Number(b.ordre)) ? Number(b.ordre) : 0,
    actif: b.actif === undefined ? true : Boolean(b.actif) };
  try {
    if (id) {
      const [, meta] = await X(`UPDATE fin_impots_types SET code = :code, libelle = :libelle, ordre = :ordre, actif = :actif, modifie_par = :u, modifie_le = NOW()
                                 WHERE id = :id AND tenant_id = :t`, { ...champs, u: req.user.id, id: entier(id, 'Impôt', 1, Number.MAX_SAFE_INTEGER), t: req.tenantId });
      if (meta.rowCount !== 1) throw err(404, 'Impôt introuvable.', 'INTROUVABLE');
      return { id: String(id) };
    }
    const [[x]] = await X(`INSERT INTO fin_impots_types (tenant_id, code, libelle, ordre, actif, modifie_par) VALUES (:t, :code, :libelle, :ordre, :actif, :u) RETURNING id`,
      { ...champs, t: req.tenantId, u: req.user.id });
    return { id: String(x.id) };
  } catch (e) {
    if (/uq_fin_impots_types/.test(e?.original?.message || '')) throw err(409, `Le code ${code} existe déjà.`, 'DOUBLON');
    throw e;
  }
};

const piece = async (req, id) => {
  await droits(req);
  const [p] = await Q('SELECT fichier_chemin, fichier_nom, mime FROM fin_impots_paiements WHERE id = :p AND tenant_id = :t',
    { p: entier(id, 'Paiement', 1, Number.MAX_SAFE_INTEGER), t: req.tenantId });
  if (!p?.fichier_chemin) throw err(404, 'Aucune quittance pour ce paiement.', 'FICHIER_ABSENT');
  const chemin = pv.cheminComplet(p.fichier_chemin);
  try { await fs.promises.access(chemin, fs.constants.R_OK); } catch (e) {
    throw err(410, `La quittance est introuvable sur le serveur (${e.code}).`, 'FICHIER_ABSENT');
  }
  return { chemin, nom: p.fichier_nom || 'quittance', mime: p.mime || 'application/octet-stream' };
};

module.exports = { etat, mouvementsCandidats, enregistrer, supprimer, enregistrerType, piece, ErreurImpots };
