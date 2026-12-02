-- ============================================================================
-- 092 — NJ FINANCE : achats — autres taxes, demandes d'avoir, avoirs reçus,
--        paiement par un tiers (01/12/2026).
--
-- Décisions de Franck :
--   • une facture fournisseur porte, en plus de la TVA, AUTANT DE TAXES qu'il le
--     faut (précompte, timbre…) : chacune s'AJOUTE au montant dû ou en est
--     RETENUE (retenue à la source) ;
--   • DEMANDE D'AVOIR faite depuis la facture (motif et montant réclamés) :
--     tant que l'avoir n'est pas reçu, le montant réclamé est RETENU sur le
--     paiement (il ne peut pas être autorisé) ;
--   • AVOIR REÇU : l'avoir du fournisseur se saisit par rapport à la demande,
--     qui passe « reçue » (écart gardé) ; en fin d'exercice on sait quels avoirs
--     réclamés n'ont pas été obtenus ;
--   • PAIEMENT PAR UN TIERS (hors caisse ni banque) : directeur seul, avec la
--     pièce jointe.
-- Additive et idempotente. Retour arrière : 092_retour_arriere.sql
-- ============================================================================

-- ── Autres taxes d'une facture ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fin_facture_taxes (
  id          BIGSERIAL     PRIMARY KEY,
  tenant_id   UUID          NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  facture_id  BIGINT        NOT NULL REFERENCES fin_factures(id) ON DELETE CASCADE,
  ordre       INTEGER       NOT NULL DEFAULT 0,
  taxe_id     BIGINT        NOT NULL REFERENCES com_taxes(id),
  base        NUMERIC(18,2),
  taux        NUMERIC(7,4),
  montant     NUMERIC(18,2) NOT NULL CHECK (montant > 0),
  sens        TEXT          NOT NULL CHECK (sens IN ('ajoutee', 'retenue'))
);
CREATE INDEX IF NOT EXISTS idx_fin_facture_taxes_facture ON fin_facture_taxes (facture_id);

-- Une facture enregistrée garde ses taxes (comme ses lignes) : modifiables seulement en brouillon.
CREATE OR REPLACE FUNCTION fin_facture_taxes_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' THEN RETURN coalesce(NEW, OLD); END IF;
  SELECT statut INTO st FROM fin_factures WHERE id = coalesce(NEW.facture_id, OLD.facture_id);
  IF st IS NOT NULL AND st NOT IN ('brouillon', 'a_valider') AND pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'FACTURE_INTANGIBLE: les taxes d''une facture enregistrée ne se modifient pas.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS trg_fin_facture_taxes_controle ON fin_facture_taxes;
CREATE TRIGGER trg_fin_facture_taxes_controle BEFORE INSERT OR UPDATE OR DELETE ON fin_facture_taxes
  FOR EACH ROW EXECUTE FUNCTION fin_facture_taxes_controle();

-- ── Demandes d'avoir aux fournisseurs ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS fin_demandes_avoir (
  id            BIGSERIAL     PRIMARY KEY,
  tenant_id     UUID          NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  numero        TEXT          NOT NULL,
  facture_id    BIGINT        NOT NULL REFERENCES fin_factures(id),
  motif         TEXT          NOT NULL CHECK (motif IN ('non_commande', 'erreur_prix', 'erreur_quantite', 'non_conforme', 'autre')),
  detail        TEXT          NOT NULL DEFAULT '' CHECK (length(detail) <= 500),
  montant       NUMERIC(18,2) NOT NULL CHECK (montant > 0),
  statut        TEXT          NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente', 'recue', 'abandonnee')),
  avoir_id      BIGINT        REFERENCES fin_factures(id),
  demande_par   UUID          REFERENCES users(id) ON DELETE SET NULL,
  demande_le    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  traite_par    UUID          REFERENCES users(id) ON DELETE SET NULL,
  traite_le     TIMESTAMPTZ,
  motif_abandon TEXT          NOT NULL DEFAULT '' CHECK (length(motif_abandon) <= 500),
  UNIQUE (tenant_id, numero),
  CHECK (statut <> 'recue' OR avoir_id IS NOT NULL),
  CHECK (statut <> 'abandonnee' OR motif_abandon <> '')
);
CREATE INDEX IF NOT EXISTS idx_fin_demandes_avoir_facture ON fin_demandes_avoir (facture_id);
CREATE INDEX IF NOT EXISTS idx_fin_demandes_avoir_statut ON fin_demandes_avoir (tenant_id, statut);

