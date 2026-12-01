// NJ FINANCE — factures fournisseurs à payer par la caisse (migration 090, 01/12/2026).
// Le directeur a autorisé le paiement ; la caissière paie effectivement le
// fournisseur : la sortie est écrite à son nom, reliée à la facture, et le bon de
// sortie s'ouvre aussitôt pour être signé. Elle peut aussi refuser, avec un motif.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Tiroir, Champ } from '@/components/commercial/ui';
import { ouvrirFichier } from '@/components/commercial/achats';
import { Erreur, fmtCompta, fmtDate, aujourdhui } from '@/pages/comptabilite/commun';

const bonDeSortie = (o, toast) => ouvrirFichier(api, `/finance/ordres-paiement/${o.id}/bon`, `bon-de-sortie-${o.mouvement_numero}.pdf`, 'application/pdf', toast);

export default function FacturesAPayer() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const [payer, setPayer] = useState(null);
  const [payes, setPayes] = useState([]);
  const charger = useCallback(async () => {
    const [r, x] = await Promise.all([api.get('/finance/ordres-paiement?statut=en_attente'), api.get('/finance/ordres-paiement?statut=execute')]);
    if (r?.error) { setErreur(r.error); return; }
    setErreur(''); setD(r); setPayes((x?.ordres || []).slice(0, 5));
  }, []);
  useEffect(() => { charger(); }, [charger]);
  const refuser = async (o) => {
    const motif = window.prompt(`Refuser le paiement de ${fmtCompta(o.montant)} FCFA à ${o.tiers_nom} ? Motif (le directeur est prévenu) :`) || '';
    if (!motif.trim()) return;
    const r = await api.post(`/finance/ordres-paiement/${o.id}/refuser`, { motif });
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Paiement refusé : le directeur est prévenu.', 'warning'); charger();
  };
  if (erreur) return <div className="alert-err">{erreur}</div>;
  if (!d) return null;
  return (
    <section className="fin-carte" style={{ marginBottom: 18 }}>
      <div className="fin-carte-tete">
        <div>
          <h3>🧾 Factures fournisseurs à payer</h3>
          <p>Paiements autorisés par le directeur. Payez le fournisseur, validez la sortie, puis faites signer le bon de sortie.</p>
        </div>
        {d.en_attente > 0 && <div style={{ textAlign: 'right' }}><div className="cm-sous">Total à payer</div><b style={{ fontSize: 18 }}>{fmtCompta(d.total_en_attente)}</b></div>}
      </div>
      {d.en_attente === 0 ? <p className="cm-sous">Aucune facture fournisseur à payer.</p> : (
        <div className="cm-table-wrap">
          <table className="cm-table fin-table">
            <thead><tr><th>Fournisseur</th><th>Facture</th><th>Autorisé</th><th className="fin-num">Montant</th><th aria-label="Actions" /></tr></thead>
            <tbody>{d.ordres.filter((o) => o.statut === 'en_attente').map((o) => (
              <tr key={o.id}>
                <td><b>{o.tiers_nom}</b>{o.instructions && <div className="cm-sous">{o.instructions}</div>}</td>
                <td><Link className="fin-mono" to={`/finance/achats/${o.facture_type}/${o.facture_id}`}>{o.numero}</Link><div className="cm-sous">réf. {o.reference} · échéance {fmtDate(o.date_echeance)}</div></td>
                <td>{fmtDate(String(o.autorise_le).slice(0, 10))}<div className="cm-sous">par {o.autorise_par_nom}</div></td>
                <td className="fin-num"><b>{fmtCompta(o.montant)}</b></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {o.par_moi ? <span className="cm-sous">autorisé par vous : une autre personne paie</span> : <>
                    <button type="button" className="cm-btn cm-primaire cm-petit" onClick={() => setPayer(o)}>💵 Payer</button>{' '}
                    <button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => refuser(o)}>Refuser</button>
                  </>}
                </td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      {payes.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="cm-sous">Derniers paiements faits ({payes.length})</summary>
          <ul className="fin-liste-simple">
            {payes.map((o) => <li key={o.id}>{o.caisse_code}-{o.mouvement_numero} du {fmtDate(o.mouvement_date)} · {o.tiers_nom} · {fmtCompta(o.montant)} ·{' '}
              <button type="button" className="cm-btn-lien" onClick={() => bonDeSortie(o, toast)}>🖨 Bon de sortie</button></li>)}
          </ul>
        </details>
      )}
      {payer && <PayerTiroir ordre={payer} d={d} onFermer={() => setPayer(null)} onFait={() => { setPayer(null); charger(); }} />}
    </section>
  );
}

function PayerTiroir({ ordre, d, onFermer, onFait }) {
  const toast = useToast();
  const prefere = d.rubriques.find((x) => /FOURNISS|REGLEMENT|RÈGLEMENT/i.test(x.intitule));
  const [v, setV] = useState({ journal_id: d.journaux[0]?.id || '', rubrique_code: prefere?.code || '', date: aujourdhui(), reference_paiement: '' });
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const valider = async () => {
    // Onglet ouvert au clic : le bon de sortie n'est pas pris pour une fenêtre surgissante.
    const onglet = window.open('', '_blank');
    setEnCours(true); setErreur('');
    const r = await api.post(`/finance/ordres-paiement/${ordre.id}/payer`, v);
    setEnCours(false);
    if (r?.error) { onglet?.close(); setErreur(r.error); return; }
    toast(`Paiement enregistré (sortie n° ${r.numero}) et relié à la facture ${ordre.numero}.`, 'success', 7000);
    const f = await api.fichier(`/finance/ordres-paiement/${ordre.id}/bon`);
    if (f.error) { onglet?.close(); toast(f.error, 'error'); } else {
      const lien = URL.createObjectURL(f.blob);
      if (onglet && !onglet.closed) onglet.location.href = lien; else window.open(lien, '_blank');
      setTimeout(() => URL.revokeObjectURL(lien), 120000);
    }
    onFait();
  };
  return (
    <Tiroir titre="Payer le fournisseur" sousTitre={`${ordre.tiers_nom} · facture ${ordre.numero} (réf. ${ordre.reference})`} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.journal_id || !v.rubrique_code} onClick={valider}>Valider la sortie de {fmtCompta(ordre.montant)} FCFA</button>
    </>}>
      <Erreur message={erreur} />
      <p className="cm-sous">Le montant est celui autorisé par le directeur et ne se modifie pas. La sortie est écrite à votre nom dans la caisse ou la banque choisie
        (période ouverte, solde contrôlé), reliée à la facture ; le bon de sortie s'ouvre pour être signé par le fournisseur.</p>
      {ordre.instructions && <div className="fin-bandeau">Instructions du directeur : {ordre.instructions}</div>}
      <div className="cm-grille">
        <Champ label="Caisse ou banque" requis id="op-j"><select id="op-j" value={v.journal_id} onChange={set('journal_id')}>
          {d.journaux.map((j) => <option key={j.id} value={j.id}>{j.code} — {j.nom}</option>)}</select></Champ>
        <Champ label="Date" requis id="op-d"><input id="op-d" type="date" value={v.date} onChange={set('date')} /></Champ>
        <Champ label="Rubrique de caisse" requis pleine id="op-r"><select id="op-r" value={v.rubrique_code} onChange={set('rubrique_code')}>
          <option value="">— choisir —</option>{d.rubriques.map((x) => <option key={x.code} value={x.code}>{x.code} — {x.intitule}</option>)}</select></Champ>
        <Champ label="Référence (reçu, chèque, virement, mobile money…)" pleine id="op-ref"><input id="op-ref" value={v.reference_paiement} maxLength={200} onChange={set('reference_paiement')} /></Champ>
      </div>
    </Tiroir>
  );
}
