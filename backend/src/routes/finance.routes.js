'use strict';
// NJ FINANCE — routes sous /api/finance (module « caisse », préfixe ajouté par la 075).
// tenantGuard bloque ces routes si le module n'est pas activé ; chaque route
// exige en plus sa permission. Lot F4 : clients et fournisseurs.
const router = require('express').Router();
const { authGuard } = require('../middleware/auth');
const { tenantGuard } = require('../middleware/tenant');
const { requirePermission } = require('../middleware/permission');
const c = require('../controllers/finance.controller');

const { requireAnyPermission } = require('../middleware/permission');
const config = require('../services/finance/config.service');

const P = (code) => [authGuard, tenantGuard, requirePermission(code)];
// Lecture du paramétrage : quiconque paramètre ou facture (achats et ventes viendront aux lots F6 et F8).
const LIRE_CONFIG = [authGuard, tenantGuard, requireAnyPermission('finance.config.facturation', 'finance.tiers.voir')];
const CONFIG = P('finance.config.facturation');

router.get ('/tiers',               ...P('finance.tiers.voir'),  c.getTiers);
router.post('/tiers',               ...P('finance.tiers.gerer'), c.postTiers);
router.get ('/tiers/:id',           ...P('finance.tiers.voir'),  c.getFiche);
router.put ('/tiers/:id',           ...P('finance.tiers.gerer'), c.putTiers);
router.get ('/tiers/:id/releve',    ...P('finance.tiers.voir'),  c.getReleve);
router.get ('/tiers/:id/caisse',    ...P('finance.tiers.voir'),  c.getCaisseTiers);
router.get ('/creances',            ...P('finance.tiers.voir'),  c.getCreances);
router.get ('/dettes',              ...P('finance.tiers.voir'),  c.getDettes);

router.get ('/config',                    ...LIRE_CONFIG, c.getConfig);
router.get ('/config/comptes',            ...LIRE_CONFIG, c.getComptes);
router.post('/config/initialiser',        ...CONFIG, c.postInitConfig);
router.put ('/config/sequences',          ...CONFIG, c.putSequence);
for (const [chemin, fn] of [['categories', config.enregistrerCategorie], ['familles', config.enregistrerFamille],
  ['prestations', config.enregistrerPrestation], ['modes-reglement', config.enregistrerMode], ['taxes', config.enregistrerTaxe]]) {
  router.post(`/config/${chemin}`,     ...CONFIG, c.enregistrer(fn, 201));
  router.put (`/config/${chemin}/:id`, ...CONFIG, c.enregistrer(fn));
}