-- Montant réclamé : jamais plus que la facture ; une demande ne se supprime pas.
CREATE OR REPLACE FUNCTION fin_demandes_avoir_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE f RECORD; deja NUMERIC;
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' THEN RETURN coalesce(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'DEMANDE_NON_SUPPRIMABLE: une demande d''avoir s''abandonne avec un motif, elle ne se supprime pas.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  SELECT tenant_id, sens, type, statut, total_ttc INTO f FROM fin_factures WHERE id = NEW.facture_id;
  IF f.tenant_id IS DISTINCT FROM NEW.tenant_id OR f.sens <> 'fournisseur' OR f.type <> 'facture' THEN
    RAISE EXCEPTION 'DEMANDE_AVOIR: une demande d''avoir porte sur une facture fournisseur.' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.montant <> OLD.montant THEN
    SELECT coalesce(sum(montant), 0) INTO deja FROM fin_demandes_avoir
     WHERE facture_id = NEW.facture_id AND statut <> 'abandonnee' AND id IS DISTINCT FROM NEW.id;
    IF NEW.montant > f.total_ttc - deja THEN
      RAISE EXCEPTION 'DEMANDE_PLAFOND: le montant réclamé dépasse la facture (% FCFA déjà réclamés).', to_char(deja, 'FM999G999G999G990')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.statut <> 'en_attente' AND NEW.statut = OLD.statut AND NEW.montant <> OLD.montant THEN
    RAISE EXCEPTION 'DEMANDE_TRAITEE: cette demande d''avoir est déjà traitée.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fin_demandes_avoir_controle ON fin_demandes_avoir;
CREATE TRIGGER trg_fin_demandes_avoir_controle BEFORE INSERT OR UPDATE OR DELETE ON fin_demandes_avoir
  FOR EACH ROW EXECUTE FUNCTION fin_demandes_avoir_controle();

-- Montant réclamé et non encore reçu, retenu sur le paiement d'une facture.
CREATE OR REPLACE FUNCTION fin_facture_retenu(p_type TEXT, p_id BIGINT) RETURNS NUMERIC
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_type = 'fin'
    THEN (SELECT coalesce(sum(montant), 0) FROM fin_demandes_avoir WHERE facture_id = p_id AND statut = 'en_attente')
    ELSE 0 END
$$;

-- ── Plafond des paiements autorisés (090) : demandes d'avoir en attente déduites ──
CREATE OR REPLACE FUNCTION fin_ordres_paiement_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE reste NUMERIC; attente NUMERIC; retenu NUMERIC; ok BOOLEAN;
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
  retenu := fin_facture_retenu(NEW.facture_type, NEW.facture_id);
  SELECT coalesce(sum(montant), 0) INTO attente FROM fin_ordres_paiement
   WHERE facture_type = NEW.facture_type AND facture_id = NEW.facture_id AND statut = 'en_attente';
  IF NEW.montant > reste - attente - retenu THEN
    RAISE EXCEPTION 'ORDRE_PLAFOND: le paiement autorisé dépasse le reste à payer (% FCFA, dont % déjà autorisés et % retenus pour une demande d''avoir).',
      to_char(reste, 'FM999G999G999G990'), to_char(attente, 'FM999G999G999G990'), to_char(retenu, 'FM999G999G999G990') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ── Paiement par un tiers : pièce jointe ────────────────────────────────────
ALTER TABLE fin_reglements_hors_caisse ADD COLUMN IF NOT EXISTS fichier_chemin TEXT;
ALTER TABLE fin_reglements_hors_caisse ADD COLUMN IF NOT EXISTS fichier_nom    TEXT;
ALTER TABLE fin_reglements_hors_caisse ADD COLUMN IF NOT EXISTS fichier_mime   TEXT;
ALTER TABLE fin_reglements_hors_caisse ADD COLUMN IF NOT EXISTS fichier_sha256 TEXT;
