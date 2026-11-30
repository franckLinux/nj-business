// NJ FINANCE — État des impôts payés (migration 089, 30/11/2026).
// Registre rempli par le client : chaque impôt payé par la caisse ou la banque
// (impôt, période, date, montant, quittance), relié s'il le faut au mouvement de
// caisse ou de banque déjà saisi. État par impôt et par mois, exportable.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Tiroir, Champ } from '@/components/commercial/ui';
import { ouvrirFichier, lireFichier } from '@/components/commercial/achats';
import { Erreur, fmtCompta, fmtDate, aujourdhui } from '@/pages/comptabilite/commun';
import { exporterExcel } from '@/lib/export';

const m = (v) => fmtCompta(v, { zero: '' });
const MOIS = ['Janv.', 'Févr.', 'Mars', 'Avr.', 'Mai', 'Juin', 'Juil.', 'Août', 'Sept.', 'Oct.', 'Nov.', 'Déc.'];
const MOIS_LONGS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const MODES = { caisse: 'Caisse', banque: 'Banque', autre: 'Autre (compensation, prélèvement…)' };

export default function ImpotsPage() {
  const toast = useToast();
  const [annee, setAnnee] = useState(new Date().getFullYear());
  const [d, setD] = useState(null);
  const [erreur, setErreur] = useState('');
  const [tiroir, setTiroir] = useState(null);   // { paiement } | 'types'
  const charger = useCallback(() => {
    api.get(`/finance/impots?annee=${annee}`).then((r) => (r?.error ? setErreur(r.error) : (setErreur(''), setD(r))));
  }, [annee]);
  useEffect(() => { charger(); }, [charger]);
  const retirer = async (p) => {
    if (!window.confirm(`Retirer le paiement ${p.impot} de ${fmtCompta(p.montant)} FCFA ?`)) return;
    const r = await api.delete(`/finance/impots/paiements/${p.id}`);
    if (r?.error) { toast(r.error, 'error'); return; }
    toast('Paiement retiré de l\'état.', 'success'); charger();
  };
  const exporter = () => exporterExcel(`impots-payes-${annee}`, ['Impôt', ...MOIS_LONGS, 'Annuel', 'Total'],
    [...d.grille.map((g) => [g.impot, ...g.mois, g.annuel, g.total]), ['Total', ...d.total_mois, d.total_annuel, d.total]],
    [`État des impôts payés — ${annee}`]);
  const annees = Array.from({ length: 6 }, (_, i) => new Date().getFullYear() + 1 - i);
  return (
    <div className="cm-page fin-page">
      <div className="cm-entete">
        <div>
          <h2>État des impôts payés</h2>
          <p>Registre des impôts et taxes payés par la caisse ou la banque, rempli par l'entreprise : impôt, période concernée, quittance.
            Le lien au mouvement de caisse ou de banque évite les oublis ; l'écriture comptable reste celle du mouvement.</p>
        </div>
        <div className="cm-actions">
          <select value={annee} onChange={(e) => setAnnee(Number(e.target.value))} aria-label="Année">{annees.map((a) => <option key={a} value={a}>{a}</option>)}</select>
          {d?.grille?.length > 0 && <button type="button" className="cm-btn cm-secondaire" onClick={exporter}>⬇ Excel</button>}
          <button type="button" className="cm-btn cm-secondaire" onClick={() => window.print()}>🖨 Imprimer</button>
          {d?.droits.saisir && <button type="button" className="cm-btn cm-secondaire" onClick={() => setTiroir('types')}>⚙ Impôts</button>}
          {d?.droits.saisir && <button type="button" className="cm-btn cm-primaire" onClick={() => setTiroir({ paiement: null })}>+ Impôt payé</button>}
        </div>
      </div>
      <Erreur message={erreur} />
      {!d && !erreur && <div className="loading-msg">Chargement…</div>}
      {d && (<>
        <section className="fin-carte">
          <div className="fin-totaux" style={{ marginTop: 0 }}>
            {Object.entries(d.par_mode).map(([k, v]) => (
              <div key={k}><span>{MODES[k].split(' (')[0]}</span><b>{fmtCompta(v, { zero: '0' })}</b></div>))}
            <div><span>Total payé en {d.annee}</span><b>{fmtCompta(d.total, { zero: '0' })}</b>
              <small className="cm-sous">{d.paiements.length} paiement{d.paiements.length > 1 ? 's' : ''}</small></div>
          </div>
        </section>

        <section className="fin-carte">
          <h3 className="fin-titre-section">Par impôt et par mois concerné</h3>
          <div className="cm-table-wrap">
            <table className="cm-table fin-table fin-impots-grille">
              <thead><tr><th>Impôt</th>{MOIS.map((x) => <th key={x} className="fin-num">{x}</th>)}<th className="fin-num">Annuel</th><th className="fin-num">Total</th></tr></thead>
              <tbody>{d.grille.map((g) => (
                <tr key={g.impot_id}><td><b>{g.impot}</b></td>{g.mois.map((v, i) => <td key={MOIS[i]} className="fin-num">{m(v)}</td>)}
                  <td className="fin-num">{m(g.annuel)}</td><td className="fin-num"><b>{m(g.total)}</b></td></tr>))}</tbody>
              <tfoot><tr><td><b>Total</b></td>{d.total_mois.map((v, i) => <td key={MOIS[i]} className="fin-num"><b>{m(v)}</b></td>)}
                <td className="fin-num"><b>{m(d.total_annuel)}</b></td><td className="fin-num"><b>{fmtCompta(d.total, { zero: '0' })}</b></td></tr></tfoot>
            </table>
          </div>
        </section>

        <section className="fin-carte">
          <h3 className="fin-titre-section">Paiements de {d.annee}</h3>
          {d.paiements.length === 0 ? (
            <div className="fin-vide"><div className="fin-vide-icone" aria-hidden="true">🧾</div><h3>Aucun impôt enregistré</h3>
              <p>{d.droits.saisir ? '« + Impôt payé » : choisissez l\'impôt, la période, la caisse ou la banque, et joignez la quittance.' : 'Rien pour cette année.'}</p></div>
          ) : (
            <div className="cm-table-wrap">
              <table className="cm-table fin-table">
                <thead><tr><th>Date</th><th>Impôt</th><th>Période</th><th>Payé par</th><th>Quittance</th><th className="fin-num">Montant</th><th aria-label="Actions" /></tr></thead>
                <tbody>{d.paiements.map((p) => (
                  <tr key={p.id}>
                    <td>{fmtDate(p.date_paiement)}</td>
                    <td><b>{p.impot}</b>{p.observation && <div className="cm-sous">{p.observation}</div>}</td>
                    <td>{p.mois ? `${MOIS_LONGS[p.mois - 1]} ${p.annee}` : `Année ${p.annee}`}</td>
                    <td>{p.mode === 'autre' ? 'Autre' : `${p.journal_code} — ${p.journal_nom}`}
                      {p.mouvement_numero && <div className="cm-sous">Mouvement n° {p.mouvement_numero}{p.mouvement_annule ? ' (annulé)' : ''}</div>}</td>
                    <td>{p.reference || '—'}{p.a_piece && <div><button type="button" className="cm-btn cm-secondaire cm-petit"
                      onClick={() => ouvrirFichier(api, `/finance/impots/paiements/${p.id}/piece`, p.fichier_nom || 'quittance', null, toast)}>📎 Quittance</button></div>}</td>
                    <td className="fin-num">{fmtCompta(p.montant)}</td>
                    <td className="fin-actions-ligne">{p.modifiable && <>
                      <button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => setTiroir({ paiement: p })}>✏️ Modifier</button>
                      <button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => retirer(p)}>Retirer</button></>}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </section>
      </>)}
      {tiroir?.paiement !== undefined && d && <PaiementTiroir d={d} paiement={tiroir.paiement} onFermer={() => setTiroir(null)} onFait={() => { setTiroir(null); charger(); }} />}
      {tiroir === 'types' && d && <TypesTiroir types={d.types} onFermer={() => setTiroir(null)} onFait={charger} />}
    </div>
  );
}

function PaiementTiroir({ d, paiement, onFermer, onFait }) {
  const toast = useToast();
  const p = paiement;
  const maintenant = new Date();
  const [v, setV] = useState({
    impot_id: p?.impot_id || d.types.find((t) => t.actif)?.id || '', annee: p?.annee || d.annee,
    mois: p ? (p.mois ? String(p.mois) : '') : String(maintenant.getMonth() === 0 ? 12 : maintenant.getMonth()),
    date_paiement: p?.date_paiement || aujourdhui(), montant: p ? String(p.montant) : '', mode: p?.mode || 'banque',
    journal_id: p?.journal_id || '', mouvement_id: p?.mouvement_id || '', reference: p?.reference || '', observation: p?.observation || '',
  });
  const [fichier, setFichier] = useState(null);
  const [mouvements, setMouvements] = useState([]);
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const journaux = d.journaux.filter((j) => (v.mode === 'banque' ? j.type === 'banque' : j.type !== 'banque'));
  useEffect(() => {
    if (v.mode === 'autre' || !v.journal_id) { setMouvements([]); return; }
    api.get(`/finance/impots/mouvements?journal_id=${v.journal_id}&date=${v.date_paiement}${p ? `&sauf=${p.id}` : ''}`)
      .then((r) => setMouvements(Array.isArray(r) ? r : []));
  }, [v.mode, v.journal_id, v.date_paiement, p]);
  const valider = async () => {
    setEnCours(true); setErreur('');
    let piece = {};
    if (fichier) {
      try { piece = { nom_fichier: fichier.name, data_base64: await lireFichier(fichier) }; } catch (e) { setEnCours(false); setErreur(e.message); return; }
    }
    const corps = { ...v, ...piece, journal_id: v.mode === 'autre' ? '' : v.journal_id, mouvement_id: v.mode === 'autre' ? '' : v.mouvement_id };
    const r = p ? await api.put(`/finance/impots/paiements/${p.id}`, corps) : await api.post('/finance/impots/paiements', corps);
    setEnCours(false);
    if (r?.error) { setErreur(r.error); return; }
    toast(p ? 'Paiement modifié.' : 'Impôt payé enregistré.', 'success');
    onFait();
  };
  const choisirMouvement = (e) => {
    const mv = mouvements.find((x) => x.id === e.target.value);
    setV((x) => ({ ...x, mouvement_id: e.target.value, montant: x.montant || (mv ? String(mv.disponible) : ''), date_paiement: mv ? mv.date : x.date_paiement }));
  };
  return (
    <Tiroir titre={p ? 'Modifier l\'impôt payé' : 'Impôt payé'} onFermer={onFermer} pied={<>
      <button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Annuler</button>
      <button type="button" className="cm-btn cm-primaire" disabled={enCours || !v.impot_id || !(Number(String(v.montant).replace(/\s/g, '').replace(',', '.')) > 0)
        || (v.mode !== 'autre' && !v.journal_id)} onClick={valider}>Enregistrer</button>
    </>}>
      <Erreur message={erreur} />
      <div className="cm-grille">
        <Champ label="Impôt ou taxe" requis pleine id="ip-i"><select id="ip-i" value={v.impot_id} onChange={set('impot_id')}>
          {d.types.filter((t) => t.actif || t.id === v.impot_id).map((t) => <option key={t.id} value={t.id}>{t.libelle}</option>)}</select></Champ>
        <Champ label="Période concernée" id="ip-m"><select id="ip-m" value={v.mois} onChange={set('mois')}>
          <option value="">Toute l'année (impôt annuel)</option>
          {MOIS_LONGS.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}</select></Champ>
        <Champ label="Année" requis id="ip-a"><input id="ip-a" type="number" min="2000" max="2100" value={v.annee} onChange={set('annee')} /></Champ>
        <Champ label="Payé par" requis id="ip-mo"><select id="ip-mo" value={v.mode} onChange={(e) => setV((x) => ({ ...x, mode: e.target.value, journal_id: '', mouvement_id: '' }))}>
          {Object.entries(MODES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Champ>
        {v.mode !== 'autre' && (
          <Champ label={v.mode === 'banque' ? 'Banque' : 'Caisse'} requis id="ip-j"><select id="ip-j" value={v.journal_id} onChange={(e) => setV((x) => ({ ...x, journal_id: e.target.value, mouvement_id: '' }))}>
            <option value="">— Choisir —</option>{journaux.map((j) => <option key={j.id} value={j.id}>{j.code} — {j.nom}</option>)}</select></Champ>
        )}
        {v.mode !== 'autre' && v.journal_id && (
          <Champ label="Mouvement de la caisse ou de la banque" pleine id="ip-mv" aide="Facultatif : la sortie déjà saisie qui a payé cet impôt">
            <select id="ip-mv" value={v.mouvement_id} onChange={choisirMouvement}>
              <option value="">— Ne pas relier —</option>
              {mouvements.map((x) => <option key={x.id} value={x.id}>n° {x.numero} du {fmtDate(x.date)} · {x.intitule || x.beneficiaire} · {fmtCompta(x.disponible)} FCFA disponibles</option>)}
            </select></Champ>
        )}
        <Champ label="Date du paiement" requis id="ip-d"><input id="ip-d" type="date" value={v.date_paiement} onChange={set('date_paiement')} /></Champ>
        <Champ label="Montant" requis id="ip-mt"><input id="ip-mt" inputMode="decimal" value={v.montant} onChange={set('montant')} /></Champ>
        <Champ label="Référence de la quittance" id="ip-r"><input id="ip-r" value={v.reference} maxLength={100} onChange={set('reference')} placeholder="N° de quittance, d'avis…" /></Champ>
        <Champ label={p?.a_piece ? 'Remplacer la quittance' : 'Quittance (PDF ou photo)'} id="ip-f">
          <input id="ip-f" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFichier(e.target.files?.[0] || null)} /></Champ>
        <Champ label="Observation" pleine id="ip-o"><input id="ip-o" value={v.observation} maxLength={500} onChange={set('observation')} /></Champ>
      </div>
    </Tiroir>
  );
}

function TypesTiroir({ types, onFermer, onFait }) {
  const toast = useToast();
  const [liste, setListe] = useState(types.map((t) => ({ ...t })));
  const [nouveau, setNouveau] = useState({ code: '', libelle: '' });
  const enregistrer = async (t) => {
    const r = t.id ? await api.put(`/finance/impots/types/${t.id}`, t) : await api.post('/finance/impots/types', t);
    if (r?.error) { toast(r.error, 'error'); return false; }
    toast('Enregistré.', 'success'); onFait(); return true;
  };
  const maj = (i, k, val) => setListe((x) => x.map((t, j) => (j === i ? { ...t, [k]: val } : t)));
  return (
    <Tiroir titre="Impôts et taxes du client" onFermer={onFermer} pied={<button type="button" className="cm-btn cm-secondaire" onClick={onFermer}>Fermer</button>}>
      <p className="cm-sous">La liste des impôts proposés à la saisie. Un impôt inactif n'est plus proposé ; ses paiements restent dans l'état.</p>
      <table className="cm-table fin-table">
        <thead><tr><th>Code</th><th>Libellé</th><th>Actif</th><th aria-label="Enregistrer" /></tr></thead>
        <tbody>{liste.map((t, i) => (
          <tr key={t.id}><td className="fin-mono">{t.code}</td>
            <td><input aria-label="Libellé" value={t.libelle} maxLength={120} onChange={(e) => maj(i, 'libelle', e.target.value)} /></td>
            <td><input type="checkbox" aria-label="Actif" checked={t.actif} onChange={(e) => maj(i, 'actif', e.target.checked)} /></td>
            <td><button type="button" className="cm-btn cm-secondaire cm-petit" onClick={() => enregistrer(t)}>Enregistrer</button></td></tr>))}
          <tr><td><input aria-label="Code du nouvel impôt" value={nouveau.code} maxLength={16} placeholder="CODE" onChange={(e) => setNouveau({ ...nouveau, code: e.target.value.toUpperCase() })} /></td>
            <td><input aria-label="Libellé du nouvel impôt" value={nouveau.libelle} maxLength={120} placeholder="Nouvel impôt ou taxe" onChange={(e) => setNouveau({ ...nouveau, libelle: e.target.value })} /></td>
            <td /><td><button type="button" className="cm-btn cm-primaire cm-petit" disabled={!nouveau.code || !nouveau.libelle.trim()}
              onClick={async () => { if (await enregistrer({ ...nouveau, ordre: liste.length + 1 })) { setNouveau({ code: '', libelle: '' }); onFermer(); } }}>Ajouter</button></td></tr>
        </tbody>
      </table>
    </Tiroir>
  );
}