// Achats (lot F6) : factures fournisseurs NJ FINANCE + factures validées de NJ COMMERCIAL.
const VOIR_ACHATS = P('finance.achats.voir');
const SAISIR = P('finance.achats.saisir');
const VALIDER = P('finance.achats.valider');
const AFFECTER = P('finance.reglements.affecter');
// La caisse relie une sortie aux factures à la saisie : la liste des factures ouvertes lui suffit.
const FACTURES_OUVERTES = [authGuard, tenantGuard, requireAnyPermission('finance.achats.voir', 'finance.reglements.affecter')];
router.get   ('/achats/referentiels',         ...VOIR_ACHATS, c.getAchatsRef);
router.get   ('/achats/echeancier',           ...VOIR_ACHATS, c.getEcheancier);
router.get   ('/achats/ouvertes',             ...FACTURES_OUVERTES, c.getOuvertes);
router.get   ('/achats/sorties-disponibles',  ...AFFECTER, c.getSorties);
// Registre des achats (090) : le directeur autorise le paiement (contrôlé par le service),
// la caisse paie (saisie en caisse) ; dettes fournisseurs détaillées par facture.
const CAISSE_OU_ACHATS = [authGuard, tenantGuard, requireAnyPermission('finance.achats.voir', 'journal.create')];
router.get   ('/achats/a-autoriser',          ...VOIR_ACHATS, c.getAAutoriser);
router.post  ('/achats/categories',           ...P('finance.achats.saisir'), c.postAchatCategorie);
router.get   ('/achats/demandes-avoir',       ...VOIR_ACHATS, c.getDemandesAvoir);
router.get   ('/achats/paiements-tiers',      ...VOIR_ACHATS, c.getPaiementsTiers);
router.post  ('/achats/fin/:id/demande-avoir', ...P('finance.achats.saisir'), c.postDemandeAvoir);
router.post  ('/achats/demandes-avoir/:id/abandonner', ...VOIR_ACHATS, c.postDemandeAbandon);
router.get   ('/achats/hors-caisse/:id/piece', ...VOIR_ACHATS, c.getHorsCaissePiece);
router.get   ('/achats/dettes',               authGuard, tenantGuard, requireAnyPermission('finance.achats.voir', 'finance.tiers.voir'), c.getDettesFourn);
router.get   ('/achats/fin/:id/piece',        ...VOIR_ACHATS, c.getAchatPiece);
router.get   ('/ordres-paiement',             ...CAISSE_OU_ACHATS, c.getOrdres);
router.get   ('/ordres-paiement/count',       ...CAISSE_OU_ACHATS, c.getOrdresCount);
router.post  ('/ordres-paiement',             ...VOIR_ACHATS, c.postOrdre);
router.post  ('/ordres-paiement/:id/retirer', ...VOIR_ACHATS, c.postOrdreRetirer);
router.post  ('/ordres-paiement/:id/refuser', ...P('journal.create'), c.postOrdreRefuser);
router.post  ('/ordres-paiement/:id/payer',   ...P('journal.create'), c.postOrdrePayer);
router.get   ('/ordres-paiement/:id/bon',     ...CAISSE_OU_ACHATS, c.getOrdreBon);
// Missions (087) : PME et ONG. Droits fins (directeur, comptable, caisse, auteur) contrôlés par le service.
const mi = require('../controllers/missions.controller');
const MISSIONS = [authGuard, tenantGuard, requireAnyPermission('finance.missions.voir', 'finance.missions.demander')];
router.get   ('/missions/contexte',            ...MISSIONS, mi.contexte);
router.get   ('/missions/compteurs',           ...MISSIONS, mi.compteurs);
router.get   ('/missions/parametres',          ...MISSIONS, mi.parametres);
router.put   ('/missions/parametres',          ...MISSIONS, mi.enregistrerParametres);
router.get   ('/missions',                     ...MISSIONS, mi.lister);
router.post  ('/missions',                     ...MISSIONS, mi.creer);
router.get   ('/missions/:id',                 ...MISSIONS, mi.lire);
router.put   ('/missions/:id',                 ...MISSIONS, mi.modifier);
router.delete('/missions/:id',                 ...MISSIONS, mi.supprimer);
router.get   ('/missions/:id/pdf',             ...MISSIONS, mi.pdf);
router.post  ('/missions/:id/soumettre',       ...MISSIONS, mi.soumettre);
router.post  ('/missions/:id/decider',         ...MISSIONS, mi.decider);
router.post  ('/missions/:id/annuler',         ...MISSIONS, mi.annuler);
router.post  ('/missions/:id/depenses',        ...MISSIONS, mi.declarer);
router.delete('/missions/:id/depenses/:depenseId', ...MISSIONS, mi.retirerDepense);
router.get   ('/missions/:id/depenses/:depenseId/piece', ...MISSIONS, mi.piece);
router.put   ('/missions/:id/rapport',         ...MISSIONS, mi.rapport);
router.post  ('/missions/:id/justifier',       ...MISSIONS, mi.justifier);
router.post  ('/missions/:id/controler',       ...MISSIONS, mi.controler);
router.post  ('/missions/:id/cloturer',        ...MISSIONS, mi.cloturer);
router.post  ('/missions/:id/avance',          authGuard, tenantGuard, requirePermission('journal.create'), mi.avance);
router.post  ('/missions/:id/complement',      authGuard, tenantGuard, requirePermission('journal.create'), mi.complement);
router.post  ('/missions/:id/reliquat',        authGuard, tenantGuard, requirePermission('journal.create'), mi.reliquat);

