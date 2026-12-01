-- ============================================================================
-- Retour arrière de la migration 090 (registre des achats, ordres de paiement).
-- À jouer À LA MAIN :
--   psql "$DATABASE_URL" -f db/migrations-retour-arriere/090_retour_arriere.sql
-- Les sorties de caisse déjà écrites et leurs liens aux factures
-- (fin_reglement_affectations) restent en place ; seuls les ordres de paiement
-- disparaissent. Les pièces jointes restent sur le disque, sans lien.
-- ============================================================================
BEGIN;
DROP TABLE IF EXISTS fin_ordres_paiement;
DROP FUNCTION IF EXISTS fin_ordres_paiement_controle();
DROP FUNCTION IF EXISTS fin_ordres_paiement_sans_suppression();
DROP TRIGGER IF EXISTS trg_fin_factures_0_sans_suppression ON fin_factures;
DROP FUNCTION IF EXISTS fin_factures_sans_suppression();
-- Règle d'origine (080) rétablie pour les nouvelles factures ; les factures
-- fournisseurs déjà enregistrées par leur auteur restent valables (NOT VALID).
ALTER TABLE fin_factures DROP CONSTRAINT IF EXISTS ck_fin_factures_valideur;
ALTER TABLE fin_factures ADD CONSTRAINT fin_factures_check4
  CHECK (valide_par IS NULL OR cree_par IS NULL OR valide_par <> cree_par) NOT VALID;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS fichier_chemin;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS fichier_nom;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS fichier_mime;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS fichier_sha256;
DELETE FROM schema_migrations WHERE version LIKE '090_%';
COMMIT;
