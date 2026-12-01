-- ============================================================================
-- Retour arrière de la migration 091 (facture d'avoir client sur réclamation).
-- À jouer À LA MAIN :
--   psql "$DATABASE_URL" -f db/migrations-retour-arriere/091_retour_arriere.sql
-- Les avoirs déjà créés restent (lignes et écritures) ; seuls leur motif de
-- réclamation et le lien ligne par ligne à la facture d'origine disparaissent.
-- ============================================================================
BEGIN;
DROP TRIGGER IF EXISTS trg_fin_lignes_avoir_controle ON fin_facture_lignes;
DROP FUNCTION IF EXISTS fin_lignes_avoir_controle();
DROP TRIGGER IF EXISTS trg_fin_avoirs_clients_controle ON fin_factures;
DROP FUNCTION IF EXISTS fin_avoirs_clients_controle();
DROP INDEX IF EXISTS idx_fin_facture_lignes_origine;
-- Règle de la 090 rétablie (les avoirs déjà validés par leur auteur restent valables : NOT VALID).
ALTER TABLE fin_factures DROP CONSTRAINT IF EXISTS ck_fin_factures_valideur;
ALTER TABLE fin_factures ADD CONSTRAINT ck_fin_factures_valideur
  CHECK (sens = 'fournisseur' OR valide_par IS NULL OR cree_par IS NULL OR valide_par <> cree_par) NOT VALID;
ALTER TABLE fin_facture_lignes DROP COLUMN IF EXISTS ligne_origine_id;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS reclamation_motif;
ALTER TABLE fin_factures DROP COLUMN IF EXISTS reclamation_detail;
DELETE FROM schema_migrations WHERE version LIKE '091_%';
COMMIT;
