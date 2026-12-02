-- ============================================================================
-- Retour arrière de la migration 092 (autres taxes, demandes d'avoir, pièce du
-- paiement par un tiers). À jouer À LA MAIN :
--   psql "$DATABASE_URL" -f db/migrations-retour-arriere/092_retour_arriere.sql
-- ATTENTION : les factures déjà enregistrées avec d'autres taxes gardent leurs
-- écritures, mais perdent le détail de ces taxes ; les demandes d'avoir sont
-- supprimées (les avoirs reçus restent, comme avoirs fournisseurs ordinaires).
-- ============================================================================
BEGIN;
SET LOCAL app.finance_maintenance = 'on';
DROP TABLE IF EXISTS fin_facture_taxes;
DROP FUNCTION IF EXISTS fin_facture_taxes_controle();
DROP TABLE IF EXISTS fin_demandes_avoir;
DROP FUNCTION IF EXISTS fin_demandes_avoir_controle();
-- Plafond de la 090, sans les demandes d'avoir.
CREATE OR REPLACE FUNCTION fin_ordres_paiement_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE reste NUMERIC; attente NUMERIC; ok BOOLEAN;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.statut <> 'en_attente' THEN
      RAISE EXCEPTION 'ORDRE_TRAITE: cet ordre de paiement a déjà été traité.' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.montant <> OLD.montant OR NEW.facture_id <> OLD.facture_id OR NEW.facture_type <> OLD.facture_type
       OR NEW.autorise_par IS DISTINCT FROM OLD.autorise_par OR NEW.tenant_id <> OLD.tenant_id THEN
      RAISE EXCEPTION 'ORDRE_INTANGIBLE: un ordre de paiement ne se modifie pas ; retirez-le et autorisez à nouveau.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.statut <> 'en_attente' THEN
    RAISE EXCEPTION 'ORDRE_STATUT: un ordre de paiement naît en attente.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.ok INTO ok FROM fin_facture_reglable(NEW.tenant_id, NEW.facture_type, NEW.facture_id) r;
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'FACTURE_NON_REGLABLE: seule une facture enregistrée (et imputée, pour NJ COMMERCIAL) se paie.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM fin_ordres_paiement WHERE facture_type = NEW.facture_type AND facture_id = NEW.facture_id FOR UPDATE;
  reste := fin_facture_reste(NEW.facture_type, NEW.facture_id);
  SELECT coalesce(sum(montant), 0) INTO attente FROM fin_ordres_paiement
   WHERE facture_type = NEW.facture_type AND facture_id = NEW.facture_id AND statut = 'en_attente';
  IF NEW.montant > reste - attente THEN
    RAISE EXCEPTION 'ORDRE_PLAFOND: le paiement autorisé dépasse le reste à payer (% FCFA, dont % déjà autorisés).',
      to_char(reste, 'FM999G999G999G990'), to_char(attente, 'FM999G999G999G990') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP FUNCTION IF EXISTS fin_facture_retenu(TEXT, BIGINT);
ALTER TABLE fin_reglements_hors_caisse DROP COLUMN IF EXISTS fichier_chemin;
ALTER TABLE fin_reglements_hors_caisse DROP COLUMN IF EXISTS fichier_nom;
ALTER TABLE fin_reglements_hors_caisse DROP COLUMN IF EXISTS fichier_mime;
ALTER TABLE fin_reglements_hors_caisse DROP COLUMN IF EXISTS fichier_sha256;
DELETE FROM schema_migrations WHERE version LIKE '092_%';
COMMIT;
