-- ============================================================================
-- 089 — NJ FINANCE : état des impôts payés (30/11/2026).
--
-- Décision de Franck : un état des impôts payés par la caisse ou la banque,
-- REMPLI PAR LE CLIENT. C'est un registre déclaratif : chaque paiement d'impôt
-- (impôt, période concernée, date, montant, caisse ou banque, référence de la
-- quittance, pièce) ; il peut être relié au mouvement de caisse ou de banque
-- déjà saisi, qui porte, lui, l'écriture comptable. Le registre n'écrit rien en
-- comptabilité. État par impôt et par mois, exportable.
-- Additive et idempotente. Retour arrière : 089_retour_arriere.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS fin_impots_types (
  id          BIGSERIAL    PRIMARY KEY,
  tenant_id   UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        TEXT         NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,16}$'),
  libelle     TEXT         NOT NULL CHECK (btrim(libelle) <> '' AND length(libelle) <= 120),
  ordre       INTEGER      NOT NULL DEFAULT 0,
  actif       BOOLEAN      NOT NULL DEFAULT true,
  modifie_par UUID         REFERENCES users(id) ON DELETE SET NULL,
  modifie_le  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_impots_types ON fin_impots_types (tenant_id, code);

CREATE TABLE IF NOT EXISTS fin_impots_paiements (
  id              BIGSERIAL     PRIMARY KEY,
  tenant_id       UUID          NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  impot_id        BIGINT        NOT NULL REFERENCES fin_impots_types(id),
  annee           INTEGER       NOT NULL CHECK (annee BETWEEN 2000 AND 2100),
  mois            INTEGER       CHECK (mois IS NULL OR mois BETWEEN 1 AND 12),   -- vide : impôt annuel
  date_paiement   DATE          NOT NULL,
  montant         NUMERIC(15,2) NOT NULL CHECK (montant > 0),
  mode            TEXT          NOT NULL CHECK (mode IN ('caisse', 'banque', 'autre')),
  journal_id      BIGINT        REFERENCES journaux(id),
  mouvement_id    BIGINT        REFERENCES journal(id),   -- un virement peut régler plusieurs impôts
  reference       TEXT          NOT NULL DEFAULT '' CHECK (length(reference) <= 100),
  observation     TEXT          NOT NULL DEFAULT '' CHECK (length(observation) <= 500),
  fichier_chemin  TEXT,
  fichier_nom     TEXT          NOT NULL DEFAULT '',
  mime            TEXT          NOT NULL DEFAULT '',
  sha256          TEXT          NOT NULL DEFAULT '',
  saisi_par       UUID          REFERENCES users(id) ON DELETE SET NULL,
  saisi_le        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  modifie_par     UUID          REFERENCES users(id) ON DELETE SET NULL,
  modifie_le      TIMESTAMPTZ,
  CHECK (mode = 'autre' OR journal_id IS NOT NULL),
  CHECK (mouvement_id IS NULL OR journal_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fin_impots_paiements ON fin_impots_paiements (tenant_id, annee, impot_id);
CREATE INDEX IF NOT EXISTS idx_fin_impots_mouvement ON fin_impots_paiements (mouvement_id);

INSERT INTO permissions(code, nom, module, description) VALUES
  ('finance.impots.voir',   'Voir l''état des impôts payés',  'finance', 'État des impôts payés par la caisse ou la banque'),
  ('finance.impots.saisir', 'Remplir l''état des impôts payés', 'finance', 'Enregistrer, modifier ou retirer un paiement d''impôt et les types d''impôts')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, p.code FROM roles r
  CROSS JOIN (VALUES ('finance.impots.voir'), ('finance.impots.saisir')) AS p(code)
 WHERE r.code IN ('directeur', 'auditeur', 'comptable_cabinet', 'caissier') AND r.tenant_id IS NULL AND r.is_system
ON CONFLICT DO NOTHING;

INSERT INTO tenant_permissions(tenant_id, permission_code)
SELECT DISTINCT tp.tenant_id, p.code FROM tenant_permissions tp
  CROSS JOIN (VALUES ('finance.impots.voir'), ('finance.impots.saisir')) AS p(code)
 WHERE tp.permission_code = 'journal.view'
ON CONFLICT DO NOTHING;
