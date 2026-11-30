-- ============================================================================
-- 088 — NJ FINANCE : types d'achat configurables (30/11/2026).
--
-- Décision de Franck : la Configuration gagne un onglet « Achats » où l'entreprise
-- définit ses types d'achat ; ils alimentent les onglets du Tableau des achats.
-- Un type d'achat est une catégorie de charges (fin_categories, sens 'charge') :
-- libellé, nature comptable, compte par défaut, ordre, affichage en onglet.
-- Nouvelle nature « services extérieurs » (comptes 61 à 63), à côté de
-- marchandises (60), autres achats et charges (classe 6) et immobilisations (2).
-- Les catégories existantes sont reprises ; aucune facture ne change.
-- Additive et idempotente. Retour arrière : 088_retour_arriere.sql
-- ============================================================================

ALTER TABLE fin_categories DROP CONSTRAINT IF EXISTS fin_categories_type_achat_check;
ALTER TABLE fin_categories ADD CONSTRAINT fin_categories_type_achat_check
  CHECK (type_achat IN ('marchandises', 'autres', 'services', 'immobilisation'));

ALTER TABLE fin_categories ADD COLUMN IF NOT EXISTS onglet BOOLEAN;
-- Reprise : chaque type d'achat existant devient un onglet du Tableau des achats.
UPDATE fin_categories SET onglet = (sens = 'charge') WHERE onglet IS NULL;
ALTER TABLE fin_categories ALTER COLUMN onglet SET DEFAULT true;
ALTER TABLE fin_categories ALTER COLUMN onglet SET NOT NULL;

-- Reprise : les « autres achats » portés par un compte 61, 62 ou 63 sont des services extérieurs.
UPDATE fin_categories SET type_achat = 'services'
 WHERE sens = 'charge' AND type_achat = 'autres' AND compte_defaut ~ '^6[123]';
