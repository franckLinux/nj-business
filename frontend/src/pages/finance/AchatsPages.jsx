// NJ FINANCE — Achats (lot F6, migration 080) et Ventes et facturation (lot F8, 081).
// Les mêmes écrans servent aux deux sens (prop `sens`).
// Achats : factures et avoirs fournisseurs saisis dans NJ FINANCE, ou validés dans
// NJ COMMERCIAL et lus par référence (imputation seulement).
// Ventes : factures, avoirs et proformas clients, PDF au logo de l'entreprise.
// Règlement : « Enregistrer le paiement » crée le mouvement de caisse ou de banque
// (mêmes contrôles que la caisse) ; ou un mouvement déjà saisi est relié ; ou un
// règlement hors caisse ni banque est proposé, valable une fois validé par le directeur.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { useApp } from '@/context/AppContext';
import { useToast } from '@/context/ToastContext';
import { Champ, Tiroir, useDiffere } from '@/components/commercial/ui';
import { exporterExcel } from '@/lib/export';
import { ouvrirFichier, lireFichier } from '@/components/commercial/achats';
import { ChampCompte, Erreur, fmtCompta, fmtDate, aujourdhui } from '@/pages/comptabilite/commun';

const ETATS = {
  Brouillon: 'gris', 'À valider': 'orange', 'À imputer': 'violet', 'À payer': 'orange', 'À encaisser': 'orange', 'Réglée en partie': 'bleu',
  Réglée: 'vert', Validée: 'vert', Annulée: 'rouge', Émise: 'bleu', Facturée: 'vert',
};

// Paramètres de chaque sens.
const CFG = {
  fournisseur: {
    api: '/finance/achats', base: '/finance/achats', fiche: (f) => `/finance/achats/${f.origine}/${f.id}`, action: (id) => `/finance/achats/fin/${id}`,
    tiers: 'Fournisseur', tiersPluriel: 'fournisseurs', titreListe: 'Factures fournisseurs', titreEcheancier: 'Échéancier fournisseurs',
    perms: { saisir: 'finance.achats.saisir', valider: 'finance.achats.valider' }, reste: 'Reste à payer', aPayer: 'À payer',
    ouvertes: '/finance/achats/ouvertes', disponibles: '/finance/achats/sorties-disponibles', mouvement: 'sortie',
  },
  client: {
    api: '/finance/ventes', base: '/finance/ventes', fiche: (f) => `/finance/ventes/${f.id}`, action: (id) => `/finance/ventes/${id}`,
    tiers: 'Client', tiersPluriel: 'clients', titreListe: 'Factures clients', titreEcheancier: 'Échéancier clients',
    perms: { saisir: 'finance.ventes.facturer', valider: 'finance.ventes.valider' }, reste: 'Reste à encaisser', aPayer: 'À encaisser',
    ouvertes: '/finance/ventes/ouvertes', disponibles: '/finance/ventes/entrees-disponibles', mouvement: 'entrée',
  },
};
export function BadgeEtat({ etat }) {
  return <span className={`fin-pastille fin-pastille-${ETATS[etat] || 'gris'}`}>{etat}</span>;
}
function Kpi({ libelle, valeur, aide, ton = '', onClick, actif }) {
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp type={onClick ? 'button' : undefined} className={`fin-kpi ${ton} ${onClick ? 'fin-kpi-filtre' : ''} ${actif ? 'actif' : ''}`} onClick={onClick}>
      <span>{libelle}</span><b>{valeur}</b>{aide && <small>{aide}</small>}
    </Comp>
  );
}
const lienFacture = (f) => CFG[f.sens || 'fournisseur'].fiche(f);
const numeroEcriture = (e) => (e.numero ? `${e.journal_code}-${e.exercice_code}-${String(e.numero).padStart(5, '0')}` : 'brouillard');

// ── Liste ───────────────────────────────────────────────────────────────────
const FILTRES = {
  fournisseur: [['', 'Toutes'], ['a_valider', 'À valider'], ['a_imputer', 'À imputer'], ['a_payer', 'À payer'], ['echues', 'Échues'], ['annulees', 'Annulées']],
  client: [['', 'Tous'], ['a_valider', 'À valider'], ['a_payer', 'À encaisser'], ['echues', 'Échues'], ['annulees', 'Annulés']],
};
// Tableau des achats : un onglet par type d'achat configuré (Configuration → Achats, 088).
// L'ancien filtre par nature (?type=marchandises…) reste accepté pour les liens existants.
const TITRES_TYPE = { marchandises: 'Achats de marchandises', autres: 'Autres achats et charges', services: 'Services extérieurs', immobilisation: 'Achats d\'immobilisations' };
const TITRES_FILTRE = { proformas: 'Factures proforma', factures: 'Factures définitives', avoirs: 'Factures d\'avoir' };
// Tableau de facturation (30/11/2026) : la nature du document en onglets, comme les types d'achat.
// 092 : le tableau des achats en trois listes — factures, demandes d'avoir, avoirs reçus.
const DOCS_FOURN = [['', 'Tous les achats'], ['facture', 'Factures'], ['demandes', 'Demandes d\'avoir'], ['avoir', 'Avoirs reçus']];
const DOCS_CLIENT = [['', 'Tous les documents'], ['proforma', 'Proformas'], ['facture', 'Factures définitives'], ['avoir', 'Factures d\'avoir']];
const TITRES_DOC = { proforma: 'Factures proforma', facture: 'Factures définitives', avoir: 'Factures d\'avoir' };

export function AchatsListePage({ sens = 'fournisseur' }) {
  const C = CFG[sens];
  const { can } = useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filtre = params.get('filtre') || '';
  const typeAchat = sens === 'fournisseur' ? params.get('type') || '' : '';
  const categorie = sens === 'fournisseur' ? params.get('categorie') || '' : '';
  const doc = params.get('doc') || '';
  const [choixAvoirRecu, setChoixAvoirRecu] = useState(false);   // 092 : avoir reçu du fournisseur
  const [onglets, setOnglets] = useState([]);
  useEffect(() => {
    if (sens !== 'fournisseur') return;
    api.get('/finance/achats/referentiels').then((r) => { if (!r?.error) setOnglets((r.categories || []).filter((c) => c.onglet)); });
  }, [sens]);
  const [origine, setOrigine] = useState('');
  const [choixAvoir, setChoixAvoir] = useState(false);   // 091 : facture d'avoir sur réclamation
  const [recherche, setRecherche] = useState('');
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const rech = useDiffere(recherche, 300);
  const charger = useCallback(async () => {
    const q = new URLSearchParams({ filtre, origine, q: rech, type: typeAchat, categorie, doc: doc === 'demandes' ? '' : doc });
    const r = await api.get(`${C.api}?${q}`);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD({ ...r, factures: r.factures.map((f) => ({ ...f, sens })) });
  }, [filtre, origine, rech, typeAchat, categorie, doc, C.api, sens]);
  useEffect(() => { charger(); }, [charger]);
  const choisir = (f) => setParams({ ...(f ? { filtre: f } : {}), ...(typeAchat ? { type: typeAchat } : {}), ...(categorie ? { categorie } : {}),
    ...(doc && f !== 'proformas' ? { doc } : {}) });
  const choisirDoc = (x) => setParams({ ...(filtre && !['proformas', 'factures', 'avoirs'].includes(filtre) ? { filtre } : {}), ...(x ? { doc: x } : {}) });
  const choisirCategorie = (c) => setParams({ ...(filtre ? { filtre } : {}), ...(c ? { categorie: c } : {}) });
  const ongletActif = onglets.find((o) => o.id === categorie);
  const avecActivite = Boolean(d?.factures?.some((f) => f.activite));
  const exporter = () => exporterExcel(sens === 'client' ? 'Factures_clients' : 'Factures_fournisseurs', ['Origine', 'N°', 'Référence', C.tiers, 'Date', 'Échéance', 'Comptes', 'Activité', 'HT', 'Taxes', 'TTC', 'Reste à payer', 'Statut'],
    d.factures.map((f) => [f.origine_libelle, f.numero, f.reference, f.tiers_nom, f.date_facture, f.date_echeance || '', f.comptes || '', f.activite || '', +f.total_ht, +f.total_taxes,
      (f.type === 'avoir' ? -1 : 1) * f.total_ttc, f.reste === null ? '' : +f.reste, f.etat]));
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div>
          <h2>{(sens === 'fournisseur' && (ongletActif?.libelle || TITRES_TYPE[typeAchat])) || (sens === 'client' && (TITRES_DOC[doc] || TITRES_FILTRE[filtre])) || (sens === 'fournisseur' ? 'Tableau des achats' : 'Tableau de facturation')}</h2>
          <p>{sens === 'client'
            ? 'Factures, avoirs et proformas, avec PDF au logo de l\'entreprise. Un encaissement par la caisse ou la banque se fait depuis la facture.'
            : 'Registre des achats : chaque facture est numérotée à l\'enregistrement et ne se supprime jamais (une erreur s\'annule avec un motif). Le directeur autorise le paiement, la caisse paie. Les factures validées dans NJ COMMERCIAL figurent dans la même liste.'}</p>
        </div>
        <div className="cm-actions">
          <button type="button" className="cm-btn cm-secondaire" disabled={!d?.factures?.length} onClick={exporter}>Exporter</button>
          {can(C.perms.saisir) && sens === 'client' && <Link className="cm-btn cm-secondaire" to="/finance/ventes/nouvelle?type=proforma">+ Proforma</Link>}
          {can(C.perms.saisir) && sens === 'client' && <button type="button" className="cm-btn cm-secondaire" onClick={() => setChoixAvoir(true)}>+ Facture d'avoir</button>}
          {sens === 'fournisseur' && can('finance.achats.importer') && <Link className="cm-btn cm-secondaire" to="/finance/achats/lecture">📄 Importer une facture</Link>}
          {can(C.perms.saisir) && sens === 'fournisseur' && <button type="button" className="cm-btn cm-secondaire" onClick={() => setChoixAvoirRecu(true)}>+ Avoir reçu</button>}
          {can(C.perms.saisir) && <Link className="cm-btn cm-primaire" to={`${C.base}/nouvelle`}>+ Nouvelle facture</Link>}
        </div>
      </div>
      {d && (
        <div className="fin-kpis">
          {(sens === 'client' || d.compteurs.a_valider + d.compteurs.brouillons > 0) && <Kpi libelle={sens === 'client' ? 'À valider' : 'Brouillons d\'avant le registre'} valeur={d.compteurs.a_valider + (sens === 'client' ? 0 : d.compteurs.brouillons)} aide={d.compteurs.brouillons ? `${d.compteurs.brouillons} brouillon(s)` : 'Soumises à validation'}
            ton={d.compteurs.a_valider ? 'alerte' : ''} onClick={() => choisir('a_valider')} actif={filtre === 'a_valider'} />}
          {sens === 'fournisseur' ? (
            <Kpi libelle="À imputer (NJ COMMERCIAL)" valeur={d.compteurs.a_imputer} ton={d.compteurs.a_imputer ? 'alerte' : ''}
              onClick={() => choisir('a_imputer')} actif={filtre === 'a_imputer'} aide="Factures validées sans imputation" />
          ) : (
            <Kpi libelle="Proformas émises" valeur={d.compteurs.proformas} aide="En attente de commande" onClick={() => choisirDoc('proforma')} actif={doc === 'proforma'} />
          )}
          <Kpi libelle={C.reste} valeur={fmtCompta(d.compteurs.reste_total, { zero: '0' })} aide={`${d.compteurs.a_payer} facture(s)`}
            onClick={() => choisir('a_payer')} actif={filtre === 'a_payer'} />
          <Kpi libelle="Échu" valeur={fmtCompta(d.compteurs.echu_total, { zero: '0' })} aide={`${d.compteurs.echues} facture(s) en retard`}
            ton={d.compteurs.echues ? 'danger' : 'ok'} onClick={() => choisir('echues')} actif={filtre === 'echues'} />
        </div>
      )}
      {d?.compteurs.hors_caisse_a_valider > 0 && (
        <div className="fin-bandeau">{d.compteurs.hors_caisse_a_valider} règlement(s) hors caisse ni banque attendent la décision du directeur : ouvrez la facture concernée.</div>
      )}
      {sens === 'fournisseur' && (
        <div className="fin-segments" role="tablist" aria-label="Nature du document">
          {DOCS_FOURN.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={doc === k} className={doc === k ? 'actif' : ''} onClick={() => choisirDoc(k)}>{l}</button>
          ))}
        </div>
      )}
      {sens === 'fournisseur' && doc === 'demandes' && <DemandesAvoirListe />}
      {sens === 'fournisseur' && doc !== 'demandes' && (
        <div className="fin-segments" role="tablist" aria-label="Type d'achat">
          {[{ id: '', libelle: 'Tous les achats' }, ...onglets].map((o) => (
            <button key={o.id} type="button" role="tab" aria-selected={categorie === o.id && !(o.id === '' && typeAchat)}
              className={categorie === o.id && !(o.id === '' && typeAchat) ? 'actif' : ''} onClick={() => choisirCategorie(o.id)}>{o.libelle}</button>
          ))}
        </div>
      )}
      {sens === 'client' && (
        <div className="fin-segments" role="tablist" aria-label="Nature du document">
          {DOCS_CLIENT.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={doc === k && !['proformas', 'factures', 'avoirs'].includes(filtre)}
              className={doc === k && !['proformas', 'factures', 'avoirs'].includes(filtre) ? 'actif' : ''} onClick={() => choisirDoc(k)}>{l}</button>
          ))}
        </div>
      )}
      {doc !== 'demandes' && <>
      <div className="fin-onglets" role="tablist">
        {FILTRES[sens].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={filtre === k} className={filtre === k ? 'actif' : ''} onClick={() => choisir(k)}>{l}</button>)}
      </div>
      <div className="fin-filtres">
        <input type="search" className="fin-recherche" placeholder={`N°, référence, ${C.tiers.toLowerCase()}, objet…`} value={recherche} onChange={(e) => setRecherche(e.target.value)} />
        {sens === 'fournisseur' && (
          <select value={origine} onChange={(e) => setOrigine(e.target.value)} aria-label="Origine">
            <option value="">Toutes origines</option><option value="fin">Saisies dans NJ FINANCE</option><option value="com_ff">NJ COMMERCIAL</option>
          </select>
        )}
      </div>
      <Erreur message={erreur} />
      {d && (d.factures.length === 0 ? (
        <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">🧾</div><h3>Aucune facture</h3>
          <p>{filtre ? 'Aucun document dans ce filtre.' : `Enregistrez la première facture ${sens === 'client' ? 'client' : 'fournisseur'} avec « Nouvelle facture ».`}</p></div>
      ) : (
        <div className="cm-table-wrap">
          <table className="cm-table fin-table">
            <thead><tr><th>N°</th><th>{C.tiers}</th><th>Référence</th><th>Date</th><th>Échéance</th><th>Compte</th>{avecActivite && <th>Activité</th>}
              <th className="fin-num">TTC</th><th className="fin-num">{C.reste}</th><th>Statut</th></tr></thead>
            <tbody>
              {d.factures.map((f) => (
                <tr key={f.cle} className="cm-cliquable" tabIndex={0} onClick={() => navigate(lienFacture(f))} onKeyDown={(e) => { if (e.key === 'Enter') navigate(lienFacture(f)); }}>
                  <td className="fin-mono">{f.numero || <span className="cm-sous">brouillon</span>}
                    <div className="cm-sous">{f.type === 'avoir' ? 'Avoir' : f.type === 'proforma' ? 'Proforma' : 'Facture'}{sens === 'fournisseur' ? (f.origine === 'com_ff' ? ' · NJ COMMERCIAL' : ' · NJ FINANCE') : ''}</div></td>
                  <td><b>{f.tiers_nom}</b>{f.objet && <div className="cm-sous">{f.objet}</div>}</td>
                  <td className="fin-mono">{f.reference || '—'}</td>
                  <td>{fmtDate(f.date_facture)}</td>
                  <td className={f.echue ? 'fin-retard' : ''}>{fmtDate(f.date_echeance)}{f.echue && <div className="cm-sous">{f.jours_retard} j de retard</div>}</td>
                  <td className="fin-mono">{f.comptes || '—'}</td>
                  {avecActivite && <td>{f.activite || <span className="cm-sous">—</span>}</td>}
                  <td className="fin-num">{f.type === 'avoir' ? '−' : ''}{fmtCompta(f.total_ttc)}</td>
                  <td className="fin-num fin-fort">{f.reste === null ? '—' : fmtCompta(f.reste, { zero: '0' })}</td>
                  <td><BadgeEtat etat={f.etat} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.total > d.factures.length && <p className="cm-sous">{d.factures.length} premières factures sur {d.total} : affinez la recherche.</p>}
        </div>
      ))}
      </>}
      {choixAvoirRecu && <ChoixAvoirRecu onFermer={() => setChoixAvoirRecu(false)} onChoisir={(url) => navigate(url)} />}
      {choixAvoir && <ChoixFactureAvoir onFermer={() => setChoixAvoir(false)} onChoisir={(fid) => navigate(`/finance/ventes/nouvelle?avoir=${fid}`)} />}
    </div>
  );
}

// ── Saisie (facture ou avoir) ───────────────────────────────────────────────
const ligneVide = (taxeId = '') => ({ prestation_id: '', designation: '', quantite: '1', prix_unitaire: '', remise_pct: '', taxe_id: taxeId, compte: '' });
const nombre = (v) => Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')) || 0;
const calcul = (l, taxes) => {
  const taux = Number(taxes.find((t) => t.id === String(l.taxe_id))?.taux || 0);
  const ht = Math.round(nombre(l.quantite) * nombre(l.prix_unitaire) * (100 - nombre(l.remise_pct)));
  return { ht, taxe: Math.round((ht * taux) / 100) };
};
const ajouterJours = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + Number(n || 0)); return d.toISOString().slice(0, 10); };

