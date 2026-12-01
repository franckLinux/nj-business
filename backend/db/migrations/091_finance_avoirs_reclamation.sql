-- ============================================================================
-- 091 — NJ FINANCE : facture d'avoir client sur réclamation (01/12/2026).
--
-- Décisions de Franck :
--   • une facture d'avoir client naît d'une RÉCLAMATION : motif obligatoire
--     (liste fermée) et commentaire ;
--   • elle est générée à partir de la facture réclamée, PRODUIT PAR PRODUIT :
--     chaque ligne de l'avoir renvoie à la ligne de la facture ; on ne crédite
--     jamais plus que la quantité ni le montant facturés, avoirs déjà passés
--     compris ;
--   • elle est validée par le DIRECTEUR SEUL ;
--   • le tableau de facturation propose deux types : facture normale et
--     facture d'avoir.
-- Les avoirs clients déjà validés avant 091 ne sont pas touchés.
-- Additive et idempotente. Retour arrière : 091_retour_arriere.sql
-- ============================================================================

ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS reclamation_motif TEXT
  CHECK (reclamation_motif IS NULL OR reclamation_motif IN
    ('retour_marchandises', 'erreur_prix', 'erreur_quantite', 'non_conforme', 'remise', 'annulation', 'autre'));
ALTER TABLE fin_factures ADD COLUMN IF NOT EXISTS reclamation_detail TEXT NOT NULL DEFAULT ''
  CHECK (length(reclamation_detail) <= 500);

-- Ligne de la facture réclamée que crédite chaque ligne de l'avoir.
ALTER TABLE fin_facture_lignes ADD COLUMN IF NOT EXISTS ligne_origine_id BIGINT REFERENCES fin_facture_lignes(id);
CREATE INDEX IF NOT EXISTS idx_fin_facture_lignes_origine ON fin_facture_lignes (ligne_origine_id) WHERE ligne_origine_id IS NOT NULL;

-- Le directeur valide la facture d'avoir, même s'il l'a établie lui-même
-- (règle « valideur ≠ auteur » maintenue pour les factures clients normales).
ALTER TABLE fin_factures DROP CONSTRAINT IF EXISTS ck_fin_factures_valideur;
ALTER TABLE fin_factures ADD CONSTRAINT ck_fin_factures_valideur
  CHECK (sens = 'fournisseur' OR type = 'avoir' OR valide_par IS NULL OR cree_par IS NULL OR valide_par <> cree_par);

-- Avoir client : motif obligatoire à la création, directeur seul à la validation.
CREATE OR REPLACE FUNCTION fin_avoirs_clients_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r TEXT;
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' THEN RETURN NEW; END IF;
  IF NEW.sens <> 'client' OR NEW.type <> 'avoir' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW.reclamation_motif IS NULL THEN
    RAISE EXCEPTION 'MOTIF_RECLAMATION: indiquez le motif de la réclamation.' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.statut = 'validee' AND OLD.statut IS DISTINCT FROM 'validee' THEN
    IF NEW.reclamation_motif IS NULL THEN
      RAISE EXCEPTION 'MOTIF_RECLAMATION: indiquez le motif de la réclamation.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT role INTO r FROM users WHERE id = NEW.valide_par;
    IF r IS DISTINCT FROM 'directeur' THEN
      RAISE EXCEPTION 'DIRECTEUR_SEUL: seul le directeur valide une facture d''avoir.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fin_avoirs_clients_controle ON fin_factures;
CREATE TRIGGER trg_fin_avoirs_clients_controle BEFORE INSERT OR UPDATE ON fin_factures
  FOR EACH ROW EXECUTE FUNCTION fin_avoirs_clients_controle();

-- Ligne d'avoir : même client, ligne de la facture d'origine, plafonds en quantité et en montant.
CREATE OR REPLACE FUNCTION fin_lignes_avoir_controle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a RECORD; o RECORD; q NUMERIC; ht NUMERIC;
BEGIN
  IF current_setting('app.finance_maintenance', true) = 'on' OR NEW.ligne_origine_id IS NULL THEN RETURN NEW; END IF;
  SELECT f.facture_origine_id, f.type INTO a FROM fin_factures f WHERE f.id = NEW.facture_id;
  SELECT l.facture_id, l.quantite, l.montant_ht INTO o FROM fin_facture_lignes l WHERE l.id = NEW.ligne_origine_id;
  IF a.type <> 'avoir' OR o.facture_id IS DISTINCT FROM a.facture_origine_id THEN
    RAISE EXCEPTION 'LIGNE_AVOIR: la ligne créditée doit appartenir à la facture réclamée.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(l.quantite), 0), coalesce(sum(l.montant_ht), 0) INTO q, ht
    FROM fin_facture_lignes l JOIN fin_factures f ON f.id = l.facture_id
   WHERE l.ligne_origine_id = NEW.ligne_origine_id AND l.facture_id <> NEW.facture_id AND f.statut <> 'annulee';
  IF NEW.quantite > o.quantite - q THEN
    RAISE EXCEPTION 'AVOIR_DEPASSE: quantité créditée supérieure à la quantité facturée restante (%).', to_char(o.quantite - q, 'FM999G999G990D###')
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.montant_ht > o.montant_ht - ht THEN
    RAISE EXCEPTION 'AVOIR_DEPASSE: montant crédité supérieur au montant facturé restant (% HT).', to_char(o.montant_ht - ht, 'FM999G999G999G990')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fin_lignes_avoir_controle ON fin_facture_lignes;
CREATE TRIGGER trg_fin_lignes_avoir_controle BEFORE INSERT OR UPDATE ON fin_facture_lignes
  FOR EACH ROW EXECUTE FUNCTION fin_lignes_avoir_controle();
