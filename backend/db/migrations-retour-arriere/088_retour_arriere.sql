-- ============================================================================
-- Retour arrière de la migration 088 (types d'achat configurables). À jouer À LA MAIN :
--   psql "$DATABASE_URL" -f db/migrations-retour-arriere/088_retour_arriere.sql
-- Les services extérieurs redeviennent des « autres achats et charges ».
-- Aucune facture ni écriture n'est touchée.
-- ============================================================================
BEGIN;
UPDATE fin_categories SET type_achat = 'autres' WHERE type_achat = 'services';
ALTER TABLE fin_categories DROP CONSTRAINT IF EXISTS fin_categories_type_achat_check;
ALTER TABLE fin_categories ADD CONSTRAINT fin_categories_type_achat_check
  CHECK (type_achat IN ('marchandises', 'autres', 'immobilisation'));
ALTER TABLE fin_categories DROP COLUMN IF EXISTS onglet;
DELETE FROM schema_migrations WHERE version LIKE '088_%';
COMMIT;