export function AchatSaisiePage({ sens = 'fournisseur' }) {
  const C = CFG[sens];
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [ref, setRef] = useState(null);
  const [f, setF] = useState(null);
  const [origineFacture, setOrigineFacture] = useState(null);
  const [erreur, setErreur] = useState('');
  const [doublon, setDoublon] = useState(null);
  const [enCours, setEnCours] = useState(false);
  const [lecture, setLecture] = useState(null);     // lot F7 : pièce lue automatiquement
  const [lignesOrigine, setLignesOrigine] = useState(null);   // 091 : produits de la facture réclamée (avoir client)
  const [apercu, setApercu] = useState(null);       // { url, mime } de la pièce, lue avec le jeton

  useEffect(() => {
    (async () => {
      setLignesOrigine(null);
      const r = await api.get(`${C.api}/referentiels`);
      if (r?.error) { setErreur(r.error); return; }
      setRef(r);
      const tva = r.taxes.find((t) => t.code === 'TVA')?.id || '';
      if (id) {
        const x = await api.get(C.action(id));
        if (x?.error) { setErreur(x.error); return; }
        const fa = x.facture;
        if (fa.facture_origine_id) setOrigineFacture({ numero: fa.origine_numero, reference: fa.origine_reference });
        setPieceExistante(Boolean(x.a_piece || x.piece_lue));
        // 091 : facture d'avoir client — produits de la facture réclamée, cochés s'ils sont crédités.
        if (sens === 'client' && fa.type === 'avoir' && fa.facture_origine_id) {
          const o = await api.get(C.action(fa.facture_origine_id));
          if (o?.error) { setErreur(o.error); return; }
          setLignesOrigine(o.lignes);
          setF({ type: 'avoir', tiers_id: fa.tiers_id, reference: fa.reference, date_facture: fa.date_facture, date_echeance: '', categorie_id: fa.categorie_id,
            objet: fa.objet, observations: fa.observations, conditions_paiement: '', activite_id: fa.activite_id ? String(fa.activite_id) : '',
            facture_origine_id: fa.facture_origine_id, motif_renvoi: fa.motif_renvoi, reclamation_motif: fa.reclamation_motif || '', reclamation_detail: fa.reclamation_detail || '',
            lignes: o.lignes.map((l) => {
              const a = x.lignes.find((y) => y.ligne_origine_id === l.id);
              return { ligne_origine_id: l.id, coche: Boolean(a), quantite: a ? String(Number(a.quantite)) : '', prix_unitaire: String(Number(a ? a.prix_unitaire : l.prix_unitaire)),
                designation: l.designation, taxe_id: l.taxe_id || '', remise_pct: l.remise_pct, prestation_id: '', compte: l.compte,
                reste_qte: Number(l.quantite) - Number(l.credite_qte) + (a ? Number(a.quantite) : 0) };
            }) });
          return;
        }
        setF({ type: fa.type, tiers_id: fa.tiers_id, reference: fa.reference, date_facture: fa.date_facture, date_echeance: fa.date_echeance || '',
          categorie_id: fa.categorie_id, objet: fa.objet, observations: fa.observations, activite_id: fa.activite_id ? String(fa.activite_id) : '',
          facture_origine_id: fa.facture_origine_id, motif_renvoi: fa.motif_renvoi, conditions_paiement: fa.conditions_paiement || '',
          montant_ht: String(Number(fa.total_ht)), montant_tva: String(x.lignes.reduce((t, l) => t + Number(l.montant_taxe), 0)), tva_manuelle: true, compte: x.lignes[0]?.compte || '',
          autres_taxes: (x.autres_taxes || []).map((t) => ({ taxe_id: t.taxe_id, montant: String(Number(t.montant)), sens: t.sens })), demande: { actif: false, motif: '', montant: '', detail: '' },
          taxe_id: x.lignes.find((l) => l.taxe_id)?.taxe_id || (Number(fa.total_taxes) ? tva : ''),
          lignes: x.lignes.map((l) => ({ prestation_id: l.prestation_id || '', designation: l.designation, quantite: String(Number(l.quantite)),
            prix_unitaire: String(Number(l.prix_unitaire)), remise_pct: Number(l.remise_pct) ? String(Number(l.remise_pct)) : '', taxe_id: l.taxe_id || '', compte: l.compte })) });
        return;
      }
      const origine = params.get('avoir');
      if (origine) {
        const o = await api.get(C.action(origine));
        if (o?.error) { setErreur(o.error); return; }
        setOrigineFacture({ numero: o.facture.numero, reference: o.facture.reference });
        if (sens === 'client') {
          // 091 : facture d'avoir sur réclamation — produits de la facture réclamée, à cocher.
          setLignesOrigine(o.lignes);
          setF({ type: 'avoir', tiers_id: o.facture.tiers_id, reference: o.facture.reference || '', date_facture: aujourdhui(), date_echeance: '',
            categorie_id: o.facture.categorie_id, objet: `Avoir sur la facture ${o.facture.numero}`, observations: '', conditions_paiement: '',
            activite_id: o.facture.activite_id ? String(o.facture.activite_id) : '', facture_origine_id: origine, reclamation_motif: '', reclamation_detail: '',
            lignes: o.lignes.map((l) => {
              const reste = Number(l.quantite) - Number(l.credite_qte);
              return { ligne_origine_id: l.id, coche: false, quantite: reste > 0 ? String(reste) : '', prix_unitaire: String(Number(l.prix_unitaire)),
                designation: l.designation, taxe_id: l.taxe_id || '', remise_pct: l.remise_pct, prestation_id: '', compte: l.compte, reste_qte: reste };
            }) });
          return;
        }
        setF({ type: 'avoir', tiers_id: o.facture.tiers_id, reference: '', date_facture: aujourdhui(), date_echeance: '', categorie_id: o.facture.categorie_id,
          objet: `Avoir sur ${o.facture.numero}`, observations: '', conditions_paiement: '', activite_id: o.facture.activite_id ? String(o.facture.activite_id) : '', facture_origine_id: origine,
          ...(() => {
            // 092 : avoir reçu par rapport à une demande d'avoir — montant réclamé proposé (HT au prorata de la facture).
            // Montant réclamé (TTC) réparti en HT + TVA au taux de la facture, sans centimes : le total est exactement le montant réclamé.
            const dem = (o.demandes_avoir || []).find((x) => x.id === params.get('demande') && x.statut === 'en_attente');
            const tvaFacture = o.lignes.reduce((t, l) => t + Number(l.montant_taxe), 0);
            const taxeFacture = o.lignes.find((l) => l.taxe_id)?.taxe_id || tva;
            const taux = tvaFacture > 0 ? Number(r.taxes.find((t) => t.id === String(taxeFacture))?.taux || 0) : 0;
            if (!dem) return { demande_avoir_id: '', montant_ht: '', montant_tva: '', taxe_id: tvaFacture > 0 ? taxeFacture : '' };
            const m = Math.round(Number(dem.montant));
            const ht = Math.round((m * 100) / (100 + taux));
            return { demande_avoir_id: dem.id, montant_ht: String(ht), taxe_id: taux ? String(taxeFacture) : '', montant_tva: taux ? String(m - ht) : '', tva_manuelle: true };
          })(),
          compte: o.lignes[0]?.compte || '', autres_taxes: [], demande: { actif: false, motif: '', montant: '', detail: '' },
          lignes: o.lignes.map((l) => ({ prestation_id: l.prestation_id || '', designation: l.designation, quantite: String(Number(l.quantite)),
            prix_unitaire: String(Number(l.prix_unitaire)), remise_pct: '', taxe_id: l.taxe_id || '', compte: l.compte })) });
        return;
      }
      const eid = sens === 'fournisseur' ? params.get('extraction') : null;
      if (eid) {
        const e = await api.get(`/finance/achats/extractions/${eid}`);
        if (e?.error) { setErreur(e.error); return; }
        if (e.statut !== 'a_verifier') {
          setErreur(e.statut === 'utilisee' ? 'Cette pièce a déjà servi à une facture.' : 'Cette lecture n\'est plus à vérifier : reprenez-la depuis « Import et lecture automatique ».');
          return;
        }
        setLecture(e);
        const c = e.champs || {};
        const taux = c.taux_tva?.valeur;
        const taxe = taux === 0 ? '' : (e.taxe_proposee?.id || tva);
        const lues = c.lignes?.valeur?.length ? c.lignes.valeur : [];
        setF({ type: 'facture', extraction_id: eid, tiers_id: c.fournisseur?.valeur?.id || '', reference: c.reference?.valeur || '',
          date_facture: c.date_facture?.valeur || aujourdhui(), date_echeance: c.date_echeance?.valeur || '', conditions_paiement: '',
          categorie_id: r.categories.find((x) => x.code === 'FOURN')?.id || r.categories[0]?.id || '', objet: '', observations: '', activite_id: '',
          // Registre des achats (090) : montant global lu sur la pièce (HT et TVA), sans les lignes.
          montant_ht: c.total_ht?.valeur !== null && c.total_ht?.valeur !== undefined ? String(c.total_ht.valeur)
            : (lues.length ? String(lues.reduce((t, l) => t + Number(l.quantite || 0) * Number(l.prix_unitaire || 0), 0)) : ''),
          montant_tva: c.total_tva?.valeur !== null && c.total_tva?.valeur !== undefined ? String(c.total_tva.valeur) : '',
          tva_manuelle: c.total_tva?.valeur !== null && c.total_tva?.valeur !== undefined, taxe_id: taxe, compte: '',
          autres_taxes: [], demande: { actif: false, motif: '', montant: '', detail: '' },
          lignes: lues.length ? lues.map((l) => ({ ...ligneVide(taxe), designation: l.designation, quantite: String(l.quantite), prix_unitaire: String(l.prix_unitaire) }))
            : [ligneVide(taxe)] });
        return;
      }
      setF({ type: sens === 'client' && params.get('type') === 'proforma' ? 'proforma' : 'facture', tiers_id: params.get('tiers') || '', reference: '',
        date_facture: aujourdhui(), date_echeance: '', conditions_paiement: '',
        categorie_id: r.categories.find((c) => c.code === (sens === 'client' ? 'PRESTA' : 'FOURN'))?.id || r.categories[0]?.id || '', objet: '', observations: '', activite_id: '',
        montant_ht: '', montant_tva: '', taxe_id: tva, compte: '', autres_taxes: [], demande: { actif: false, motif: '', montant: '', detail: '' },
        lignes: [ligneVide(tva)] });
    })();
  }, [id, params, C, sens]);

  // La pièce lue s'affiche à côté du formulaire (fichier privé, lu avec le jeton).
  useEffect(() => {
    if (!lecture) return undefined;
    let url = null; let fini = false;
    api.fichier(`/finance/achats/extractions/${lecture.id}/fichier`).then((x) => {
      if (fini) return;
      if (x.error) { setApercu({ erreur: x.error }); return; }
      url = URL.createObjectURL(x.blob); setApercu({ url, mime: x.type || lecture.mime });
    });
    return () => { fini = true; if (url) URL.revokeObjectURL(url); };
  }, [lecture]);

  const totaux = useMemo(() => {
    if (!f || !ref) return { ht: 0, taxe: 0 };
    if (sens === 'fournisseur') {
      // 092 : autres taxes ajoutées (+) ou retenues (−).
      const autres = (f.autres_taxes || []).reduce((t, x) => t + (x.sens === 'retenue' ? -1 : 1) * Math.round(nombre(x.montant) * 100), 0);
      return { ht: Math.round(nombre(f.montant_ht) * 100), tva: Math.round(nombre(f.montant_tva) * 100), autres, taxe: Math.round(nombre(f.montant_tva) * 100) + autres };
    }
    return f.lignes.filter((l) => !lignesOrigine || l.coche).reduce((t, l) => { const m = calcul(l, ref.taxes); return { ht: t.ht + m.ht, taxe: t.taxe + m.taxe }; }, { ht: 0, taxe: 0 });
  }, [f, ref, sens, lignesOrigine]);
  const [piece, setPiece] = useState(null);      // 090 : pièce jointe (PDF ou photo), hors lecture automatique
  const [pieceExistante, setPieceExistante] = useState(false);   // 092 : la pièce jointe est obligatoire
  const [nouvelleCat, setNouvelleCat] = useState(false);         // 092 : catégorie créée depuis la facture

  if (erreur && !f) return <div className="cm-page"><Link to={C.base} className="fin-lien">‹ {C.titreListe}</Link><Erreur message={erreur} /></div>;
  if (!f || !ref) return <div className="loading-msg">Chargement…</div>;
  if (!ref.categories.length) {
    return (
      <div className="cm-page fin-page">
        <Link to={C.base} className="fin-lien">‹ {C.titreListe}</Link>
        <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">⚙️</div><h3>Paramétrage à faire</h3>
          <p>Aucune catégorie de {sens === 'client' ? 'produits' : 'charges'} : créez le paramétrage standard dans Configuration → Facturation.</p>
          <Link className="cm-btn cm-primaire" to="/config" state={{ onglet: 'facturation' }}>Ouvrir la configuration</Link></div>
      </div>
    );
  }
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setLigne = (i, k, v) => setF((x) => ({ ...x, lignes: x.lignes.map((l, j) => (j === i ? { ...l, [k]: v } : l)) }));
  const fournisseur = ref.tiers.find((t) => t.id === String(f.tiers_id));
  // Lot F7 : niveau de confiance d'un champ lu, tant que la valeur proposée n'a pas été changée.
  const champsLus = lecture?.champs || {};
  const lu = (cle, valeur) => {
    const c = champsLus[cle];
    if (!lecture || !c) return null;
    const proposee = cle === 'fournisseur' ? c.valeur?.id : c.valeur;
    if (proposee === null || proposee === undefined || String(proposee) !== String(valeur ?? '')) return null;
    return <span className={`fin-confiance fin-confiance-${c.confiance}`} title="Valeur lue sur la pièce">lu · {c.confiance}</span>;
  };
  const aVerifier = (cle, valeur) => (lu(cle, valeur) && champsLus[cle].confiance !== 'haute' ? 'fin-lu-a-verifier' : undefined);
  const categorie = ref.categories.find((c) => c.id === String(f.categorie_id));
  const proforma = f.type === 'proforma';
  const echeanceAuto = !f.date_facture ? '' : f.type === 'facture' && fournisseur ? ajouterJours(f.date_facture, fournisseur.delai)
    : proforma ? ajouterJours(f.date_facture, 30) : '';
  const enregistrer = async (soumettre) => {
    setErreur(''); setDoublon(null); setEnCours(true);
    let corps;
    if (sens === 'fournisseur') {
      // Registre des achats (090) : montant global, sans lignes ; enregistrée aussitôt (numéro et écriture).
      let fichier = {};
      if (piece) {
        try { fichier = { nom_fichier: piece.name, data_base64: await lireFichier(piece) }; } catch (e) { setEnCours(false); setErreur(e.message); return; }
      }
      const { lignes, tva_manuelle, motif_renvoi, demande, compte, ...reste } = f;
      corps = { ...reste, ...fichier,
        autres_taxes: (f.autres_taxes || []).filter((t) => t.taxe_id && nombre(t.montant) > 0),
        ...(demande?.actif ? { demande_avoir: { motif: demande.motif, montant: demande.montant, detail: demande.detail } } : {}) };
    } else if (lignesOrigine) {
      corps = { ...f, soumettre, lignes: f.lignes.filter((l) => l.coche).map((l) => ({ ligne_origine_id: l.ligne_origine_id, quantite: l.quantite, prix_unitaire: l.prix_unitaire })) };
    } else {
      corps = { ...f, soumettre, lignes: f.lignes.filter((l) => l.designation.trim() || nombre(l.prix_unitaire)) };
    }
    const r = id ? await api.put(C.action(id), corps) : await api.post(C.api, corps);
    setEnCours(false);
    if (r?.error) { setErreur(r.error); setDoublon(r.doublon || null); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    toast(sens === 'fournisseur' ? `Enregistrée au registre des achats sous le n° ${r.numero}${r.demande_avoir ? ` ; demande d'avoir ${r.demande_avoir.numero} envoyée` : ''}.`
      : soumettre ? 'Facture enregistrée et soumise à validation.' : 'Brouillon enregistré.', 'success');
    navigate(C.action(r.id));
  };
  // TVA proposée au taux de la taxe choisie, tant que le montant n'a pas été saisi à la main.
  const tauxDe = (taxeId) => Number(ref.taxes.find((t) => t.id === String(taxeId))?.taux || 0);
  const tvaAuto = (ht, taxeId) => (taxeId && nombre(ht) ? String(Math.round(nombre(ht) * tauxDe(taxeId)) / 100) : '');
  const setMontantHt = (e) => { const v = e.target.value; setF((x) => ({ ...x, montant_ht: v, ...(x.tva_manuelle ? {} : { montant_tva: tvaAuto(v, x.taxe_id) }) })); };
  const setTaxe = (e) => { const v = e.target.value; setF((x) => ({ ...x, taxe_id: v, tva_manuelle: false, montant_tva: v ? tvaAuto(x.montant_ht, v) : '' })); };
  const setMontantTva = (e) => { const v = e.target.value; setF((x) => ({ ...x, montant_tva: v, tva_manuelle: true })); };
  const majTaxe = (i, champs) => setF((x) => ({ ...x, autres_taxes: x.autres_taxes.map((t, j) => (j === i ? { ...t, ...champs } : t)) }));
  const avoir = f.type === 'avoir';
  const nature = proforma ? 'proforma' : avoir ? 'avoir' : 'facture';
  const titres = {
    proforma: id ? 'Modifier la proforma' : 'Nouvelle proforma',
    avoir: id ? (sens === 'client' ? "Modifier la facture d'avoir" : "Modifier l'avoir") : (sens === 'client' ? "Nouvelle facture d'avoir" : 'Nouvel avoir fournisseur'),
    facture: id ? 'Modifier la facture' : `Nouvelle facture ${sens === 'client' ? 'client' : 'fournisseur'}`,
  };
  const intro = avoir && lignesOrigine ? `Facture d'avoir sur réclamation, établie à partir de la facture ${origineFacture?.numero || ''} : indiquez le motif, cochez les produits concernés et la quantité ou le prix à créditer. Le directeur la valide.`
    : avoir ? `Avoir sur la facture ${origineFacture?.numero || ''}${origineFacture?.reference ? ` (réf. ${origineFacture.reference})` : ''} : il réduit ce qui reste à ${sens === 'client' ? 'encaisser' : 'payer'}.`
    : proforma ? 'La proforma reçoit son numéro (PRO-…) à l\'émission et se transforme ensuite en facture en un clic. Elle ne passe aucune écriture.'
      : sens === 'client' ? 'Le numéro (FAC-…) est attribué à la validation, qui passe aussi l\'écriture de vente. Une autre personne que vous doit valider.'
        : 'Registre des achats : saisissez le montant global de la facture (HT, TVA). Elle reçoit son numéro et son écriture d\'achat dès l\'enregistrement, et ne se supprime plus : une erreur s\'annule avec un motif.';
  return (
    <div className={`cm-page fin-page${lecture ? ' fin-page-large' : ''}`}>
      <Link to={id ? C.action(id) : C.base} className="fin-lien">‹ {id ? 'Retour au document' : C.titreListe}</Link>
      <div className="cm-entete">
        <div>
          <h2>{titres[nature]}</h2>
          <p>{intro}</p>
        </div>
      </div>
      <div className={lecture ? 'fin-saisie-lue' : undefined}><div>
      {f.motif_renvoi && <div className="fin-bandeau">Renvoyée au brouillon : {f.motif_renvoi}</div>}
      <Erreur message={erreur} />
      {lecture && <CarteLecture lecture={lecture} totaux={totaux} fournisseurChoisi={Boolean(f.tiers_id)} />}
      {doublon && <div className="fin-bandeau">Pièce déjà enregistrée : <Link to={`/finance/achats/${doublon.origine}/${doublon.id}`}>ouvrir la facture existante</Link></div>}
      <section className="fin-carte">
        <div className="cm-grille">
          <Champ label={C.tiers} requis id="a-tiers" aide={<>{fournisseur ? `Délai de paiement : ${fournisseur.delai} jours` : <Link to="/config" state={{ onglet: sens === 'client' ? 'clients' : 'fournisseurs' }}>Créer un {C.tiers.toLowerCase()}</Link>}{lu('fournisseur', f.tiers_id)}</>}>
            <select id="a-tiers" className={aVerifier('fournisseur', f.tiers_id)} value={f.tiers_id} disabled={avoir} onChange={set('tiers_id')}>
              <option value="">— choisir —</option>
              {ref.tiers.map((t) => <option key={t.id} value={t.id}>{t.nom}{t.nui ? ` · ${t.nui}` : ''}</option>)}
            </select>
          </Champ>
          {sens === 'client' ? (
            <Champ label="Référence du client" id="a-ref" aide="Son bon de commande, facultatif"><input id="a-ref" value={f.reference} maxLength={60} onChange={set('reference')} /></Champ>
          ) : (
            <Champ label={avoir ? "Référence de l'avoir du fournisseur" : 'Référence de la facture du fournisseur'} requis id="a-ref" aide={<>Numéro porté sur la pièce reçue{lu('reference', f.reference)}</>}>
              <input id="a-ref" className={aVerifier('reference', f.reference)} value={f.reference} maxLength={60} onChange={set('reference')} />
            </Champ>
          )}
          <Champ label={avoir ? "Date de l'avoir" : proforma ? 'Date de la proforma' : 'Date de la facture'} requis id="a-date" aide={lu('date_facture', f.date_facture)}><input id="a-date" className={aVerifier('date_facture', f.date_facture)} type="date" value={f.date_facture} onChange={set('date_facture')} /></Champ>
          {!avoir && (
            <Champ label={proforma ? 'Valable jusqu\'au' : 'Échéance'} id="a-ech" aide={echeanceAuto && !f.date_echeance ? `Par défaut : ${fmtDate(echeanceAuto)}` : lu('date_echeance', f.date_echeance)}>
              <input id="a-ech" className={aVerifier('date_echeance', f.date_echeance)} type="date" value={f.date_echeance} min={f.date_facture} onChange={set('date_echeance')} />
            </Champ>
          )}
          <Champ label={sens === 'client' ? 'Type de service (nature)' : 'Catégorie'} requis id="a-cat" aide={categorie ? `${categorie.type_achat ? `${ref.types_achat[categorie.type_achat]} · ` : ''}compte par défaut ${categorie.compte_defaut}` : undefined}>
            <select id="a-cat" value={f.categorie_id} disabled={avoir} onChange={set('categorie_id')}>
              {ref.categories.map((c) => <option key={c.id} value={c.id}>{c.libelle}</option>)}
            </select>
            {sens === 'fournisseur' && !avoir && <button type="button" className="cm-lien" onClick={() => setNouvelleCat(true)}>+ Nouvelle catégorie</button>}
          </Champ>
          {ref.ong && (
            <Champ label="Activité / projet" id="a-act">
              <select id="a-act" value={f.activite_id} onChange={set('activite_id')}>
                <option value="">— Non ventilé —</option>
                {ref.activites.map((a) => <option key={a.id} value={a.id}>{a.nom}</option>)}
              </select>
            </Champ>
          )}
          {lignesOrigine && (<>
            <Champ label="Motif de la réclamation" requis id="a-motif">
              <select id="a-motif" value={f.reclamation_motif} onChange={set('reclamation_motif')}>
                <option value="">— choisir —</option>
                {Object.entries(ref.motifs_reclamation || {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Champ>
            <Champ label="Commentaire de la réclamation" requis={f.reclamation_motif === 'autre'} id="a-rec">
              <input id="a-rec" value={f.reclamation_detail} maxLength={500} onChange={set('reclamation_detail')} placeholder="Ce que le client réclame" />
            </Champ>
          </>)}
          <Champ label="Objet" pleine id="a-objet"><input id="a-objet" value={f.objet} maxLength={300} onChange={set('objet')}
            placeholder={sens === 'client' ? 'Ex. Mission d\'assistance comptable — mars' : 'Ex. Fournitures de bureau du mois de mars'} /></Champ>
          {sens === 'client' && !avoir && (
            <Champ label="Conditions de paiement" pleine id="a-cond" aide="Imprimées sur le PDF">
              <input id="a-cond" value={f.conditions_paiement} maxLength={300} onChange={set('conditions_paiement')} placeholder="Ex. Virement à 30 jours, IBAN …" />
            </Champ>
          )}
        </div>
      </section>
      {sens === 'fournisseur' ? (<>
      <section className="fin-carte">
        <h3 className="fin-titre-section">Montant de la {avoir ? 'pièce' : 'facture'}</h3>
        <div className="cm-grille">
          <Champ label="Montant HT" requis id="a-ht" aide={lu('total_ht', f.montant_ht)}>
            <input id="a-ht" className={`fin-num ${aVerifier('total_ht', f.montant_ht) || ''}`} inputMode="decimal" value={f.montant_ht} onChange={setMontantHt} placeholder="0" />
          </Champ>
          <Champ label="TVA" id="a-taxe" aide={f.taxe_id ? `Taux ${tauxDe(f.taxe_id)} % : montant proposé, modifiable` : 'Facture sans TVA'}>
            <select id="a-taxe" value={f.taxe_id} onChange={setTaxe}>
              <option value="">Sans TVA</option>
              {ref.taxes.map((t) => <option key={t.id} value={t.id}>{t.code} {Number(t.taux)} %</option>)}
            </select>
          </Champ>
          <Champ label="Montant de la TVA" id="a-tva" aide={lu('total_tva', f.montant_tva)}>
            <input id="a-tva" className={`fin-num ${aVerifier('total_tva', f.montant_tva) || ''}`} inputMode="decimal" value={f.montant_tva} disabled={!f.taxe_id}
              onChange={setMontantTva} placeholder="0" />
          </Champ>
          {!lecture && (
            <Champ label={avoir ? 'Avoir du fournisseur (pièce jointe)' : 'Facture du fournisseur (pièce jointe)'} requis={!pieceExistante} pleine id="a-piece"
              aide={pieceExistante ? 'Une pièce est déjà jointe ; choisissez un fichier pour la remplacer' : 'Obligatoire : PDF ou photo de la pièce reçue'}>
              <input id="a-piece" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setPiece(e.target.files?.[0] || null)} />
            </Champ>
          )}
        </div>
        <h4 className="fin-sous-titre">Autres taxes</h4>
        <p className="cm-sous">Précompte, timbre, taxe communale… : autant que nécessaire. Une taxe <b>ajoutée</b> augmente le montant dû au fournisseur ; une <b>retenue</b> à la source le diminue (vous la reversez à l'État).</p>
        {(f.autres_taxes || []).length > 0 && (
          <table className="cm-table fin-table fin-saisie-lignes">
            <thead><tr><th>Taxe</th><th style={{ width: 160 }}>Effet</th><th className="fin-num" style={{ width: 160 }}>Montant</th><th aria-label="Retirer" /></tr></thead>
            <tbody>{f.autres_taxes.map((t, i) => (
              <tr key={i}>
                <td><select aria-label={`Autre taxe ${i + 1}`} value={t.taxe_id} onChange={(e) => majTaxe(i, { taxe_id: e.target.value, montant: tvaAuto(f.montant_ht, e.target.value) })}>
                  <option value="">— choisir —</option>{ref.taxes.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.intitule} ({Number(x.taux)} %)</option>)}</select></td>
                <td><select aria-label={`Effet de la taxe ${i + 1}`} value={t.sens} onChange={(e) => majTaxe(i, { sens: e.target.value })}>
                  <option value="ajoutee">Ajoutée au total</option><option value="retenue">Retenue à la source</option></select></td>
                <td><input aria-label={`Montant de la taxe ${i + 1}`} className="fin-num" inputMode="decimal" value={t.montant} onChange={(e) => majTaxe(i, { montant: e.target.value })} /></td>
                <td><button type="button" className="cm-btn-lien" aria-label="Retirer la taxe" onClick={() => setF((x) => ({ ...x, autres_taxes: x.autres_taxes.filter((_, j) => j !== i) }))}>✕</button></td>
              </tr>))}</tbody>
          </table>
        )}
        <button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => setF((x) => ({ ...x, autres_taxes: [...(x.autres_taxes || []), { taxe_id: '', montant: '', sens: 'ajoutee' }] }))}>+ Ajouter une taxe</button>
        <div className="fin-totaux">
          <div><span>Total HT</span><b>{fmtCompta(totaux.ht / 100, { zero: '0' })}</b></div>
          <div><span>TVA</span><b>{fmtCompta(totaux.tva / 100, { zero: '0' })}</b></div>
          {totaux.autres !== 0 && <div><span>Autres taxes</span><b>{fmtCompta(totaux.autres / 100, { zero: '0' })}</b></div>}
          <div className="fin-totaux-ttc"><span>{avoir ? 'Total de l\'avoir' : 'Net à payer'}</span><b>{fmtCompta((totaux.ht + totaux.taxe) / 100, { zero: '0' })}</b></div>
        </div>
      </section>
      {!avoir && !id && (
        <section className="fin-carte">
          <label className="fin-case"><input type="checkbox" checked={f.demande.actif} onChange={(e) => setF((x) => ({ ...x, demande: { ...x.demande, actif: e.target.checked } }))} />
            <b>Demande d'avoir</b> — le fournisseur a facturé un produit qui ne devait pas l'être, ou à un mauvais prix</label>
          {f.demande.actif && (<>
            <p className="cm-sous">Le montant réclamé est retenu sur le paiement de la facture jusqu'à la réception de l'avoir (bouton « Avoir reçu » du tableau des achats).</p>
            <div className="cm-grille">
              <Champ label="Motif" requis id="a-dmot"><select id="a-dmot" value={f.demande.motif} onChange={(e) => setF((x) => ({ ...x, demande: { ...x.demande, motif: e.target.value } }))}>
                <option value="">— choisir —</option>{Object.entries(ref.motifs_demande_avoir || {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Champ>
              <Champ label="Montant réclamé (TTC)" requis id="a-dmt"><input id="a-dmt" className="fin-num" inputMode="decimal" value={f.demande.montant}
                onChange={(e) => setF((x) => ({ ...x, demande: { ...x.demande, montant: e.target.value } }))} /></Champ>
              <Champ label="Précision" requis={f.demande.motif === 'autre'} pleine id="a-ddet"><input id="a-ddet" value={f.demande.detail} maxLength={500} placeholder="Produit ou ligne concerné, prix convenu…"
                onChange={(e) => setF((x) => ({ ...x, demande: { ...x.demande, detail: e.target.value } }))} /></Champ>
            </div>
          </>)}
        </section>
      )}
      </>) : lignesOrigine ? (
      <section className="fin-carte">
        <h3 className="fin-titre-section">Produits de la facture réclamée</h3>
        <p className="cm-sous">Cochez les produits concernés par la réclamation. Quantité : ce qui est repris ou annulé ; prix unitaire : modifiez-le pour une erreur de prix ou une remise.
          On ne crédite jamais plus que ce qui a été facturé, avoirs déjà passés compris.</p>
        <div className="cm-table-wrap">
          <table className="cm-table fin-table fin-saisie-lignes">
            <thead><tr><th aria-label="Crédité" style={{ width: 36 }} /><th>Produit ou prestation</th><th className="fin-num">Reste créditable</th>
              <th className="fin-num" style={{ width: 110 }}>Qté créditée</th><th className="fin-num" style={{ width: 140 }}>Prix unit. HT</th><th>Taxe</th><th className="fin-num">Montant HT</th></tr></thead>
            <tbody>
              {f.lignes.map((l, i) => {
                const m = calcul(l, ref.taxes);
                const t = ref.taxes.find((x) => x.id === String(l.taxe_id));
                return (
                  <tr key={l.ligne_origine_id} className={l.coche ? '' : 'fin-ligne-annulee'}>
                    <td><input type="checkbox" aria-label={`Créditer ${l.designation}`} checked={l.coche} disabled={!(l.reste_qte > 0)} onChange={(e) => setLigne(i, 'coche', e.target.checked)} /></td>
                    <td>{l.designation}{Number(l.remise_pct) ? <div className="cm-sous">remise {Number(l.remise_pct)} %</div> : null}</td>
                    <td className="fin-num">{l.reste_qte > 0 ? l.reste_qte.toLocaleString('fr-FR') : 'déjà tout crédité'}</td>
                    <td><input aria-label={`Quantité créditée ${l.designation}`} className="fin-num" inputMode="decimal" value={l.quantite} disabled={!l.coche} onChange={(e) => setLigne(i, 'quantite', e.target.value)} /></td>
                    <td><input aria-label={`Prix crédité ${l.designation}`} className="fin-num" inputMode="decimal" value={l.prix_unitaire} disabled={!l.coche} onChange={(e) => setLigne(i, 'prix_unitaire', e.target.value)} /></td>
                    <td>{t ? `${t.code} ${Number(t.taux)} %` : '—'}</td>
                    <td className="fin-num">{l.coche ? fmtCompta(m.ht / 100, { zero: '0' }) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="fin-totaux">
          <div><span>Total HT crédité</span><b>{fmtCompta(totaux.ht / 100, { zero: '0' })}</b></div>
          <div><span>Taxes</span><b>{fmtCompta(totaux.taxe / 100, { zero: '0' })}</b></div>
          <div className="fin-totaux-ttc"><span>Total TTC de l'avoir</span><b>{fmtCompta((totaux.ht + totaux.taxe) / 100, { zero: '0' })}</b></div>
        </div>
      </section>
      ) : (
      <section className="fin-carte">
        <h3 className="fin-titre-section">Lignes</h3>
        <div className="cm-table-wrap">
          <table className="cm-table fin-table fin-saisie-lignes">
            <thead><tr><th>Désignation</th><th className="fin-num" style={{ width: 80 }}>Qté</th>
              <th className="fin-num" style={{ width: 120 }}>Prix unit. HT</th><th className="fin-num" style={{ width: 70 }}>Remise %</th>
              <th style={{ width: 110 }}>Taxe</th><th style={{ width: 100 }}>Compte</th><th className="fin-num" style={{ width: 120 }}>Montant HT</th><th aria-label="Retirer" /></tr></thead>
            <tbody>
              {f.lignes.map((l, i) => {
                const m = calcul(l, ref.taxes);
                return (
                  <tr key={i}>
                    <td><input aria-label={`Désignation ligne ${i + 1}`} value={l.designation} maxLength={300} onChange={(e) => setLigne(i, 'designation', e.target.value)} /></td>
                    <td><input aria-label={`Quantité ligne ${i + 1}`} className="fin-num" inputMode="decimal" value={l.quantite} onChange={(e) => setLigne(i, 'quantite', e.target.value)} /></td>
                    <td><input aria-label={`Prix ligne ${i + 1}`} className="fin-num" inputMode="decimal" value={l.prix_unitaire} onChange={(e) => setLigne(i, 'prix_unitaire', e.target.value)} /></td>
                    <td><input aria-label={`Remise ligne ${i + 1}`} className="fin-num" inputMode="decimal" value={l.remise_pct} onChange={(e) => setLigne(i, 'remise_pct', e.target.value)} /></td>
                    <td><select aria-label={`Taxe ligne ${i + 1}`} value={l.taxe_id} onChange={(e) => setLigne(i, 'taxe_id', e.target.value)}>
                      <option value="">Aucune</option>{ref.taxes.map((t) => <option key={t.id} value={t.id}>{t.code} {Number(t.taux)} %</option>)}</select></td>
                    <td><input aria-label={`Compte ligne ${i + 1}`} className="fin-mono" value={l.compte} maxLength={20} placeholder={categorie?.compte_defaut}
                      onChange={(e) => setLigne(i, 'compte', e.target.value.trim())} /></td>
                    <td className="fin-num">{fmtCompta(m.ht / 100, { zero: '0' })}</td>
                    <td><button type="button" className="cm-btn-icone" title="Retirer la ligne" disabled={f.lignes.length === 1}
                      onClick={() => setF((x) => ({ ...x, lignes: x.lignes.filter((_, j) => j !== i) }))}>✕</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <button type="button" className="cm-btn cm-secondaire" onClick={() => setF((x) => ({ ...x, lignes: [...x.lignes, ligneVide(x.lignes[x.lignes.length - 1]?.taxe_id || '')] }))}>+ Ajouter une ligne</button>
        <div className="fin-totaux">
          <div><span>Total HT</span><b>{fmtCompta(totaux.ht / 100, { zero: '0' })}</b></div>
          <div><span>Taxes</span><b>{fmtCompta(totaux.taxe / 100, { zero: '0' })}</b></div>
          <div className="fin-totaux-ttc"><span>Total TTC</span><b>{fmtCompta((totaux.ht + totaux.taxe) / 100, { zero: '0' })}</b></div>
        </div>
      </section>
      )}
      <section className="fin-carte">
        <Champ label="Observations" id="a-obs"><textarea id="a-obs" rows={2} maxLength={2000} value={f.observations} onChange={set('observations')} /></Champ>
      </section>
      <div className="fin-barre-actions">
        <Link className="cm-btn cm-secondaire" to={id ? C.action(id) : C.base}>Annuler</Link>
        {sens === 'fournisseur' ? (
          <button type="button" className="cm-btn cm-primaire" disabled={enCours || !(totaux.ht + totaux.taxe > 0) || (!lecture && !piece && !pieceExistante)}
            onClick={() => enregistrer(false)}>{avoir ? 'Enregistrer l\'avoir' : 'Enregistrer la facture'}</button>
        ) : <>
        <button type="button" className={`cm-btn ${proforma ? 'cm-primaire' : 'cm-secondaire'}`} disabled={enCours} onClick={() => enregistrer(false)}>Enregistrer{proforma ? '' : ' le brouillon'}</button>
        {!proforma && <button type="button" className="cm-btn cm-primaire" disabled={enCours || (lignesOrigine && !f.lignes.some((l) => l.coche))}
          onClick={() => enregistrer(true)}>{lignesOrigine ? 'Enregistrer et soumettre au directeur' : 'Enregistrer et soumettre à validation'}</button>}
        </>}
      </div>
      </div>
      {lecture && (
        <aside className="fin-piece-lue" aria-label="Pièce lue">
          <div className="fin-piece-lue-tete"><b>{lecture.fichier_nom}</b>
            {apercu?.url && <a href={apercu.url} target="_blank" rel="noopener noreferrer">Agrandir</a>}</div>
          {!apercu && <div className="loading-msg">Chargement de la pièce…</div>}
          {apercu?.erreur && <Erreur message={apercu.erreur} />}
          {apercu?.url && (/pdf/.test(apercu.mime)
            ? <iframe title="Pièce lue" src={`${apercu.url}#navpanes=0&view=FitH`} />
            : <img alt="Pièce lue" src={apercu.url} />)}
        </aside>
      )}
      </div>
      {nouvelleCat && <NouvelleCategorieTiroir ref_={ref} onFermer={() => setNouvelleCat(false)} onFait={async (cid) => {
        setNouvelleCat(false);
        const r = await api.get(`${C.api}/referentiels`);
        if (!r?.error) setRef(r);
        setF((x) => ({ ...x, categorie_id: cid }));
      }} />}
    </div>
  );
}

// Lot F7 : ce qui a été lu, ce qui reste à vérifier.
const MOTEURS_LECTURE = { texte_pdf: 'texte du PDF', ocr_image: 'photo lue par OCR', ocr_pdf: 'PDF scanné lu par OCR' };
function CarteLecture({ lecture, totaux, fournisseurChoisi }) {
  const c = lecture.champs || {};
  const ttcLu = c.total_ttc?.valeur;
  const ttcSaisi = (totaux.ht + totaux.taxe) / 100;
  const ecart = ttcLu !== null && ttcLu !== undefined && Math.abs(ttcLu - ttcSaisi) > 1;
  const alertes = [...(c.alertes || [])];
  if (!fournisseurChoisi) {
    alertes.unshift(`Fournisseur non reconnu${c.fournisseur?.nui_lu ? ` (NIU lu : ${c.fournisseur.nui_lu})` : ''}${c.fournisseur?.nom_lu ? `, en-tête : « ${c.fournisseur.nom_lu} »` : ''} : choisissez-le, ou créez-le dans Configuration → Fournisseurs.`);
  }
  return (
    <section className="fin-carte fin-lecture">
      <h3 className="fin-titre-section">Lu sur la pièce — à vérifier avant d'enregistrer</h3>
      <p className="cm-sous">Lecture : {MOTEURS_LECTURE[lecture.moteur] || '—'}
        {lecture.confiance_ocr !== null && lecture.confiance_ocr !== undefined ? ` · netteté ${Math.round(lecture.confiance_ocr)} %` : ''}.
        Les champs encadrés en orange sont à contrôler en priorité sur la pièce affichée à droite.</p>
      <p>Totaux lus : HT <b>{ttcLu !== undefined && c.total_ht?.valeur !== null ? fmtCompta(c.total_ht?.valeur) : '—'}</b>
        {' · '}TVA <b>{c.total_tva?.valeur !== null && c.total_tva?.valeur !== undefined ? fmtCompta(c.total_tva.valeur) : '—'}</b>
        {' · '}TTC <b>{ttcLu !== null && ttcLu !== undefined ? fmtCompta(ttcLu) : '—'}</b>
        {c.total_ttc && <span className={`fin-confiance fin-confiance-${c.total_ttc.confiance}`}>{c.total_ttc.confiance}</span>}</p>
      {ecart && <div className="fin-bandeau">Le total TTC saisi ({fmtCompta(ttcSaisi, { zero: '0' })}) diffère du total lu sur la pièce ({fmtCompta(ttcLu)}) : corrigez les lignes ou la taxe.</div>}
      {alertes.length > 0 && <ul>{alertes.map((a) => <li key={a}>{a}</li>)}</ul>}
    </section>
  );
}

// ── Fiche ───────────────────────────────────────────────────────────────────
function MotifTiroir({ titre, aide, bouton, onFermer, onValider }) {
  const [motif, setMotif] = useState('');
  const [enCours, setEnCours] = useState(false);
  return (
    <Tiroir titre={titre} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Fermer</button>
      <button type="button" className="cm-btn cm-danger" disabled={enCours || !motif.trim()} onClick={async () => { setEnCours(true); await onValider(motif); setEnCours(false); }}>{bouton}</button>
    </>}>
      <p className="cm-sous">{aide}</p>
      <Champ label="Motif" requis id="m-motif"><textarea id="m-motif" rows={3} maxLength={500} value={motif} onChange={(e) => setMotif(e.target.value)} /></Champ>
    </Tiroir>
  );
}

// Relier un mouvement déjà saisi en caisse ou en banque.
function ReglementTiroir({ sens, facture, origine, reste, onFermer, onFait }) {
  const C = CFG[sens];
  const toast = useToast();
  const [mouvements, setMouvements] = useState(null);
  const [choix, setChoix] = useState(null);
  const [montant, setMontant] = useState('');
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  useEffect(() => {
    api.get(`${C.disponibles}?tiers_id=${facture.tiers_id}`).then((r) => { if (r?.error) setErreur(r.error); else setMouvements(r); });
  }, [facture.tiers_id, C.disponibles]);
  const choisir = (m) => { setChoix(m); setMontant(String(Math.min(Number(m.disponible), Number(reste)))); };
  const valider = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post('/finance/reglements', { mouvement_id: choix.id, affectations: [{ facture_type: origine, facture_id: facture.id, montant }] });
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast('Règlement relié.', 'success');
    if (r.anomalies?.length) toast(`Écriture de caisse à compléter : ${r.anomalies[0].motif}`, 'warning', 8000);
    onFait();
  };
  return (
    <Tiroir titre="Relier un mouvement déjà saisi" sousTitre={`${C.reste} : ${fmtCompta(reste)} — ${facture.tiers_nom}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={!choix || enCours || !(Number(montant) > 0)} onClick={valider}>Relier</button>
    </>}>
      <p className="cm-sous">Pour un {C.mouvement === 'entrée' ? 'encaissement' : 'paiement'} déjà saisi dans le journal de caisse ou de banque. Sinon, utilisez « Enregistrer le paiement ».</p>
      <Erreur message={erreur} />
      {!mouvements ? <div className="loading-msg">Chargement…</div> : mouvements.length === 0 ? (
        <div className="fin-vide"><h3>Aucune {C.mouvement} libre</h3><p>Utilisez plutôt « Enregistrer le paiement » sur la facture.</p></div>
      ) : (
        <div className="fin-choix-liste">
          {mouvements.map((m) => (
            <label key={m.id} className={`fin-choix ${choix?.id === m.id ? 'actif' : ''}`}>
              <input type="radio" name="mouvement" checked={choix?.id === m.id} onChange={() => choisir(m)} />
              <span className="fin-choix-corps">
                <b>{fmtDate(m.date)} · {m.caisse}-{m.numero}</b> {m.intitule}{m.beneficiaire && ` — ${m.beneficiaire}`}
                <small>{m.tiers_id ? '' : 'Tiers non relié au registre · '}Montant {fmtCompta(m.montant)} · libre {fmtCompta(m.disponible)}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      {choix && <Champ label="Montant réglé sur cette facture" requis id="r-montant"><input id="r-montant" inputMode="decimal" value={montant} onChange={(e) => setMontant(e.target.value)} /></Champ>}
    </Tiroir>
  );
}

// Enregistrer le paiement : NJ FINANCE crée l'entrée ou la sortie de caisse / banque
// (mêmes contrôles que la saisie en caisse) et la relie à la facture.
function PaiementTiroir({ sens, facture, origine, reste, onFermer, onFait }) {
  const C = CFG[sens];
  const toast = useToast();
  const [ref, setRef] = useState(null);
  const [v, setV] = useState({ journal_id: '', date: aujourdhui(), montant: String(Number(reste)), rubrique_code: '', reference_paiement: '' });
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  useEffect(() => {
    api.get(`${C.api}/referentiels`).then((r) => {
      if (r?.error) { setErreur(r.error); return; }
      setRef(r);
      const prefere = r.rubriques.find((x) => (sens === 'client' ? /CLIENT|ENCAISS|VENTE/i : /FOURNISS|REGLEMENT|RÈGLEMENT/i).test(x.intitule));
      setV((x) => ({ ...x, journal_id: r.journaux[0]?.id || '', rubrique_code: prefere?.code || r.rubriques[0]?.code || '' }));
    });
  }, [C.api, sens]);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const valider = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post('/finance/reglements/paiement', { ...v, facture_type: origine, facture_id: facture.id });
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    if (r.en_attente) { toast(r.message, 'warning', 10000); onFait(); return; }
    toast(`${sens === 'client' ? 'Encaissement' : 'Paiement'} enregistré en caisse (${r.caisse}-${r.numero}) et relié à la facture.`, 'success', 7000);
    if (r.budget_warning?.message) toast(r.budget_warning.message, 'warning', 7000);
    if (r.anomalies?.length) toast(`Écriture de caisse à compléter : ${r.anomalies[0].motif}`, 'warning', 8000);
    onFait();
  };
  return (
    <Tiroir titre={sens === 'client' ? 'Enregistrer l\'encaissement' : 'Enregistrer le paiement'} sousTitre={`${C.reste} : ${fmtCompta(reste)} — ${facture.tiers_nom}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !ref || !v.journal_id || !v.rubrique_code || !(Number(v.montant) > 0)} onClick={valider}>Enregistrer</button>
    </>}>
      <p className="cm-sous">Une {C.mouvement} est écrite directement dans la caisse ou la banque choisie, avec les contrôles habituels
        (période ouverte, solde{sens === 'client' ? '' : ', budget'}), puis reliée à cette facture.</p>
      <Erreur message={erreur} />
      {ref && (
        <div className="cm-grille">
          <Champ label="Caisse ou banque" requis id="p-j"><select id="p-j" value={v.journal_id} onChange={set('journal_id')}>
            {ref.journaux.map((j) => <option key={j.id} value={j.id}>{j.code} — {j.nom}</option>)}</select></Champ>
          <Champ label="Date" requis id="p-d"><input id="p-d" type="date" value={v.date} onChange={set('date')} /></Champ>
          <Champ label="Montant" requis id="p-m"><input id="p-m" inputMode="decimal" value={v.montant} onChange={set('montant')} /></Champ>
          <Champ label="Rubrique de caisse" requis id="p-r" aide={sens === 'client' ? 'Rubrique d\'entrée' : 'Rubrique de dépense (son budget est contrôlé)'}>
            <select id="p-r" value={v.rubrique_code} onChange={set('rubrique_code')}>
              <option value="">— choisir —</option>{ref.rubriques.map((x) => <option key={x.code} value={x.code}>{x.code} — {x.intitule}</option>)}</select></Champ>
          <Champ label="Référence (chèque, virement, mobile money…)" pleine id="p-ref"><input id="p-ref" value={v.reference_paiement} maxLength={200} onChange={set('reference_paiement')} /></Champ>
        </div>
      )}
    </Tiroir>
  );
}

// Règlement hors caisse ni banque : compte au choix et motif ; le directeur seul le valide.
// Tiers payeur (087) : la facture fournisseur est réglée directement par un tiers
// (bailleur, associé, maison mère…) ; D 401 / C compte du tiers payeur, validé par le directeur.
function HorsCaisseTiroir({ sens, facture, origine, reste, directeur, tiersPayeur = false, onFermer, onFait }) {
  const C = CFG[sens];
  const toast = useToast();
  const [v, setV] = useState({ date: aujourdhui(), montant: String(Number(reste)), compte: '', tiers_id: '', motif: '', reference: '',
    ...(tiersPayeur ? { nature: 'tiers_payeur' } : {}) });
  const [tiers, setTiers] = useState([]);
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  useEffect(() => { api.get('/finance/tiers?sens=').then((r) => { if (!r?.error) setTiers(r.tiers || []); }); }, []);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  // Tiers payeur : son compte individuel est proposé s'il en a un.
  const choisirPayeur = (e) => {
    const t = tiers.find((x) => String(x.id) === e.target.value);
    setV((x) => ({ ...x, tiers_id: e.target.value, compte: x.compte || t?.compte_tiers || '' }));
  };
  const envoyer = async (valider) => {
    setEnCours(true); setErreur('');
    const r = await api.post('/finance/reglements/hors-caisse', { ...v, facture_type: origine, facture_id: facture.id, valider });
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast(r.statut === 'valide' ? `${tiersPayeur ? 'Règlement par le tiers payeur' : 'Règlement hors caisse'} validé : écriture d'OD passée.`
      : 'Règlement proposé : il attend la décision du directeur.', 'success', 7000);
    onFait();
  };
  const compteTiers = /^4[01]/.test(v.compte);
  if (tiersPayeur) {
    const payeurs = tiers.filter((t) => String(t.id) !== String(facture.tiers_id));
    return (
      <Tiroir titre="Facture réglée par un tiers payeur" sousTitre={`${C.reste} : ${fmtCompta(reste)} — ${facture.tiers_nom}`} onFermer={onFermer} pied={<>
        <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
        <button type="button" className={`cm-btn ${directeur ? 'cm-secondaire' : 'cm-primaire'}`} disabled={enCours || !v.tiers_id || !v.compte} onClick={() => envoyer(false)}>Proposer</button>
        {directeur && <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.tiers_id || !v.compte} onClick={() => envoyer(true)}>Enregistrer et valider</button>}
      </>}>
        <p className="cm-sous">Un bailleur, un associé, la maison mère… a payé directement le fournisseur. La dette fournisseur est éteinte et passe
          au compte du tiers payeur (D 401 / C compte du tiers payeur). <b>Seul le directeur valide</b> : l'écriture n'est passée qu'à ce moment.</p>
        <Erreur message={erreur} />
        <div className="cm-grille">
          <Champ label="Tiers payeur" requis id="tp-t">
            <select id="tp-t" value={v.tiers_id} onChange={choisirPayeur}><option value="">— Choisir —</option>
              {payeurs.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}</select>
          </Champ>
          <Champ label="Compte du tiers payeur" requis id="tp-c" aide="Ex. 462 associé, 458 organisme, 4xx maison mère">
            <ChampCompte id="tp-c" valeur={v.compte} url="/finance/config/comptes" onChange={(c) => setV((x) => ({ ...x, compte: c }))} />
          </Champ>
          <Champ label="Date du paiement" requis id="tp-d"><input id="tp-d" type="date" value={v.date} onChange={set('date')} /></Champ>
          <Champ label="Montant payé" requis id="tp-m"><input id="tp-m" inputMode="decimal" value={v.montant} onChange={set('montant')} /></Champ>
          <Champ label="Référence (virement, chèque…)" id="tp-r"><input id="tp-r" value={v.reference} maxLength={100} onChange={set('reference')} /></Champ>
          <Champ label="Observation" pleine id="tp-o"><textarea id="tp-o" rows={2} maxLength={500} value={v.motif} onChange={set('motif')} placeholder="Facultatif" /></Champ>
        </div>
      </Tiroir>
    );
  }
  return (
    <Tiroir titre="Règlement hors caisse ni banque" sousTitre={`${C.reste} : ${fmtCompta(reste)} — ${facture.tiers_nom}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className={`cm-btn ${directeur ? 'cm-secondaire' : 'cm-primaire'}`} disabled={enCours} onClick={() => envoyer(false)}>Proposer</button>
      {directeur && <button type="button" className="cm-btn cm-primaire" disabled={enCours} onClick={() => envoyer(true)}>Enregistrer et valider</button>}
    </>}>
      <p className="cm-sous">Compensation, paiement par un associé ou un tiers, abandon, petite différence… Choisissez le compte de contrepartie
        (jamais un compte de caisse ou de banque) et donnez le motif. <b>Seul le directeur valide</b> : l'écriture d'OD n'est passée qu'à ce moment.</p>
      <Erreur message={erreur} />
      <div className="cm-grille">
        <Champ label="Date" requis id="h-d"><input id="h-d" type="date" value={v.date} onChange={set('date')} /></Champ>
        <Champ label="Montant" requis id="h-m"><input id="h-m" inputMode="decimal" value={v.montant} onChange={set('montant')} /></Champ>
        <Champ label="Compte de contrepartie" requis id="h-c" aide="Ex. 462 compte courant d'associé, 658 / 758 charges ou produits divers">
          <ChampCompte id="h-c" valeur={v.compte} url="/finance/config/comptes" onChange={(c) => setV((x) => ({ ...x, compte: c }))} />
        </Champ>
        <Champ label={`Tiers concerné${compteTiers ? '' : ' (facultatif)'}`} requis={compteTiers} id="h-t">
          <select id="h-t" value={v.tiers_id} onChange={set('tiers_id')}><option value="">—</option>
            {tiers.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}</select>
        </Champ>
        <Champ label="Motif" requis pleine id="h-motif"><textarea id="h-motif" rows={3} maxLength={500} value={v.motif} onChange={set('motif')} /></Champ>
      </div>
    </Tiroir>
  );
}

function ImputationCarte({ d, onFait }) {
  const toast = useToast();
  const { can } = useApp();
  const [ref, setRef] = useState(null);
  const f = d.facture;
  const [v, setV] = useState({ categorie_id: f.categorie_id || '', compte: f.imputation_compte || '', activite_id: f.activite_id || '' });
  const [ouvert, setOuvert] = useState(!f.imputation_id);
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  useEffect(() => { api.get('/finance/achats/referentiels').then((r) => { if (!r?.error) { setRef(r); setV((x) => ({ ...x, categorie_id: x.categorie_id || r.categories.find((c) => c.code === 'ACH_MARCH')?.id || '' })); } }); }, []);
  if (f.statut !== 'validee') return null;
  const peut = can('finance.achats.valider');
  const imputer = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post(`/finance/achats/com_ff/${f.id}/imputer`, v);
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast('Facture imputée : écriture d\'achat passée.', 'success');
    setOuvert(false); onFait();
  };
  return (
    <section className={`fin-carte ${!f.imputation_id ? 'fin-carte-alerte' : ''}`}>
      <div className="fin-carte-tete">
        <div>
          <h3>Imputation comptable</h3>
          <p>{f.imputation_id ? `Catégorie « ${f.categorie} » · imputée le ${fmtDate(f.impute_le)} par ${f.impute_par_nom || '—'} · fournisseur au ${f.compte_tiers}`
            : 'Cette facture a été validée dans NJ COMMERCIAL. Choisissez sa catégorie : l\'écriture d\'achat est passée et la facture devient payable.'}</p>
        </div>
        {f.imputation_id && peut && !ouvert && <button type="button" className="cm-btn cm-secondaire" onClick={() => setOuvert(true)}>Modifier l'imputation</button>}
      </div>
      {ouvert && ref && (peut ? (
        <>
          <Erreur message={erreur} />
          <div className="cm-grille">
            <Champ label="Catégorie" requis id="i-cat"><select id="i-cat" value={v.categorie_id} onChange={(e) => setV({ ...v, categorie_id: e.target.value })}>
              <option value="">— choisir —</option>{ref.categories.map((c) => <option key={c.id} value={c.id}>{c.libelle} ({c.compte_defaut})</option>)}</select></Champ>
            <Champ label="Compte (facultatif)" id="i-compte" aide="Sinon : compte de l'article dans NJ FINANCE, puis celui de la catégorie">
              <input id="i-compte" className="fin-mono" value={v.compte} maxLength={20} onChange={(e) => setV({ ...v, compte: e.target.value.trim() })} /></Champ>
            {ref.ong && <Champ label="Activité / projet" id="i-act"><select id="i-act" value={v.activite_id} onChange={(e) => setV({ ...v, activite_id: e.target.value })}>
              <option value="">— Non ventilé —</option>{ref.activites.map((a) => <option key={a.id} value={a.id}>{a.nom}</option>)}</select></Champ>}
          </div>
          <div className="cm-actions"><button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.categorie_id} onClick={imputer}>{f.imputation_id ? 'Enregistrer' : 'Imputer la facture'}</button></div>
        </>
      ) : <p className="cm-sous">L'imputation est faite par une personne habilitée à valider les achats.</p>)}
    </section>
  );
}

// 092 : « Avoir reçu » — le fournisseur, puis sa demande d'avoir en attente (ou la facture, sans demande).
function ChoixAvoirRecu({ onFermer, onChoisir }) {
  const [fournisseurs, setFournisseurs] = useState([]);
  const [tiers, setTiers] = useState('');
  const [demandes, setDemandes] = useState(null);
  const [factures, setFactures] = useState(null);
  const [erreur, setErreur] = useState('');
  useEffect(() => { api.get('/finance/achats/referentiels').then((r) => (r?.error ? setErreur(r.error) : setFournisseurs(r.tiers))); }, []);
  useEffect(() => {
    if (!tiers) { setDemandes(null); setFactures(null); return; }
    Promise.all([api.get(`/finance/achats/demandes-avoir?statut=en_attente&tiers_id=${tiers}`), api.get(`/finance/achats?tiers_id=${tiers}&doc=facture&origine=fin`)]).then(([d, f]) => {
      if (d?.error || f?.error) { setErreur(d?.error || f?.error); return; }
      setDemandes(d.demandes); setFactures(f.factures.filter((x) => x.statut === 'validee'));
    });
  }, [tiers]);
  return (
    <Tiroir titre="Avoir reçu du fournisseur" sousTitre="Rapprochez l'avoir de la demande d'avoir faite au fournisseur" onFermer={onFermer}
      pied={<button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Fermer</button>}>
      <Erreur message={erreur} />
      <Champ label="Fournisseur" requis id="ar-t"><select id="ar-t" value={tiers} onChange={(e) => setTiers(e.target.value)}>
        <option value="">— choisir —</option>{fournisseurs.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}</select></Champ>
      {demandes && (<>
        <h4 className="fin-sous-titre">Demandes d'avoir en attente</h4>
        {demandes.length === 0 ? <p className="cm-sous">Aucune demande d'avoir en attente pour ce fournisseur.</p> : (
          <table className="cm-table fin-table">
            <thead><tr><th>Demande</th><th>Facture</th><th>Motif</th><th className="fin-num">Réclamé</th><th aria-label="Choisir" /></tr></thead>
            <tbody>{demandes.map((x) => (
              <tr key={x.id}><td className="fin-mono">{x.numero}</td><td className="fin-mono">{x.facture_numero}<div className="cm-sous">réf. {x.facture_reference}</div></td>
                <td>{x.motif_libelle}{x.detail && <div className="cm-sous">{x.detail}</div>}</td><td className="fin-num">{fmtCompta(x.montant)}</td>
                <td><button type="button" className="cm-btn cm-primaire cm-petit" onClick={() => onChoisir(`/finance/achats/nouvelle?avoir=${x.facture_id}&demande=${x.id}`)}>Choisir</button></td></tr>))}</tbody>
          </table>
        )}
      </>)}
      {factures && factures.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary className="cm-sous">Avoir sans demande préalable : choisir la facture concernée</summary>
          <table className="cm-table fin-table">
            <tbody>{factures.map((x) => (
              <tr key={x.id}><td className="fin-mono">{x.numero}<div className="cm-sous">réf. {x.reference}</div></td><td>{fmtDate(x.date_facture)}</td><td className="fin-num">{fmtCompta(x.total_ttc)}</td>
                <td><button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => onChoisir(`/finance/achats/nouvelle?avoir=${x.id}`)}>Choisir</button></td></tr>))}</tbody>
          </table>
        </details>
      )}
    </Tiroir>
  );
}

// 092 : liste des demandes d'avoir — en attente, reçues (avec l'écart), abandonnées.
const STATUTS_DEMANDE = { en_attente: 'En attente', recue: 'Avoir reçu', abandonnee: 'Abandonnée' };
function DemandesAvoirListe() {
  const { user, can } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [statut, setStatut] = useState('');
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const charger = useCallback(async () => {
    const r = await api.get(`/finance/achats/demandes-avoir${statut ? `?statut=${statut}` : ''}`);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD(r);
  }, [statut]);
  useEffect(() => { charger(); }, [charger]);
  const abandonner = async (x) => {
    const motif = window.prompt(`Abandonner la demande ${x.numero} (${fmtCompta(x.montant)} FCFA) ? Le montant redevient payable. Motif :`) || '';
    if (!motif.trim()) return;
    const r = await api.post(`/finance/achats/demandes-avoir/${x.id}/abandonner`, { motif });
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Demande d\'avoir abandonnée.', 'success'); charger();
  };
  const exporter = () => exporterExcel('Demandes_avoir', ['N°', 'Date', 'Fournisseur', 'Facture', 'Réf. facture', 'Motif', 'Précision', 'Réclamé', 'Statut', 'Avoir reçu', 'Montant reçu', 'Écart'],
    d.demandes.map((x) => [x.numero, String(x.demande_le).slice(0, 10), x.tiers_nom, x.facture_numero, x.facture_reference, x.motif_libelle, x.detail, +x.montant,
      STATUTS_DEMANDE[x.statut], x.avoir_numero || '', x.avoir_ttc ? +x.avoir_ttc : '', x.ecart === null ? '' : +x.ecart]));
  return (
    <>
      <Erreur message={erreur} />
      {d && (<>
        <div className="fin-kpis">
          <Kpi libelle="En attente de l'avoir" valeur={fmtCompta(d.totaux.en_attente, { zero: '0' })} ton={Number(d.totaux.en_attente) > 0 ? 'alerte' : 'ok'} aide="Retenu sur le paiement des factures" />
          <Kpi libelle="Avoirs reçus" valeur={fmtCompta(d.totaux.avoirs_recus, { zero: '0' })} aide={`pour ${fmtCompta(d.totaux.recue, { zero: '0' })} réclamés`} ton="ok" />
          <Kpi libelle="Abandonnées" valeur={fmtCompta(d.totaux.abandonnee, { zero: '0' })} />
        </div>
        <div className="fin-filtres">
          <select value={statut} onChange={(e) => setStatut(e.target.value)} aria-label="Statut de la demande">
            <option value="">Toutes les demandes</option>{Object.entries(STATUTS_DEMANDE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button type="button" className="cm-btn cm-secondaire" disabled={!d.demandes.length} onClick={exporter}>Exporter</button>
        </div>
        {d.demandes.length === 0 ? (
          <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">📨</div><h3>Aucune demande d'avoir</h3>
            <p>Une demande d'avoir se fait en saisissant la facture (case « Demande d'avoir ») ou depuis la fiche de la facture.</p></div>
        ) : (
          <div className="cm-table-wrap">
            <table className="cm-table fin-table">
              <thead><tr><th>N°</th><th>Fournisseur</th><th>Facture</th><th>Motif</th><th className="fin-num">Réclamé</th><th>Statut</th><th>Avoir reçu</th><th className="fin-num">Écart</th><th aria-label="Actions" /></tr></thead>
              <tbody>{d.demandes.map((x) => (
                <tr key={x.id}>
                  <td className="fin-mono">{x.numero}<div className="cm-sous">{fmtDate(String(x.demande_le).slice(0, 10))}</div></td>
                  <td>{x.tiers_nom}</td>
                  <td><Link className="fin-mono" to={`/finance/achats/fin/${x.facture_id}`}>{x.facture_numero}</Link><div className="cm-sous">réf. {x.facture_reference}</div></td>
                  <td>{x.motif_libelle}{x.detail && <div className="cm-sous">{x.detail}</div>}{x.motif_abandon && <div className="cm-sous">Abandon : {x.motif_abandon}</div>}</td>
                  <td className="fin-num">{fmtCompta(x.montant)}</td>
                  <td><BadgeEtat etat={x.statut === 'recue' ? 'Réglée' : x.statut === 'en_attente' ? 'À payer' : 'Annulée'} /><div className="cm-sous">{STATUTS_DEMANDE[x.statut]}</div></td>
                  <td>{x.avoir_id ? <><Link className="fin-mono" to={`/finance/achats/fin/${x.avoir_id}`}>{x.avoir_numero}</Link><div className="cm-sous">{fmtCompta(x.avoir_ttc)} · {fmtDate(x.avoir_date)}</div></> : '—'}</td>
                  <td className="fin-num">{x.ecart === null ? '' : fmtCompta(x.ecart, { zero: '0' })}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{x.statut === 'en_attente' && <>
                    {can('finance.achats.saisir') && <button type="button" className="cm-btn-lien" onClick={() => navigate(`/finance/achats/nouvelle?avoir=${x.facture_id}&demande=${x.id}`)}>Avoir reçu</button>}
                    {user?.role === 'directeur' && <> · <button type="button" className="cm-btn-lien" onClick={() => abandonner(x)}>Abandonner</button></>}
                  </>}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </>)}
    </>
  );
}

// 092 : demande d'avoir faite après coup, depuis la fiche de la facture.
const MOTIFS_DEMANDE = { non_commande: 'Produit non commandé', erreur_prix: 'Erreur de prix', erreur_quantite: 'Erreur de quantité',
  non_conforme: 'Produit non conforme ou défectueux', autre: 'Autre motif' };
function DemandeAvoirTiroir({ facture, reste, motifs = MOTIFS_DEMANDE, onFermer, onFait }) {
  const toast = useToast();
  const [v, setV] = useState({ motif: '', montant: '', detail: '' });
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  const valider = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post(`/finance/achats/fin/${facture.id}/demande-avoir`, v);
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast(`Demande d'avoir ${r.numero} enregistrée : le montant est retenu sur le paiement.`, 'success'); onFait();
  };
  return (
    <Tiroir titre="Demander un avoir au fournisseur" sousTitre={`${facture.numero} · réf. ${facture.reference}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.motif || !(nombre(v.montant) > 0)} onClick={valider}>Enregistrer la demande</button>
    </>}>
      <Erreur message={erreur} />
      <p className="cm-sous">Reste à payer : <b>{fmtCompta(reste)}</b>. Le montant réclamé ne pourra pas être autorisé au paiement tant que l'avoir n'est pas reçu (ou la demande abandonnée par le directeur).</p>
      <div className="cm-grille">
        <Champ label="Motif" requis id="da-m"><select id="da-m" value={v.motif} onChange={(e) => setV((x) => ({ ...x, motif: e.target.value }))}>
          <option value="">— choisir —</option>{Object.entries(motifs || MOTIFS_DEMANDE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Champ>
        <Champ label="Montant réclamé (TTC)" requis id="da-mt"><input id="da-mt" className="fin-num" inputMode="decimal" value={v.montant} onChange={(e) => setV((x) => ({ ...x, montant: e.target.value }))} /></Champ>
        <Champ label="Précision" requis={v.motif === 'autre'} pleine id="da-d"><input id="da-d" value={v.detail} maxLength={500} onChange={(e) => setV((x) => ({ ...x, detail: e.target.value }))} /></Champ>
      </div>
    </Tiroir>
  );
}

// 092 : catégorie d'achat créée sans quitter la facture (toute personne qui saisit).
function NouvelleCategorieTiroir({ ref_, onFermer, onFait }) {
  const toast = useToast();
  const types = ref_.types_achat || {};
  const proposer = (t) => ref_.categories.find((c) => c.type_achat === t)?.compte_defaut || '';
  const [v, setV] = useState({ libelle: '', type_achat: 'autres', compte_defaut: proposer('autres') });
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  const valider = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post('/finance/achats/categories', v);
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast(`Catégorie « ${v.libelle} » créée.`, 'success'); onFait(r.id);
  };
  return (
    <Tiroir titre="Nouvelle catégorie d'achat" onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.libelle.trim() || !v.compte_defaut} onClick={valider}>Créer la catégorie</button>
    </>}>
      <Erreur message={erreur} />
      <p className="cm-sous">Elle apparaît aussitôt dans la facture, dans les onglets du tableau des achats et dans Configuration → Achats.</p>
      <div className="cm-grille">
        <Champ label="Libellé" requis pleine id="nc-l"><input id="nc-l" value={v.libelle} maxLength={120} placeholder="Ex. Frais de télécommunication"
          onChange={(e) => setV((x) => ({ ...x, libelle: e.target.value }))} /></Champ>
        <Champ label="Nature" requis id="nc-t"><select id="nc-t" value={v.type_achat} onChange={(e) => setV((x) => ({ ...x, type_achat: e.target.value, compte_defaut: proposer(e.target.value) || x.compte_defaut }))}>
          {Object.entries(types).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Champ>
        <Champ label="Compte comptable" requis id="nc-c" aide="Proposé selon la nature ; modifiable"><ChampCompte id="nc-c" valeur={v.compte_defaut} url="/finance/config/comptes"
          onChange={(c) => setV((x) => ({ ...x, compte_defaut: c }))} /></Champ>
      </div>
    </Tiroir>
  );
}

// Facture d'avoir sur réclamation (091) : choisir le client, puis la facture réclamée.
function ChoixFactureAvoir({ onFermer, onChoisir }) {
  const [clients, setClients] = useState([]);
  const [client, setClient] = useState('');
  const [factures, setFactures] = useState(null);
  const [erreur, setErreur] = useState('');
  useEffect(() => { api.get('/finance/ventes/referentiels').then((r) => (r?.error ? setErreur(r.error) : setClients(r.tiers))); }, []);
  useEffect(() => {
    if (!client) { setFactures(null); return; }
    api.get(`/finance/ventes?tiers_id=${client}&doc=facture`).then((r) => {
      if (r?.error) { setErreur(r.error); return; }
      setFactures(r.factures.filter((f) => f.statut === 'validee'));
    });
  }, [client]);
  return (
    <Tiroir titre="Facture d'avoir" sousTitre="Sur réclamation du client : choisissez la facture réclamée" onFermer={onFermer}
      pied={<button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Fermer</button>}>
      <Erreur message={erreur} />
      <Champ label="Client" requis id="av-c"><select id="av-c" value={client} onChange={(e) => setClient(e.target.value)}>
        <option value="">— choisir —</option>{clients.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}</select></Champ>
      {factures && (factures.length === 0 ? <p className="cm-sous">Aucune facture validée pour ce client.</p> : (
        <table className="cm-table fin-table">
          <thead><tr><th>Facture</th><th>Date</th><th className="fin-num">TTC</th><th className="fin-num">Reste</th><th aria-label="Choisir" /></tr></thead>
          <tbody>{factures.map((f) => (
            <tr key={f.id}><td className="fin-mono">{f.numero}{f.objet && <div className="cm-sous">{f.objet}</div>}</td><td>{fmtDate(f.date_facture)}</td>
              <td className="fin-num">{fmtCompta(f.total_ttc)}</td><td className="fin-num">{fmtCompta(f.reste, { zero: '0' })}</td>
              <td><button type="button" className="cm-btn cm-primaire cm-petit" onClick={() => onChoisir(f.id)}>Choisir</button></td></tr>))}</tbody>
        </table>
      ))}
    </Tiroir>
  );
}

// Registre des achats (090) : le directeur autorise le paiement (en tout ou partie).
export function AutorisationTiroir({ facture, onFermer, onFait }) {
  const toast = useToast();
  const [montant, setMontant] = useState(String(Number(facture.a_autoriser)));
  const [instructions, setInstructions] = useState('');
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  const valider = async () => {
    setEnCours(true); setErreur('');
    const r = await api.post('/finance/ordres-paiement', { facture_type: facture.origine, facture_id: facture.id, montant, instructions });
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast('Paiement autorisé : la caisse le voit dans « Dépenses en attente ».', 'success'); onFait();
  };
  return (
    <Tiroir titre="Autoriser le paiement" sousTitre={`${facture.numero} · ${facture.tiers_nom} · réf. ${facture.reference}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Fermer</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !(nombre(montant) > 0)} onClick={valider}>Autoriser {fmtCompta(nombre(montant), { zero: '0' })} FCFA</button>
    </>}>
      <Erreur message={erreur} />
      <p className="cm-sous">Reste à payer : <b>{fmtCompta(facture.reste)}</b> · encore à autoriser : <b>{fmtCompta(facture.a_autoriser, { zero: '0' })}</b>.
        La caissière paie ce montant exact, puis imprime le bon de sortie à faire signer par le fournisseur.</p>
      <div className="cm-grille">
        <Champ label="Montant autorisé" requis id="ao-m" aide="Paiement total ou partiel"><input id="ao-m" className="fin-num" inputMode="decimal" value={montant} onChange={(e) => setMontant(e.target.value)} /></Champ>
        <Champ label="Instructions pour la caisse" pleine id="ao-i"><input id="ao-i" value={instructions} maxLength={500} placeholder="Ex. Espèces contre reçu, chèque, virement…" onChange={(e) => setInstructions(e.target.value)} /></Champ>
      </div>
    </Tiroir>
  );
}

// Autorisation de paiement (090, renommée le 01/12/2026) : factures fournisseurs non soldées ; le directeur autorise, les autres consultent.
export function FacturesAAutoriserPage() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const [choix, setChoix] = useState(null);
  const [ordres, setOrdres] = useState([]);
  const charger = useCallback(async () => {
    const [r, o] = await Promise.all([api.get('/finance/achats/a-autoriser'), api.get('/finance/ordres-paiement?statut=en_attente')]);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD(r); setOrdres(o?.ordres || []);
  }, []);
  useEffect(() => { charger(); }, [charger]);
  const retirer = async (o) => {
    const motif = window.prompt(`Retirer l'autorisation de payer ${fmtCompta(o.montant)} FCFA à ${o.tiers_nom} ? Motif :`) || '';
    if (!motif.trim()) return;
    const r = await api.post(`/finance/ordres-paiement/${o.id}/retirer`, { motif });
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Autorisation retirée.', 'success'); charger();
  };
  const exporter = () => exporterExcel('Factures_a_autoriser', ['N°', 'Référence', 'Fournisseur', 'Date', 'Échéance', 'TTC', 'Reste à payer', 'Déjà autorisé', 'À autoriser'],
    d.factures.map((f) => [f.numero, f.reference, f.tiers_nom, f.date_facture, f.date_echeance || '', +f.total_ttc, +f.reste, +f.autorise, +f.a_autoriser]));
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div>
          <h2>Autorisation de paiement</h2>
          <p>Factures fournisseurs non soldées. Le directeur autorise le paiement (total ou partiel) : il part en attente dans Caisse Pro → Dépenses en attente,
            où la caissière paie effectivement et imprime le bon de sortie.</p>
        </div>
        <div className="cm-actions"><button type="button" className="cm-btn cm-secondaire" disabled={!d?.factures?.length} onClick={exporter}>Exporter</button></div>
      </div>
      <Erreur message={erreur} />
      {!d && !erreur && <div className="loading-msg">Chargement…</div>}
      {d && (<>
        <div className="fin-kpis">
          <Kpi libelle="Reste à payer" valeur={fmtCompta(d.totaux.reste, { zero: '0' })} aide={`${d.factures.length} facture(s)`} />
          <Kpi libelle="Autorisé, en attente de la caisse" valeur={fmtCompta(d.totaux.autorise, { zero: '0' })} aide={`${ordres.length} paiement(s)`} />
          <Kpi libelle="Encore à autoriser" valeur={fmtCompta(d.totaux.a_autoriser, { zero: '0' })} ton={Number(d.totaux.a_autoriser) > 0 ? 'alerte' : 'ok'} />
        </div>
        {!d.peut_autoriser && <div className="fin-bandeau fin-bandeau-gris">Seul le directeur autorise le paiement des factures fournisseurs.</div>}
        {d.factures.length === 0 ? (
          <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">✅</div><h3>Aucune facture à payer</h3><p>Toutes les factures fournisseurs enregistrées sont réglées.</p></div>
        ) : (
          <section className="fin-carte">
            <div className="cm-table-wrap">
              <table className="cm-table fin-table">
                <thead><tr><th>N°</th><th>Fournisseur</th><th>Échéance</th><th className="fin-num">TTC</th><th className="fin-num">Reste</th>
                  <th className="fin-num">Avoir réclamé</th><th className="fin-num">Autorisé</th><th className="fin-num">À autoriser</th><th aria-label="Actions" /></tr></thead>
                <tbody>{d.factures.map((f) => (
                  <tr key={f.cle}>
                    <td><Link to={lienFacture({ ...f, sens: 'fournisseur' })} className="fin-mono">{f.numero}</Link><div className="cm-sous">réf. {f.reference}</div></td>
                    <td>{f.tiers_nom}{f.objet && <div className="cm-sous">{f.objet}</div>}</td>
                    <td>{fmtDate(f.date_echeance)}{f.echue && <div className="cm-sous fin-rouge">échue depuis {f.jours_retard} j</div>}</td>
                    <td className="fin-num">{fmtCompta(f.total_ttc)}</td><td className="fin-num"><b>{fmtCompta(f.reste)}</b></td>
                    <td className="fin-num">{fmtCompta(f.retenu, { zero: '' })}</td><td className="fin-num">{fmtCompta(f.autorise, { zero: '' })}</td><td className="fin-num">{fmtCompta(f.a_autoriser, { zero: '' })}</td>
                    <td>{d.peut_autoriser && Number(f.a_autoriser) > 0 && <button type="button" className="cm-btn cm-primaire cm-petit" onClick={() => setChoix(f)}>Autoriser</button>}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </section>
        )}
        {ordres.length > 0 && (
          <section className="fin-carte">
            <h3 className="fin-titre-section">Paiements autorisés en attente de la caisse</h3>
            <div className="cm-table-wrap">
              <table className="cm-table fin-table">
                <thead><tr><th>Facture</th><th>Fournisseur</th><th>Autorisé le</th><th className="fin-num">Montant</th><th aria-label="Actions" /></tr></thead>
                <tbody>{ordres.map((o) => (
                  <tr key={o.id}><td className="fin-mono">{o.numero}</td><td>{o.tiers_nom}{o.instructions && <div className="cm-sous">{o.instructions}</div>}</td>
                    <td>{fmtDate(String(o.autorise_le).slice(0, 10))}</td><td className="fin-num">{fmtCompta(o.montant)}</td>
                    <td>{d.peut_autoriser && <button type="button" className="cm-btn-lien" onClick={() => retirer(o)}>Retirer</button>}</td></tr>))}</tbody>
              </table>
            </div>
          </section>
        )}
      </>)}
      {choix && <AutorisationTiroir facture={choix} onFermer={() => setChoix(null)} onFait={() => { setChoix(null); charger(); }} />}
    </div>
  );
}

// Dettes fournisseurs (090, simplifiées le 01/12/2026) : montant global, par fournisseur,
// et ses factures non payées ; le montant réclamé en demande d'avoir est indiqué (092).
export function DettesFournisseursPage() {
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const [ouvert, setOuvert] = useState(null);
  useEffect(() => { api.get('/finance/achats/dettes').then((r) => (r?.error ? setErreur(r.error) : setD(r))); }, []);
  const exporter = () => exporterExcel(`Dettes_fournisseurs_${d.au}`, ['Fournisseur', 'N°', 'Référence', 'Date', 'Échéance', 'TTC', 'Reste à payer', 'Avoir réclamé', 'Autorisé', 'Retard (jours)'],
    d.fournisseurs.flatMap((g) => g.factures.map((f) => [g.tiers_nom, f.numero, f.reference, f.date_facture, f.date_echeance || '', +f.total_ttc, +f.reste, +f.retenu, +f.autorise, f.jours_retard || ''])),
    [`Dettes fournisseurs au ${fmtDate(d.au)}`, `Total : ${d.total}`]);
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div>
          <h2>Dettes fournisseurs</h2>
          <p>Ce qui reste à payer aux fournisseurs, facture par facture, net des règlements et des avoirs reçus. Cliquez sur un fournisseur pour voir ses factures non payées.</p>
        </div>
        <div className="cm-actions">
          {d && <button type="button" className="cm-btn cm-secondaire" disabled={!d.fournisseurs.length} onClick={exporter}>⬇ Excel</button>}
          <button type="button" className="cm-btn cm-secondaire" onClick={() => window.print()}>🖨 Imprimer</button>
        </div>
      </div>
      <Erreur message={erreur} />
      {!d && !erreur && <div className="loading-msg">Chargement…</div>}
      {d && (<>
        <div className="fin-kpis">
          <Kpi libelle="Montant global à payer" valeur={fmtCompta(d.total, { zero: '0' })} aide={`${d.nombre_factures} facture(s) · ${d.fournisseurs.length} fournisseur(s)`} ton={Number(d.total) > 0 ? 'alerte' : 'ok'} />
          <Kpi libelle="Dont échu" valeur={fmtCompta(d.echu, { zero: '0' })} ton={Number(d.echu) > 0 ? 'danger' : 'ok'} />
          <Kpi libelle="Avoirs réclamés, en attente" valeur={fmtCompta(d.retenu, { zero: '0' })} aide="Retenus sur le paiement" />
          <Kpi libelle="Paiements autorisés, en attente de la caisse" valeur={fmtCompta(d.autorise, { zero: '0' })} />
        </div>
        {d.fournisseurs.length === 0 ? (
          <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">✅</div><h3>Aucune dette fournisseur</h3><p>Toutes les factures enregistrées sont réglées.</p></div>
        ) : (
          <section className="fin-carte">
            <div className="cm-table-wrap">
              <table className="cm-table fin-table fin-dettes">
                <thead><tr><th>Fournisseur</th><th className="fin-num">Factures</th><th className="fin-num">Reste à payer</th><th className="fin-num">Dont échu</th>
                  <th className="fin-num">Avoir réclamé</th><th className="fin-num">Autorisé</th></tr></thead>
                <tbody>{d.fournisseurs.map((g) => (<FragmentDettes key={g.tiers_id} g={g} ouvert={ouvert === g.tiers_id} basculer={() => setOuvert(ouvert === g.tiers_id ? null : g.tiers_id)} />))}</tbody>
                <tfoot><tr><td><b>Total</b></td><td className="fin-num"><b>{d.nombre_factures}</b></td><td className="fin-num"><b>{fmtCompta(d.total, { zero: '0' })}</b></td>
                  <td className="fin-num"><b>{fmtCompta(d.echu, { zero: '' })}</b></td><td className="fin-num"><b>{fmtCompta(d.retenu, { zero: '' })}</b></td>
                  <td className="fin-num"><b>{fmtCompta(d.autorise, { zero: '' })}</b></td></tr></tfoot>
              </table>
            </div>
          </section>
        )}
      </>)}
    </div>
  );
}
function FragmentDettes({ g, ouvert, basculer }) {
  return (<>
    <tr className="fin-ligne-cliquable" onClick={basculer} aria-expanded={ouvert}>
      <td><b>{ouvert ? '▾' : '▸'} {g.tiers_nom}</b></td><td className="fin-num">{g.nombre}</td><td className="fin-num"><b>{fmtCompta(g.reste)}</b></td>
      <td className="fin-num">{fmtCompta(g.echu, { zero: '' })}</td><td className="fin-num">{fmtCompta(g.retenu, { zero: '' })}</td><td className="fin-num">{fmtCompta(g.autorise, { zero: '' })}</td>
    </tr>
    {ouvert && (
      <tr className="fin-sous-ligne"><td colSpan={6}>
        <table className="cm-table fin-table">
          <thead><tr><th>N°</th><th>Référence</th><th>Date</th><th>Échéance</th><th className="fin-num">TTC</th><th className="fin-num">Reste à payer</th><th className="fin-num">Avoir réclamé</th><th className="fin-num">Autorisé</th></tr></thead>
          <tbody>{g.factures.map((f) => (
            <tr key={`${f.origine}-${f.id}`}>
              <td><Link className="fin-mono" to={`/finance/achats/${f.origine}/${f.id}`}>{f.numero}</Link></td><td>{f.reference}{f.objet && <div className="cm-sous">{f.objet}</div>}</td>
              <td>{fmtDate(f.date_facture)}</td><td>{fmtDate(f.date_echeance)}{f.echue && <div className="cm-sous fin-rouge">échue depuis {f.jours_retard} j</div>}</td>
              <td className="fin-num">{fmtCompta(f.total_ttc)}</td><td className="fin-num"><b>{fmtCompta(f.reste)}</b></td>
              <td className="fin-num">{fmtCompta(f.retenu, { zero: '' })}</td><td className="fin-num">{fmtCompta(f.autorise, { zero: '' })}</td>
            </tr>))}</tbody>
        </table>
      </td></tr>
    )}
  </>);
}

// Paiement par un tiers (092) : directeur seul — une facture réglée hors caisse ni banque
// (associé, maison mère, bailleur…) ; l'écriture D 401 / C compte du tiers est passée aussitôt.
export function PaiementTiersPage() {
  const { user } = useApp();
  const toast = useToast();
  const [d, setD] = useState(null);
  const [hist, setHist] = useState([]);
  const [erreur, setErreur] = useState('');
  const [choix, setChoix] = useState(null);
  const directeur = user?.role === 'directeur';
  const charger = useCallback(async () => {
    const [r, h] = await Promise.all([api.get('/finance/achats/a-autoriser'), api.get('/finance/achats/paiements-tiers')]);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD(r); setHist(h?.paiements || []);
  }, []);
  useEffect(() => { charger(); }, [charger]);
  if (!directeur) return <div className="cm-page fin-page"><h2>Paiement par un tiers</h2><div className="fin-bandeau fin-bandeau-gris">Seul le directeur enregistre le paiement d'une facture par un tiers.</div></div>;
  const payables = d ? d.factures.filter((f) => Number(f.a_autoriser) > 0) : [];
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div>
          <h2>Paiement par un tiers</h2>
          <p>Une facture fournisseur réglée en dehors de la caisse et de la banque : par un associé, la maison mère, un bailleur, une compensation…
            L'écriture (D 401 fournisseur / C compte du tiers) est passée aussitôt. Le montant réclamé en demande d'avoir et les paiements déjà autorisés sont déduits.</p>
        </div>
      </div>
      <Erreur message={erreur} />
      {!d && !erreur && <div className="loading-msg">Chargement…</div>}
      {d && (payables.length === 0 ? (
        <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">✅</div><h3>Aucune facture à payer</h3></div>
      ) : (
        <section className="fin-carte">
          <div className="cm-table-wrap">
            <table className="cm-table fin-table">
              <thead><tr><th>N°</th><th>Fournisseur</th><th>Échéance</th><th className="fin-num">Reste</th><th className="fin-num">Avoir réclamé</th><th className="fin-num">Autorisé</th><th className="fin-num">Payable</th><th aria-label="Actions" /></tr></thead>
              <tbody>{payables.map((f) => (
                <tr key={f.cle}>
                  <td><Link to={lienFacture({ ...f, sens: 'fournisseur' })} className="fin-mono">{f.numero}</Link><div className="cm-sous">réf. {f.reference}</div></td>
                  <td>{f.tiers_nom}</td><td>{fmtDate(f.date_echeance)}</td>
                  <td className="fin-num">{fmtCompta(f.reste)}</td><td className="fin-num">{fmtCompta(f.retenu, { zero: '' })}</td><td className="fin-num">{fmtCompta(f.autorise, { zero: '' })}</td>
                  <td className="fin-num"><b>{fmtCompta(f.a_autoriser)}</b></td>
                  <td><button type="button" className="cm-btn cm-primaire cm-petit" onClick={() => setChoix(f)}>Payer par un tiers</button></td>
                </tr>))}</tbody>
            </table>
          </div>
        </section>
      ))}
      {hist.length > 0 && (
        <section className="fin-carte">
          <h3 className="fin-titre-section">Derniers paiements par un tiers</h3>
          <ul className="fin-liste-simple">{hist.map((h) => <li key={h.id}>{fmtDate(h.date_reglement)} · {h.tiers_nom} · {fmtCompta(h.montant)} · facture {h.facture_numero}
            {h.reference ? ` · réf. ${h.reference}` : ''}{h.a_piece ? <> · <button type="button" className="cm-btn-lien" onClick={() => ouvrirFichier(api, `/finance/achats/hors-caisse/${h.id}/piece`, h.fichier_nom || 'piece', null, toast)}>📎 Pièce</button></> : null}</li>)}</ul>
        </section>
      )}
      {choix && <PaiementTiersTiroir facture={choix} onFermer={() => setChoix(null)} onFait={() => { setChoix(null); charger(); }} />}
    </div>
  );
}
function PaiementTiersTiroir({ facture, onFermer, onFait }) {
  const toast = useToast();
  const [tiers, setTiers] = useState([]);
  const [v, setV] = useState({ tiers_id: '', compte: '', date: aujourdhui(), montant: String(Number(facture.a_autoriser)), reference: '', motif: '' });
  const [fichier, setFichier] = useState(null);
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  useEffect(() => { api.get('/finance/tiers?sens=').then((r) => { if (!r?.error) setTiers(r.tiers || []); }); }, []);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const choisirTiers = (e) => {
    const t = tiers.find((x) => String(x.id) === e.target.value);
    setV((x) => ({ ...x, tiers_id: e.target.value, compte: x.compte || t?.compte_tiers || '' }));
  };
  const valider = async () => {
    setEnCours(true); setErreur('');
    let piece = {};
    if (fichier) {
      try { piece = { nom_fichier: fichier.name, data_base64: await lireFichier(fichier) }; } catch (e) { setEnCours(false); setErreur(e.message); return; }
    }
    const r = await api.post('/finance/reglements/hors-caisse', { ...v, ...piece, facture_type: facture.origine, facture_id: facture.id, nature: 'tiers_payeur', valider: true });
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast('Paiement par le tiers enregistré : écriture passée.', 'success'); onFait();
  };
  return (
    <Tiroir titre="Paiement par un tiers" sousTitre={`${facture.numero} · ${facture.tiers_nom} · réf. ${facture.reference}`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.tiers_id || !v.compte || !(nombre(v.montant) > 0)} onClick={valider}>Enregistrer le paiement</button>
    </>}>
      <Erreur message={erreur} />
      <p className="cm-sous">Payable : <b>{fmtCompta(facture.a_autoriser)}</b> (reste {fmtCompta(facture.reste)}, avoir réclamé et paiements autorisés déduits).</p>
      <div className="cm-grille">
        <Champ label="Tiers qui a payé" requis pleine id="pt-t"><select id="pt-t" value={v.tiers_id} onChange={choisirTiers}>
          <option value="">— choisir —</option>{tiers.filter((t) => String(t.id) !== String(facture.tiers_id)).map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}</select></Champ>
        <Champ label="Compte du tiers" requis id="pt-c" aide="Ex. 4561 associé, 4621 maison mère, 458…"><ChampCompte id="pt-c" valeur={v.compte} url="/finance/config/comptes" onChange={(c) => setV((x) => ({ ...x, compte: c }))} /></Champ>
        <Champ label="Date" requis id="pt-d"><input id="pt-d" type="date" value={v.date} onChange={set('date')} /></Champ>
        <Champ label="Montant" requis id="pt-m"><input id="pt-m" className="fin-num" inputMode="decimal" value={v.montant} onChange={set('montant')} /></Champ>
        <Champ label="Référence (virement, reçu…)" id="pt-r"><input id="pt-r" value={v.reference} maxLength={100} onChange={set('reference')} /></Champ>
        <Champ label="Pièce justificative" pleine id="pt-f"><input id="pt-f" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFichier(e.target.files?.[0] || null)} /></Champ>
      </div>
    </Tiroir>
  );
}

const STATUTS_HC = { propose: 'À valider', valide: 'Validée', rejete: 'Annulée', annule: 'Annulée' };

export function AchatFichePage({ sens = 'fournisseur' }) {
  const C = CFG[sens];
  const params = useParams();
  const origine = sens === 'client' ? 'fin' : params.origine;
  const { id } = params;
  const { can, user } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const [tiroir, setTiroir] = useState(null);
  const url = sens === 'client' ? `/finance/ventes/${id}` : `/finance/achats/${origine}/${id}`;
  const charger = useCallback(async () => {
    const r = await api.get(url);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD(r);
  }, [url]);
  useEffect(() => { charger(); }, [charger]);
  if (erreur && !d) return <div className="cm-page"><Link to={C.base} className="fin-lien">‹ {C.titreListe}</Link><Erreur message={erreur} /></div>;
  if (!d) return <div className="loading-msg">Chargement…</div>;
  const f = d.facture;
  const fin = origine === 'fin';
  const directeur = user?.role === 'directeur';
  const auteur = fin && f.cree_par && f.cree_par === user?.id;
  const action = async (chemin, corps = {}, message = 'Enregistré.') => {
    const r = await api.post(`${C.action(id)}/${chemin}`, corps);
    if (r?.error) { toast(r.error, 'error', 8000); return null; }
    toast(message, 'success'); setTiroir(null); charger(); return r;
  };
  const supprimer = async () => {
    if (!window.confirm('Supprimer ce brouillon ?')) return;
    const r = await api.delete(C.action(id));
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Brouillon supprimé.', 'success'); navigate(C.base);
  };
  const retirer = async (a) => {
    if (!window.confirm(`Retirer le règlement de ${fmtCompta(a.montant)} (${a.caisse}-${a.numero}) ? Le mouvement redevient libre.`)) return;
    const r = await api.delete(`/finance/reglements/${a.id}`);
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Règlement retiré.', 'success'); charger();
  };
  const decider = async (h, decision) => {
    let motif = '';
    if (decision !== 'valider') {
      motif = window.prompt(decision === 'rejeter' ? 'Motif du rejet :' : 'Motif de l\'annulation (l\'écriture sera extournée) :') || '';
      if (!motif.trim()) return;
    }
    const r = await api.post(`/finance/reglements/hors-caisse/${h.id}/decision`, { decision, motif });
    if (r?.error) { toast(r.error, 'error', 8000); return; }
    toast(decision === 'valider' ? 'Règlement validé : écriture d\'OD passée.' : 'Décision enregistrée.', 'success'); charger();
  };
  const retirerHc = async (h) => {
    if (!window.confirm('Retirer cette proposition ?')) return;
    const r = await api.delete(`/finance/reglements/hors-caisse/${h.id}`);
    if (r?.error) { toast(r.error, 'error'); return; }
    charger();
  };
  const transformer = async () => {
    const r = await action('transformer', {}, 'Facture créée à partir de la proforma : vérifiez-la puis soumettez-la.');
    if (r?.facture_id) navigate(`/finance/ventes/${r.facture_id}`);
  };
  const pdf = () => ouvrirFichier(api, `/finance/ventes/${id}/pdf`, `${f.numero || 'brouillon'}.pdf`, 'application/pdf', toast);
  const estFacture = f.type === 'facture';
  const proforma = f.type === 'proforma';
  const payable = d.reste !== null && Number(d.reste) > 0;
  const etat = !fin && f.statut === 'validee' && !f.imputation_id ? 'À imputer'
    : f.statut === 'validee' && estFacture ? (Number(d.reste) <= 0 ? 'Réglée' : Number(d.reste) < Number(f.total_ttc) ? 'Réglée en partie' : C.aPayer)
      : f.statut_libelle;
  const avoirClient = sens === 'client' && f.type === 'avoir';
  const credits = sens === 'client' && f.type === 'facture' && d.lignes.some((l) => Number(l.credite_ht) > 0);
  const nature = proforma ? 'Proforma' : estFacture ? 'Facture' : avoirClient ? 'Facture d\'avoir' : 'Avoir';
  const peutSaisir = can(C.perms.saisir);
  const peutValider = can(C.perms.valider);
  // Registre des achats (090) : le directeur autorise le paiement, la caisse paie.
  const registre = sens === 'fournisseur';
  const ordres = d.ordres_paiement || [];
  const enAttente = ordres.filter((o) => o.statut === 'en_attente').reduce((t, o) => t + Number(o.montant), 0);
  const aAutoriser = Math.max(Number(d.reste || 0) - enAttente - Number(d.retenu || 0), 0);
  const retirerOrdre = async (o) => {
    const motif = window.prompt(`Retirer l'autorisation de payer ${fmtCompta(o.montant)} FCFA ? Motif :`) || '';
    if (!motif.trim()) return;
    const r = await api.post(`/finance/ordres-paiement/${o.id}/retirer`, { motif });
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Autorisation retirée.', 'success'); charger();
  };
  const bon = (o) => ouvrirFichier(api, `/finance/ordres-paiement/${o.id}/bon`, `bon-de-sortie-${o.mouvement_numero}.pdf`, 'application/pdf', toast);
  return (
    <div className="cm-page fin-page">
      <Link to={C.base} className="fin-lien">‹ {C.titreListe}</Link>
      <div className="fin-fiche-tete">
        <div className="fin-avatar" aria-hidden="true">{proforma ? 'PF' : estFacture ? 'FA' : 'AV'}</div>
        <div className="fin-fiche-id">
          <h2>{nature} {f.numero || '(non numérotée)'} <BadgeEtat etat={etat} /></h2>
          <div className="fin-fiche-meta">
            <span><Link to={`/finance/tiers/${f.tiers_id}`}>{f.tiers_nom}</Link></span>
            {f.reference && <span>{sens === 'client' ? 'Réf. client' : 'Réf. fournisseur'} <b className="fin-mono">{f.reference}</b></span>}
            {sens === 'fournisseur' && <span>{fin ? 'Saisie dans NJ FINANCE' : 'NJ COMMERCIAL'}</span>}
            {f.categorie && <span>{f.categorie}</span>}
            {f.activite && <span>🎯 {f.activite}</span>}
            {f.origine_numero && <span>Sur la facture {f.origine_numero}</span>}
            {f.proforma_numero && <span>Issue de la proforma <Link to={`/finance/ventes/${f.proforma_id}`}>{f.proforma_numero}</Link></span>}
            {f.facture_issue_id && <span>Facturée : <Link to={`/finance/ventes/${f.facture_issue_id}`}>{f.facture_issue_numero}</Link></span>}
            {d.a_piece && <span>📎 <button type="button" className="cm-lien" onClick={() => ouvrirFichier(api, `/finance/achats/fin/${id}/piece`, f.fichier_nom || 'facture', f.fichier_mime, toast)}>Pièce jointe</button></span>}
            {d.piece_lue && <span>📎 <button type="button" className="cm-lien" onClick={() => ouvrirFichier(api, `/finance/achats/extractions/${d.piece_lue.id}/fichier`, d.piece_lue.fichier_nom, d.piece_lue.mime, toast)}>Pièce du fournisseur</button></span>}
          </div>
        </div>
        <div className="cm-actions">
          {sens === 'client' && <button type="button" className="cm-btn cm-secondaire" onClick={pdf}>📄 PDF</button>}
          {fin && registre && ['brouillon', 'a_valider'].includes(f.statut) && peutSaisir && (
            <Link className="cm-btn cm-primaire" to={`${C.action(id)}/modifier`}>Compléter et enregistrer</Link>
          )}
          {fin && !registre && ['brouillon', 'a_valider'].includes(f.statut) && peutSaisir && <>
            <Link className="cm-btn cm-secondaire" to={`${C.action(id)}/modifier`}>Modifier</Link>
            <button type="button" className="cm-btn cm-secondaire" onClick={supprimer}>Supprimer</button>
            {!proforma && f.statut === 'brouillon' && <button type="button" className="cm-btn cm-secondaire" onClick={() => action('soumettre', {}, 'Soumise à validation.')}>Soumettre</button>}
            {proforma && <button type="button" className="cm-btn cm-primaire" onClick={() => action('emettre', {}, 'Proforma émise : numéro attribué, PDF prêt à envoyer.')}>Émettre</button>}
          </>}
          {fin && !registre && !proforma && ['brouillon', 'a_valider'].includes(f.statut) && peutValider && <>
            {f.statut === 'a_valider' && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('renvoi')}>Renvoyer</button>}
            <button type="button" className="cm-btn cm-primaire" disabled={avoirClient ? !directeur : auteur}
              title={avoirClient && !directeur ? 'Seul le directeur valide une facture d\'avoir' : auteur && !avoirClient ? 'Vous avez établi cette facture : une autre personne doit la valider' : undefined}
              onClick={() => action('valider', {}, `Validée : écriture ${sens === 'client' ? 'de vente' : 'd\'achat'} passée.`)}>Valider</button>
          </>}
          {proforma && f.statut === 'validee' && peutSaisir && <button type="button" className="cm-btn cm-primaire" onClick={transformer}>Transformer en facture</button>}
          {fin && f.statut === 'validee' && estFacture && peutSaisir && <Link className="cm-btn cm-secondaire" to={`${C.base}/nouvelle?avoir=${id}`}>{sens === 'client' ? 'Facture d\'avoir (réclamation)' : 'Avoir reçu'}</Link>}
          {fin && (f.statut === 'validee' || (registre && ['brouillon', 'a_valider'].includes(f.statut))) && peutValider
            && <button type="button" className="cm-btn cm-danger" onClick={() => setTiroir('annulation')}>Annuler</button>}
        </div>
      </div>
      {f.motif_renvoi && f.statut === 'brouillon' && <div className="fin-bandeau">Renvoyée au brouillon : {f.motif_renvoi}</div>}
      {f.statut === 'annulee' && <div className="fin-bandeau fin-bandeau-gris">Annulée{f.annule_par_nom ? ` par ${f.annule_par_nom}` : ''}{f.motif_annulation ? ` : ${f.motif_annulation}` : ''}</div>}
      {registre && fin && ['brouillon', 'a_valider'].includes(f.statut) && <div className="fin-bandeau">Facture saisie avant le registre des achats : complétez-la pour l'enregistrer (numéro et écriture), ou annulez-la avec un motif.</div>}
      {f.reclamation_libelle && <div className="fin-bandeau">Réclamation : <b>{f.reclamation_libelle}</b>{f.reclamation_detail ? ` — ${f.reclamation_detail}` : ''}</div>}
      {avoirClient && ['brouillon', 'a_valider'].includes(f.statut) && <div className="fin-bandeau fin-bandeau-gris">Une facture d'avoir est validée par le directeur seul.</div>}
      {auteur && !registre && !avoirClient && !proforma && ['brouillon', 'a_valider'].includes(f.statut) && <div className="fin-bandeau fin-bandeau-gris">Vous avez établi ce document : une autre personne habilitée le validera.</div>}
      {payable && (
        <div className="fin-paiement">
          <span>{C.reste} : <b>{fmtCompta(d.reste)}</b>{f.date_echeance && ` · échéance ${fmtDate(f.date_echeance)}`}</span>
          <div className="cm-actions">
            {!registre && can('finance.reglements.affecter') && can('journal.create') && (
              <button type="button" className="cm-btn cm-primaire" onClick={() => setTiroir('paiement')}>💰 Enregistrer l'encaissement</button>
            )}
            {registre && directeur && (
              <button type="button" className="cm-btn cm-primaire" disabled={!(aAutoriser > 0)} title={aAutoriser > 0 ? undefined : 'Le reste à payer est déjà autorisé'}
                onClick={() => setTiroir('autorisation')}>✅ Autoriser le paiement</button>
            )}
            {can('finance.reglements.affecter') && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('reglement')}>Relier un mouvement déjà saisi</button>}
            {can('finance.reglements.hors_caisse') && sens !== 'client' && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('tiers_payeur')}>Payée par un tiers payeur…</button>}
            {can('finance.reglements.hors_caisse') && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('hors_caisse')}>Hors caisse ni banque…</button>}
          </div>
        </div>
      )}
      <div className="fin-kpis">
        <Kpi libelle="Total HT" valeur={fmtCompta(f.total_ht, { zero: '0' })} />
        <Kpi libelle="Taxes" valeur={fmtCompta(f.total_taxes, { zero: '0' })} />
        <Kpi libelle="Total TTC" valeur={fmtCompta(f.total_ttc, { zero: '0' })} />
        {estFacture && <Kpi libelle={C.reste} valeur={d.reste === null ? '—' : fmtCompta(d.reste, { zero: '0' })}
          ton={d.reste === null ? '' : Number(d.reste) > 0 ? 'alerte' : 'ok'} aide={`Échéance ${fmtDate(f.date_echeance)}`} />}
        {proforma && <Kpi libelle="Valable jusqu'au" valeur={fmtDate(f.date_echeance)} />}
      </div>
      {!fin && <ImputationCarte d={d} onFait={charger} />}
      <section className="fin-carte">
        <div className="fin-carte-tete"><div><h3>Détail</h3><p>Date {fmtDate(f.date_facture)}{f.objet ? ` · ${f.objet}` : ''}{f.conditions_paiement ? ` · ${f.conditions_paiement}` : ''}</p></div></div>
        <div className="cm-table-wrap">
          <table className="cm-table fin-table">
            {registre && fin ? (<>
            <thead><tr><th>Objet</th><th>Compte</th><th className="fin-num">Montant HT</th><th>Taxe</th><th className="fin-num">TVA</th></tr></thead>
            <tbody>
              {d.lignes.map((l) => (
                <tr key={l.id}><td>{l.designation}</td><td className="fin-mono">{l.compte}</td><td className="fin-num">{fmtCompta(l.montant_ht)}</td>
                  <td>{l.taxe_code ? `${l.taxe_code} ${Number(l.taxe_taux)} %` : '—'}</td><td className="fin-num">{fmtCompta(l.montant_taxe, { zero: '0' })}</td></tr>
              ))}
            </tbody>
            </>) : (<>
            <thead><tr><th>Désignation</th><th className="fin-num">Qté</th><th className="fin-num">Prix unit. HT</th><th className="fin-num">Remise</th>
              <th>Taxe</th>{fin && <th>Compte</th>}<th className="fin-num">Montant HT</th>{credits && <th className="fin-num">Crédité (avoirs)</th>}</tr></thead>
            <tbody>
              {d.lignes.map((l) => (
                <tr key={l.id}><td>{l.designation}</td><td className="fin-num">{Number(l.quantite).toLocaleString('fr-FR')}{l.unite ? ` ${l.unite}` : ''}</td>
                  <td className="fin-num">{fmtCompta(l.prix_unitaire)}</td><td className="fin-num">{Number(l.remise_pct) ? `${Number(l.remise_pct)} %` : '—'}</td>
                  <td>{l.taxe_code ? `${l.taxe_code} ${Number(l.taxe_taux)} %` : '—'}</td>{fin && <td className="fin-mono">{l.compte}</td>}
                  <td className="fin-num">{fmtCompta(l.montant_ht)}</td>
                  {credits && <td className="fin-num">{Number(l.credite_ht) ? `${Number(l.credite_qte).toLocaleString('fr-FR')} · ${fmtCompta(l.credite_ht)}` : ''}</td>}</tr>
              ))}
            </tbody>
            </>)}
          </table>
        </div>
      </section>
      {registre && (d.autres_taxes || []).length > 0 && (
        <section className="fin-carte">
          <h3 className="fin-titre-section">Autres taxes</h3>
          <table className="cm-table fin-table">
            <thead><tr><th>Taxe</th><th>Effet</th><th className="fin-num">Montant</th></tr></thead>
            <tbody>{d.autres_taxes.map((t) => (
              <tr key={t.id}><td>{t.code} — {t.intitule}</td><td>{t.sens === 'retenue' ? 'Retenue à la source (déduite)' : 'Ajoutée au total'}</td>
                <td className="fin-num">{t.sens === 'retenue' ? '−' : ''}{fmtCompta(t.montant)}</td></tr>))}</tbody>
          </table>
        </section>
      )}
      {registre && fin && (estFacture || (d.demandes_avoir || []).length > 0) && f.statut === 'validee' && (
        <section className="fin-carte">
          <div className="fin-carte-tete">
            <div><h3>Demandes d'avoir</h3>
              <p>{estFacture ? 'Le montant réclamé au fournisseur est retenu sur le paiement tant que l\'avoir n\'est pas reçu.' : 'Demande d\'avoir soldée par cet avoir.'}</p></div>
            {estFacture && peutSaisir && Number(d.reste) > 0 && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('demande_avoir')}>Demander un avoir</button>}
          </div>
          {(d.demandes_avoir || []).length === 0 ? <p className="cm-sous">Aucune demande d'avoir.</p> : (
            <table className="cm-table fin-table">
              <thead><tr><th>N°</th><th>Motif</th><th className="fin-num">Réclamé</th><th>Statut</th><th>Avoir reçu</th><th className="fin-num">Écart</th></tr></thead>
              <tbody>{d.demandes_avoir.map((x) => (
                <tr key={x.id}><td className="fin-mono">{x.numero}</td><td>{x.motif_libelle}{x.detail && <div className="cm-sous">{x.detail}</div>}</td>
                  <td className="fin-num">{fmtCompta(x.montant)}</td><td>{STATUTS_DEMANDE[x.statut]}{x.motif_abandon && <div className="cm-sous">{x.motif_abandon}</div>}</td>
                  <td>{x.avoir_id ? <Link className="fin-mono" to={`/finance/achats/fin/${x.avoir_id}`}>{x.avoir_numero}</Link> : '—'}</td>
                  <td className="fin-num">{x.ecart === null ? '' : fmtCompta(x.ecart, { zero: '0' })}</td></tr>))}</tbody>
            </table>
          )}
          {Number(d.retenu) > 0 && <p className="cm-sous">Retenu sur le paiement : <b>{fmtCompta(d.retenu)}</b></p>}
        </section>
      )}
      {registre && ordres.length > 0 && (
        <section className="fin-carte">
          <div className="fin-carte-tete"><div><h3>Paiements autorisés</h3><p>Autorisés par le directeur, payés par la caisse (Caisse Pro → Dépenses en attente).</p></div></div>
          <div className="cm-table-wrap">
            <table className="cm-table fin-table">
              <thead><tr><th>Autorisé le</th><th className="fin-num">Montant</th><th>État</th><th>Paiement</th><th aria-label="Actions" /></tr></thead>
              <tbody>{ordres.map((o) => (
                <tr key={o.id} className={['refuse', 'annule'].includes(o.statut) ? 'fin-ligne-annulee' : ''}>
                  <td>{fmtDate(String(o.autorise_le).slice(0, 10))}<div className="cm-sous">par {o.autorise_par_nom || '—'}</div>{o.instructions && <div className="cm-sous">{o.instructions}</div>}</td>
                  <td className="fin-num">{fmtCompta(o.montant)}</td>
                  <td><BadgeEtat etat={o.statut === 'execute' ? 'Réglée' : o.statut === 'en_attente' ? 'À payer' : 'Annulée'} />
                    <div className="cm-sous">{o.statut_libelle}{o.motif ? ` : ${o.motif}` : ''}</div></td>
                  <td>{o.statut === 'execute' ? <>{o.caisse_code}-{o.mouvement_numero} du {fmtDate(o.mouvement_date)}<div className="cm-sous">par {o.traite_par_nom}{o.mouvement_annule ? ' · mouvement annulé' : ''}</div></> : '—'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {o.statut === 'execute' && <button type="button" className="cm-btn-lien" onClick={() => bon(o)}>🖨 Bon de sortie</button>}
                    {o.statut === 'en_attente' && directeur && <button type="button" className="cm-btn-lien" onClick={() => retirerOrdre(o)}>Retirer</button>}
                  </td>
                </tr>))}</tbody>
            </table>
          </div>
        </section>
      )}
      {estFacture && !['brouillon', 'a_valider'].includes(f.statut) && (
        <section className="fin-carte">
          <div className="fin-carte-tete"><div><h3>Règlements</h3><p>Mouvements de caisse ou de banque reliés à cette facture, et règlements hors caisse.</p></div></div>
          {d.reglements.length === 0 && d.hors_caisse.length === 0 ? <p className="cm-sous">Aucun règlement.</p> : (
            <div className="cm-table-wrap">
              <table className="cm-table fin-table">
                <thead><tr><th>Date</th><th>Mode</th><th>Libellé</th><th className="fin-num">Montant</th><th>Par</th><th>État</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {d.reglements.map((a) => (
                    <tr key={`m${a.id}`} className={a.annule ? 'fin-ligne-annulee' : ''}>
                      <td>{fmtDate(a.date)}</td><td className="fin-mono">{a.caisse}-{a.numero}</td>
                      <td>{a.intitule}{a.annule && <div className="cm-sous">Mouvement annulé en caisse : ce règlement ne compte plus</div>}</td>
                      <td className="fin-num">{fmtCompta(a.montant)}</td><td>{a.par || '—'}</td><td>{a.annule ? '—' : <BadgeEtat etat="Validée" />}</td>
                      <td>{!a.annule && can('finance.reglements.affecter') && <button type="button" className="cm-btn-lien" onClick={() => retirer(a)}>Retirer</button>}</td>
                    </tr>
                  ))}
                  {d.hors_caisse.map((h) => (
                    <tr key={`h${h.id}`} className={['rejete', 'annule'].includes(h.statut) ? 'fin-ligne-annulee' : ''}>
                      <td>{fmtDate(h.date)}</td><td>{h.nature === 'tiers_payeur' ? 'Tiers payeur' : 'Hors caisse'} · <span className="fin-mono">{h.compte}</span></td>
                      <td>{h.nature === 'tiers_payeur' ? <><b>{h.tiers_nom}</b>{h.reference && <div className="cm-sous">Réf. {h.reference}</div>}<div className="cm-sous">{h.motif}</div></>
                        : <>{h.motif}{h.tiers_nom && <div className="cm-sous">{h.tiers_nom}</div>}</>}{h.motif_decision && <div className="cm-sous">Décision : {h.motif_decision}</div>}</td>
                      <td className="fin-num">{fmtCompta(h.montant)}</td>
                      <td>{h.propose_par_nom || '—'}{h.decide_par_nom && <div className="cm-sous">décidé par {h.decide_par_nom}</div>}</td>
                      <td><BadgeEtat etat={STATUTS_HC[h.statut]} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {h.statut === 'propose' && directeur && <>
                          <button type="button" className="cm-btn-lien" onClick={() => decider(h, 'valider')}>Valider</button>{' · '}
                          <button type="button" className="cm-btn-lien" onClick={() => decider(h, 'rejeter')}>Rejeter</button>
                        </>}
                        {h.statut === 'propose' && !directeur && <span className="cm-sous">attend le directeur</span>}
                        {h.statut === 'propose' && (h.propose_par_nom === user?.username || directeur) && <>{' · '}<button type="button" className="cm-btn-lien" onClick={() => retirerHc(h)}>Retirer</button></>}
                        {h.statut === 'valide' && directeur && <button type="button" className="cm-btn-lien" onClick={() => decider(h, 'annuler')}>Annuler</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {d.avoirs.length > 0 && <>
            <h4 className="fin-sous-titre">Avoirs</h4>
            <ul className="fin-liste-simple">
              {d.avoirs.map((a) => <li key={a.id}><Link to={sens === 'client' ? `/finance/ventes/${a.id}` : `/finance/achats/${origine}/${a.id}`}>{a.numero || 'Brouillon'}</Link>
                {a.reference ? ` · réf. ${a.reference}` : ''} · {fmtDate(a.date_facture)} · {fmtCompta(a.total_ttc)} · {a.statut}</li>)}
            </ul>
          </>}
        </section>
      )}
      {d.ecritures.length > 0 && (
        <section className="fin-carte">
          <div className="fin-carte-tete"><div><h3>Écritures</h3><p>Journal {sens === 'client' ? 'des ventes' : 'des achats'} ; un document annulé est extourné, jamais supprimé.</p></div></div>
          <ul className="fin-liste-simple">
            {d.ecritures.map((e) => <li key={e.id}><span className="fin-mono">{numeroEcriture(e)}</span> du {fmtDate(e.date)}{e.extournee ? ' — extournée' : ''}</li>)}
          </ul>
        </section>
      )}
      <p className="cm-sous">
        {registre && fin && f.cree_par_nom && f.valide_le && `Enregistrée au registre par ${f.cree_par_nom} le ${fmtDate(String(f.valide_le).slice(0, 10))}`}
        {!(registre && fin && f.valide_le) && <>
        {fin && f.cree_par_nom && `Établi par ${f.cree_par_nom}`}{fin && f.soumis_par_nom && ` · ${proforma ? 'émis' : 'soumis'} par ${f.soumis_par_nom}`}
        {f.valide_par_nom && ` · validé par ${f.valide_par_nom}${f.valide_le ? ` le ${fmtDate(String(f.valide_le).slice(0, 10))}` : ''}`}
        </>}
      </p>
      {tiroir === 'demande_avoir' && <DemandeAvoirTiroir facture={f} reste={d.reste} motifs={d.motifs_demande_avoir} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'autorisation' && <AutorisationTiroir facture={{ ...f, origine, reste: d.reste, a_autoriser: aAutoriser }} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'paiement' && <PaiementTiroir sens={sens} facture={f} origine={origine} reste={d.reste} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'reglement' && <ReglementTiroir sens={sens} facture={f} origine={origine} reste={d.reste} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'tiers_payeur' && <HorsCaisseTiroir tiersPayeur sens={sens} facture={f} origine={origine} reste={d.reste} directeur={directeur} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'hors_caisse' && <HorsCaisseTiroir sens={sens} facture={f} origine={origine} reste={d.reste} directeur={directeur} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'annulation' && <MotifTiroir titre={`Annuler ${f.numero}`} bouton="Annuler le document"
        aide={proforma ? 'La proforma ne pourra plus être transformée en facture.' : registre ? 'La facture reste au registre avec son numéro, marquée « Annulée » ; son écriture est extournée et les paiements autorisés non payés tombent. Une facture déjà réglée ou portant un avoir ne s\'annule pas : retirez d\'abord ses règlements ou annulez l\'avoir.' : 'L\'écriture est extournée. Un document déjà réglé ou portant un avoir ne s\'annule pas : retirez d\'abord ses règlements ou annulez l\'avoir.'}
        onFermer={() => setTiroir(null)} onValider={(motif) => action('annuler', { motif }, 'Document annulé.')} />}
      {tiroir === 'renvoi' && <MotifTiroir titre="Renvoyer au brouillon" bouton="Renvoyer" aide="La personne qui l'a établie verra votre motif et pourra corriger le document."
        onFermer={() => setTiroir(null)} onValider={(motif) => action('renvoyer', { motif }, 'Renvoyé au brouillon.')} />}
    </div>
  );
}

// ── Échéancier ──────────────────────────────────────────────────────────────
export function EcheancierPage({ sens = 'fournisseur' }) {
  const C = CFG[sens];
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  useEffect(() => {
    api.get(`${C.api}/echeancier`).then((r) => (r?.error ? setErreur(r.error)
      : setD({ ...r, groupes: r.groupes.map((g) => ({ ...g, factures: g.factures.map((f) => ({ ...f, sens })) })) })));
  }, [C.api, sens]);
  if (erreur) return <div className="cm-page"><Erreur message={erreur} /></div>;
  if (!d) return <div className="loading-msg">Chargement…</div>;
  const exporter = () => exporterExcel(sens === 'client' ? 'Echeancier_clients' : 'Echeancier_fournisseurs', ['Tranche', C.tiers, 'N°', 'Référence', 'Échéance', 'Reste à payer'],
    d.groupes.flatMap((g) => g.factures.map((f) => [g.libelle, f.tiers_nom, f.numero, f.reference, f.date_echeance || '', +f.reste])));
  const tons = { echu_60: 'danger', echu_30: 'danger', echu: 'alerte' };
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div><h2>{C.titreEcheancier}</h2><p>Factures restant à {sens === 'client' ? 'encaisser' : 'payer'} au {fmtDate(d.au)}, par échéance. Total : <b>{fmtCompta(d.total, { zero: '0' })}</b>.</p></div>
        <div className="cm-actions"><button type="button" className="cm-btn cm-secondaire" onClick={exporter}>Exporter</button></div>
      </div>
      <div className="fin-kpis">
        {d.groupes.filter((g) => g.code !== 'sans' || g.nombre).map((g) => (
          <Kpi key={g.code} libelle={g.libelle} valeur={fmtCompta(g.total, { zero: '0' })} aide={`${g.nombre} facture(s)`} ton={g.nombre ? tons[g.code] || '' : ''} />
        ))}
      </div>
      {d.groupes.filter((g) => g.nombre).map((g) => (
        <section key={g.code} className="fin-carte">
          <div className="fin-carte-tete"><div><h3>{g.libelle}</h3><p>{g.nombre} facture(s) · {fmtCompta(g.total)}</p></div></div>
          <div className="cm-table-wrap">
            <table className="cm-table fin-table">
              <thead><tr><th>{C.tiers}</th><th>N°</th><th>Référence</th><th>Échéance</th><th className="fin-num">TTC</th><th className="fin-num">{C.reste}</th></tr></thead>
              <tbody>
                {g.factures.map((f) => (
                  <tr key={f.cle} className="cm-cliquable" tabIndex={0} onClick={() => navigate(lienFacture(f))} onKeyDown={(e) => { if (e.key === 'Enter') navigate(lienFacture(f)); }}>
                    <td><b>{f.tiers_nom}</b></td><td className="fin-mono">{f.numero}</td><td className="fin-mono">{f.reference}</td>
                    <td className={f.echue ? 'fin-retard' : ''}>{fmtDate(f.date_echeance)}{f.echue && <div className="cm-sous">{f.jours_retard} j de retard</div>}</td>
                    <td className="fin-num">{fmtCompta(f.total_ttc)}</td><td className="fin-num fin-fort">{fmtCompta(f.reste)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {!d.groupes.some((g) => g.nombre) && <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">✅</div><h3>Rien en attente</h3><p>Toutes les factures {sens === 'client' ? 'clients' : 'fournisseurs'} sont réglées.</p></div>}
    </div>
  );
}
