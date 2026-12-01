-- ============================================================================
-- 090 — NJ FINANCE : registre des achats et autorisation de paiement (01/12/2026).
--
-- Décisions de Franck :
--   • la facture fournisseur se saisit au montant global (HT, TVA, catégorie),
--     sans quantités ; elle est ENREGISTRÉE dès la saisie (numéro du registre et
--     écriture d'achat), sans étape de validation ;
--   • une facture fournisseur ne se supprime JAMAIS : la numérotation reste
--     continue et tracée ; une erreur s'annule avec un motif ;
--   • le DIRECTEUR SEUL autorise le paiement : l'ordre de paiement attend la
--     caissière dans « Dépenses en attente » ; elle paie effectivement (sortie
--     écrite à son nom, reliée à la facture, bon de sortie) ;
--   • dettes fournisseurs : total, détail par fournisseur et factures non payées.
--
-- Additive et idempotente. Retour arrière : 090_retour_arriere.sql
-- ============================================================================

-- Pièce jointe de la facture (PDF ou photo), hors lecture automatique.
ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS fichier_chemin TEXT;
ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS fichier_nom    TEXT;
ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS fichier_mime   TEXT;
ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS fichier_sha256 TEXT;

-- ── Facture fournisseur enregistrée par la personne qui la saisit ───────────
-- La règle « celui qui valide n'est pas celui qui saisit » reste pour les
-- factures clients ; pour le registre des achats, le contrôle se fait à
-- l'autorisation du paiement (directeur) et au paiement (caisse).
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'fin_factures'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%valide_par <> cree_par%'
              AND pg_get_constraintdef(oid) NOT LIKE '%sens%' LOOP
    EXECUTE format('ALTER TABLE fin_factures DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'fin_factures'::regclass AND conname = 'ck_fin_factures_valideur') THEN
    ALTER TABLE fin_factures ADD CONSTRAINT ck_fin_factures_valideur
      CHECK (sens = 'fournisseur' OR valide_par IS NULL OR cree_par IS NULL OR valide_par <> cree_par);
  END IF;
END $$;

-- ── Une facture fournisseur ne se supprime pas ──────────────────────────────
-- Seules passent la suppression en cascade d'un client entier (plateforme ;
-- profondeur de trigger > 1 : action référentielle) et la maintenance explicite
-- (app.finance_maintenance, comme les autres verrous de NJ FINANCE).
CREATE OR REPLACE FUNCTION fin_factures_sans_suppression() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' THEN RETURN OLD; END IF;
  IF OLD.sens = 'fournisseur' AND pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'FACTURE_NON_SUPPRIMABLE: une facture fournisseur saisie ne se supprime pas ; annulez-la avec un motif.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
-- Nom en « 0_ » : déclenché avant trg_fin_factures_controle (ordre alphabétique).
DROP TRIGGER IF EXISTS trg_fin_factures_sans_suppression ON fin_factures;
DROP TRIGGER IF EXISTS trg_fin_factures_0_sans_suppression ON fin_factures;
CREATE TRIGGER trg_fin_factures_0_sans_suppression BEFORE DELETE ON fin_factures
  FOR EACH ROW EXECUTE FUNCTION fin_factures_sans_suppression();

-- ── Ordres de paiement des factures fournisseurs ────────────────────────────
CREATE TABLE IF NOT EXISTS fin_ordres_paiement (
  id            BIGSERIAL      PRIMARY KEY,
  tenant_id     UUID           NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  facture_type  TEXT           NOT NULL CHECK (facture_type IN ('fin', 'com_ff')),
  facture_id    BIGINT         NOT NULL,
  montant       NUMERIC(18,2)  NOT NULL CHECK (montant > 0),
  instructions  TEXT           NOT NULL DEFAULT '' CHECK (length(instructions) <= 500),
  statut        TEXT           NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente', 'execute', 'refuse', 'annule')),
  autorise_par  UUID           REFERENCES users(id) ON DELETE SET NULL,
  autorise_le   TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  mouvement_id  BIGINT         REFERENCES journal(id),
  traite_par    UUID           REFERENCES users(id) ON DELETE SET NULL,
  traite_le     TIMESTAMPTZ,
  motif         TEXT           NOT NULL DEFAULT '' CHECK (length(motif) <= 500),
  CHECK (statut <> 'execute' OR mouvement_id IS NOT NULL),
  CHECK (statut = 'en_attente' OR traite_le IS NOT NULL),
  CHECK (statut <> 'execute' OR autorise_par IS NULL OR traite_par IS DISTINCT FROM autorise_par)
);
CREATE INDEX IF NOT EXISTS idx_fin_ordres_paiement_facture ON fin_ordres_paiement (tenant_id, facture_type, facture_id);
CREATE INDEX IF NOT EXISTS idx_fin_ordres_paiement_statut ON fin_ordres_paiement (tenant_id, statut);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_ordres_paiement_mouvement ON fin_ordres_paiement (mouvement_id) WHERE mouvement_id IS NOT NULL;

-- Plafond : le reste à payer, ordres déjà en attente compris. Un ordre traité est intangible.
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
DROP TRIGGER IF EXISTS trg_fin_ordres_paiement_controle ON fin_ordres_paiement;
CREATE TRIGGER trg_fin_ordres_paiement_controle BEFORE INSERT OR UPDATE ON fin_ordres_paiement
  FOR EACH ROW EXECUTE FUNCTION fin_ordres_paiement_controle();

CREATE OR REPLACE FUNCTION fin_ordres_paiement_sans_suppression() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' THEN RETURN OLD; END IF;
  IF pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'ORDRE_NON_SUPPRIMABLE: un ordre de paiement se retire avec un motif, il ne se supprime pas.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_fin_ordres_paiement_sans_suppression ON fin_ordres_paiement;
CREATE TRIGGER trg_fin_ordres_paiement_sans_suppression BEFORE DELETE ON fin_ordres_paiement
  FOR EACH ROW EXECUTE FUNCTION fin_ordres_paiement_sans_suppression();
