-- ============================================================================
-- Retour arrière de la migration 089 (état des impôts payés). À jouer À LA MAIN :
--   psql "$DATABASE_URL" -f db/migrations-retour-arriere/089_retour_arriere.sql
-- Supprime le registre des impôts payés (déclaratif) ; les mouvements de caisse
-- et de banque reliés ne sont pas touchés.
-- ============================================================================
BEGIN;
DROP TABLE IF EXISTS fin_impots_paiements;
DROP TABLE IF EXISTS fin_impots_types;
DELETE FROM user_permissions WHERE permission_code IN ('finance.impots.voir', 'finance.impots.saisir');
DELETE FROM role_permissions WHERE permission_code IN ('finance.impots.voir', 'finance.impots.saisir');
DELETE FROM tenant_permissions WHERE permission_code IN ('finance.impots.voir', 'finance.impots.saisir');
DELETE FROM permissions WHERE code IN ('finance.impots.voir', 'finance.impots.saisir');
DELETE FROM schema_migrations WHERE version LIKE '089_%';
COMMIT;