// État des impôts payés (089, 30/11/2026) : registre rempli par le client.
const impots = require('../services/finance/impots.service');
const IMPOTS = [authGuard, tenantGuard, requireAnyPermission('finance.impots.voir', 'finance.impots.saisir')];
const repImpots = (nom, fn, statut = 200) => async (req, res) => {
  try { res.status(statut).json(await fn(req)); } catch (err) {
    if (err instanceof impots.ErreurImpots) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error(`[NJ FINANCE] impôts — ${nom} :`, err.message);
    return res.status(500).json({ error: 'Erreur serveur.' });
  }
};
router.get   ('/impots',                     ...IMPOTS, repImpots('état', impots.etat));
router.get   ('/impots/mouvements',          ...IMPOTS, repImpots('mouvements', impots.mouvementsCandidats));
router.post  ('/impots/paiements',           ...IMPOTS, repImpots('saisie', (req) => impots.enregistrer(req), 201));
router.put   ('/impots/paiements/:id',       ...IMPOTS, repImpots('modification', (req) => impots.enregistrer(req, req.params.id)));
router.delete('/impots/paiements/:id',       ...IMPOTS, repImpots('retrait', (req) => impots.supprimer(req, req.params.id)));
router.post  ('/impots/types',               ...IMPOTS, repImpots('type', (req) => impots.enregistrerType(req), 201));
router.put   ('/impots/types/:id',           ...IMPOTS, repImpots('type', (req) => impots.enregistrerType(req, req.params.id)));
router.get   ('/impots/paiements/:id/piece', ...IMPOTS, async (req, res) => {
  try {
    const f = await impots.piece(req, req.params.id);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.nom)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    require('fs').createReadStream(f.chemin)
      .on('error', (e) => { console.error('[NJ FINANCE] quittance :', e.message); if (!res.headersSent) res.status(500).end(); else res.destroy(); })
      .pipe(res);
  } catch (err) {
    if (err instanceof impots.ErreurImpots) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[NJ FINANCE] quittance :', err.message);
    return res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// Lot F10 : tableau des immobilisations.
const VOIR_IMMOS = P('finance.immos.voir');
const GERER_IMMOS = P('finance.immos.gerer');
router.get   ('/immobilisations/referentiels',  ...VOIR_IMMOS, c.getImmoReferentiels);
router.get   ('/immobilisations/tableau',       ...VOIR_IMMOS, c.getImmoTableau);
router.get   ('/immobilisations/categories',    ...VOIR_IMMOS, c.getImmoCategories);
router.post  ('/immobilisations/categories',    ...GERER_IMMOS, c.postImmoCategories);
router.put   ('/immobilisations/categories/:id', ...GERER_IMMOS, c.putImmoCategorie);
router.get   ('/immobilisations',               ...VOIR_IMMOS, c.getImmos);
router.post  ('/immobilisations',               ...GERER_IMMOS, c.postImmo);
router.get   ('/immobilisations/:id',           ...VOIR_IMMOS, c.getImmo);
router.put   ('/immobilisations/:id',           ...GERER_IMMOS, c.putImmo);
router.delete('/immobilisations/:id',           ...GERER_IMMOS, c.deleteImmo);
router.post  ('/immobilisations/:id/sortie',    ...GERER_IMMOS, c.postImmoSortie);
router.delete('/immobilisations/:id/sortie',    ...GERER_IMMOS, c.deleteImmoSortie);

// Lot F7 : import et lecture automatique (la facture elle-même se crée par POST /achats, permission de saisie).
const IMPORTER = P('finance.achats.importer');
const PIECE_LUE = [authGuard, tenantGuard, requireAnyPermission('finance.achats.importer', 'finance.achats.voir')];
router.get   ('/achats/extractions',          ...IMPORTER, c.getExtractions);
router.post  ('/achats/extractions',          ...IMPORTER, c.postExtraction);
router.get   ('/achats/extractions/:id',      ...IMPORTER, c.getExtraction);
router.get   ('/achats/extractions/:id/fichier', ...PIECE_LUE, c.getExtractionFichier);
router.post  ('/achats/extractions/:id/abandonner', ...IMPORTER, c.postExtractionAbandon);
router.get   ('/achats',                      ...VOIR_ACHATS, c.getAchats);
router.post  ('/achats',                      ...SAISIR, c.postAchat);
router.get   ('/achats/:origine(fin|com_ff)/:id', ...VOIR_ACHATS, c.getAchat);
router.put   ('/achats/fin/:id',              ...SAISIR, c.putAchat);
router.delete('/achats/fin/:id',              ...SAISIR, c.deleteAchat);
router.post  ('/achats/fin/:id/soumettre',    ...SAISIR, c.postSoumettre);
router.post  ('/achats/fin/:id/renvoyer',     ...VALIDER, c.postRenvoyer);
router.post  ('/achats/fin/:id/valider',      ...VALIDER, c.postValider);
router.post  ('/achats/fin/:id/annuler',      ...VALIDER, c.postAnnuler);
router.post  ('/achats/com_ff/:id/imputer',   ...VALIDER, c.postImputer);   // l'écriture d'achat est validée à l'imputation
router.post  ('/reglements',                  ...AFFECTER, c.postReglement);
// Paiement créé depuis la facture : il faut le droit de saisir en caisse ET d'affecter.
router.post  ('/reglements/paiement',         ...AFFECTER, requirePermission('journal.create'), c.postPaiement);
// Règlement hors caisse ni banque : proposé, puis décidé par le directeur seul (contrôlé en base).
const HORS_CAISSE = P('finance.reglements.hors_caisse');
router.get   ('/reglements/hors-caisse',      ...HORS_CAISSE, c.getHorsCaisse);
router.post  ('/reglements/hors-caisse',      ...HORS_CAISSE, c.postHorsCaisse);
router.post  ('/reglements/hors-caisse/:id/decision', ...HORS_CAISSE, c.postDecisionHorsCaisse);
router.delete('/reglements/hors-caisse/:id',  ...HORS_CAISSE, c.deleteHorsCaisse);
router.delete('/reglements/:id',              ...AFFECTER, c.deleteReglement);

// Ventes et facturation (lot F8) : factures, avoirs et proformas clients.
const VOIR_VENTES = P('finance.ventes.voir');
const FACTURER = P('finance.ventes.facturer');
const VALIDER_VENTES = P('finance.ventes.valider');
const ENTREES_OUVERTES = [authGuard, tenantGuard, requireAnyPermission('finance.ventes.voir', 'finance.reglements.affecter')];
router.get   ('/ventes/referentiels',         ...VOIR_VENTES, c.getVentesRef);
router.get   ('/ventes/echeancier',           ...VOIR_VENTES, c.getVentesEcheancier);
router.get   ('/ventes/ouvertes',             ...ENTREES_OUVERTES, c.getVentesOuvertes);
router.get   ('/ventes/entrees-disponibles',  ...AFFECTER, c.getEntreesDisponibles);
// Règlements reçus des clients et tableau des contrôles (27/11/2026).
const controles = require('../services/finance/controles.service');
const servir = (nom, fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (err) {
    if (err instanceof controles.ErreurControles) return res.status(err.status).json({ error: err.message });
    console.error(`[NJ FINANCE] ${nom} :`, err.message);
    return res.status(500).json({ error: 'Erreur serveur.' });
  }
};
router.get   ('/ventes/reglements-recus',     ...VOIR_VENTES, servir('règlements reçus', controles.reglementsRecus));
router.get   ('/controles/tableau', authGuard, tenantGuard,
  requireAnyPermission('controle.view', 'finance.achats.valider', 'finance.ventes.valider', 'journal.validate', 'journal.create',
    'justificatifs.valider', 'finance.missions.voir'), servir('tableau des contrôles', controles.tableau));
router.get   ('/ventes',                      ...VOIR_VENTES, c.getVentes);
router.post  ('/ventes',                      ...FACTURER, c.postVente);
router.get   ('/ventes/:id/pdf',              ...VOIR_VENTES, c.getVentePdf);
router.get   ('/ventes/:id',                  ...VOIR_VENTES, c.getVente);
router.put   ('/ventes/:id',                  ...FACTURER, c.putVente);
router.delete('/ventes/:id',                  ...FACTURER, c.deleteVente);
router.post  ('/ventes/:id/soumettre',        ...FACTURER, c.postVenteSoumettre);
router.post  ('/ventes/:id/emettre',          ...FACTURER, c.postProformaEmettre);
router.post  ('/ventes/:id/transformer',      ...FACTURER, c.postProformaTransformer);
router.post  ('/ventes/:id/renvoyer',         ...VALIDER_VENTES, c.postVenteRenvoyer);
router.post  ('/ventes/:id/valider',          ...VALIDER_VENTES, c.postVenteValider);
router.post  ('/ventes/:id/annuler',          ...VALIDER_VENTES, c.postVenteAnnuler);

module.exports = router;
