// tests/finance-impots.test.js — NJ FINANCE, état des impôts payés (089).
//
// Lance le VRAI serveur (index.js) sur une base de TEST, puis appelle l'API.
//   TEST_DATABASE_URL=postgres://…/base_de_test  node --test tests/finance-missions.test.js
//
// Couvre : ordre de mission (frais en saisie libre, numérotation à l'envoi) ;
// approbation par le directeur seul (contrôlé en base) ; avance facultative,
// plafonnée aux frais prévus, en caisse ; dépenses réelles avec pièce et rapport ;
// contrôle de la justification (jamais par celui qui l'a présentée) ;
// régularisation (reliquat reversé, ou complément payé sans avance) ; clôture et
// écriture D 618 / C 421 ; écriture de caisse de l'avance au 421 ; PDF ;
// annulation ; isolement des clients ; règlement d'une facture par un tiers payeur.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.error('TEST_DATABASE_URL absent : test ignoré (ne jamais viser la base de production).');
  process.exit(0);
}
const SECRET = 'test-secret-' + crypto.randomBytes(16).toString('hex');
const PORT = 6200 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}/api`;
const sfx = crypto.randomBytes(3).toString('hex');
const PV_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-im-'));
const pool = new Pool({ connectionString: DB });
const MOIS = ['Janvier', 'Fevrier', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Aout', 'Septembre', 'Octobre', 'Novembre', 'Decembre'];
const jour = new Date().toISOString().slice(0, 10);
let serveur;
const C = { a: { u: {} }, b: { u: {} } };
const S = {};

const sql = async (texte, params = []) => (await pool.query(texte, params)).rows;
const appel = async (methode, url, qui, corps, client = 'a') => {
  const r = await fetch(BASE + url, {
    method: methode,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${C[client].u[qui].token}` },
    body: corps === undefined ? undefined : JSON.stringify(corps),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j.data ?? j, message: j.message ?? j.error, code: j.code ?? j.data?.code };
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');
const piece = { nom_fichier: 'recu.pdf', data_base64: PDF };
const lignesEcriture = async (origineType, origineId) => (await sql(
  `SELECT l.compte, l.debit::numeric AS debit, l.credit::numeric AS credit FROM fin_ecriture_lignes l JOIN fin_ecritures e ON e.id = l.ecriture_id
    WHERE e.origine_type = $1 AND e.origine_id = $2 AND e.extournee_par_id IS NULL ORDER BY l.ordre`, [origineType, String(origineId)]))
  .map((l) => `${l.compte} ${Number(l.debit) ? `D${Number(l.debit)}` : `C${Number(l.credit)}`}`);
const ordre = (extra = {}) => ({
  missionnaire_id: C.a.u.agent.id, fonction: 'Animateur', objet: 'Supervision des relais', destination: 'Bafia',
  date_depart: jour, date_retour: jour, transport: 'Car de ligne',
  frais: [{ nature: 'transport', designation: 'Aller-retour', quantite: 2, prix_unitaire: 5000 },
    { nature: 'perdiem', designation: 'Per diem', quantite: 1, jours: 2, prix_unitaire: 15000 },
    { nature: 'hebergement', designation: 'Hôtel', quantite: 1, jours: 1, prix_unitaire: 20000 }],
  ...extra,
});

const creerClient = async (cle, forme = 'SARL') => {
  const c = C[cle];
  [{ id: c.tenant }] = await sql(`INSERT INTO tenants (slug, nom, forme_juridique, initialise_le) VALUES ($1, $2, $3, NOW()) RETURNING id`,
    [`im-${cle}-${sfx}`, `IMPOTS ${cle} ${sfx}`, forme]);
  await sql('INSERT INTO tenant_modules (tenant_id, module_code, actif) VALUES ($1, \'caisse\', true) ON CONFLICT DO NOTHING', [c.tenant]);
  [{ id: c.caisse }] = await sql(`INSERT INTO journaux (tenant_id, code, nom, type, date_ouverture, compte_tresorerie)
                                  VALUES ($1, 'CA1', 'Caisse', 'caisse', CURRENT_DATE - 40, '5711') RETURNING id`, [c.tenant]);
  const [dot] = await sql(`INSERT INTO rubriques (tenant_id, code, intitule, type) VALUES ($1, 'DOT', 'DOTATION', 'entree') RETURNING id`, [c.tenant]);
  await sql(`INSERT INTO equivalences_comptables (tenant_id, rubrique_id, compte, statut) VALUES ($1, $2, '1011', 'valide')`, [c.tenant, dot.id]);
  await sql(`INSERT INTO rubriques (tenant_id, code, intitule, type) VALUES ($1, 'MIS', 'FRAIS DE MISSION', 'depense'), ($1, 'REM', 'REMBOURSEMENTS', 'entree')`, [c.tenant]);
  for (const [qui, role] of [['dir', 'directeur'], ['cpt', 'auditeur'], ['cai', 'caissier'], ['agent', 'collaborateur'], ['colla', 'collaborateur']]) {
    const username = `${qui}-im-${cle}-${sfx}`;
    const [u] = await sql(`INSERT INTO users (tenant_id, username, email, password_hash, role, actif) VALUES ($1, $2, $3, 'x', $4, true) RETURNING id`,
      [c.tenant, username, `${username}@test.cm`, role]);
    await sql('INSERT INTO user_modules (user_id, module_code, tenant_id) VALUES ($1, \'caisse\', $2) ON CONFLICT DO NOTHING', [u.id, c.tenant]);
    c.u[qui] = { id: u.id, username, token: jwt.sign({ sub: u.id, username, role, tenantId: c.tenant }, SECRET, { expiresIn: '1h' }) };
  }
  // L'agent est chef de projet (profil créé par l'équipe des projets : droits des missions).
  const [{ id: profil }] = await sql(`INSERT INTO roles (nom, code, tenant_id, is_system) VALUES ('Chef de projet', 'CHEF_PROJET', $1, false) RETURNING id`, [c.tenant]);
  await sql(`INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, 'finance.missions.voir'), ($1, 'finance.missions.demander')`, [profil]);
  await sql('UPDATE users SET custom_role_id = $1 WHERE id = $2', [profil, c.u.agent.id]);
};

before(async () => {
  await creerClient('a');
  await creerClient('b', 'ONG');
  serveur = spawn(process.execPath, ['index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: DB, JWT_SECRET: SECRET, PORT: String(PORT), NODE_ENV: 'test', SMTP_HOST: '', RATE_LIMIT_MAX: '100000', PV_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = (d) => process.env.DEBUG_TEST && process.stderr.write(d);
  serveur.stdout.on('data', log); serveur.stderr.on('data', log);
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* démarrage */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const d = new Date();
  const r = await appel('POST', '/journal', 'cai', { date: jour, mois: MOIS[d.getMonth()], annee: d.getFullYear(), journal_id: C.a.caisse,
    rubrique_code: 'DOT', intitule: 'Dotation', entree: 500000, sortie: 0 });
  assert.equal(r.status, 201, r.message);
});
after(async () => {
  serveur?.kill();
  const cx = await pool.connect();
  try {
    await cx.query('BEGIN');
    await cx.query("SET LOCAL app.journal_maintenance = 'on'");
    await cx.query("SET LOCAL app.finance_maintenance = 'on'");
    const ids = [C.a.tenant, C.b.tenant].filter(Boolean);
    await cx.query('DELETE FROM audit_log WHERE tenant_id = ANY($1::uuid[])', [ids]);
    await cx.query('DELETE FROM fin_mission_mouvements WHERE tenant_id = ANY($1::uuid[])', [ids]);
    await cx.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [ids]);
    await cx.query('COMMIT');
  } catch (e) {
    await cx.query('ROLLBACK');
    console.error('Nettoyage de la base de test incomplet :', e.message);
  } finally {
    cx.release();
  }
  fs.rmSync(PV_DIR, { recursive: true, force: true });
  await pool.end();
});


test('Impôts payés : types standard, saisie par la caisse, lien au mouvement plafonné, état par mois', async () => {
  const e = await appel('GET', '/finance/impots?annee=' + jour.slice(0, 4), 'cai');
  assert.equal(e.status, 200, e.message);
  assert.ok(e.data.types.length >= 10, 'impôts standard proposés');
  const tva = e.data.types.find((t) => t.code === 'TVA').id;
  const patente = e.data.types.find((t) => t.code === 'PATENTE').id;
  assert.equal((await appel('GET', '/finance/impots', 'agent')).status, 403, 'un collaborateur sans droit ne voit pas l\'état');
  // Un virement de 150 000 qui règle deux impôts.
  const d = new Date();
  const s = await appel('POST', '/journal', 'cai', { date: jour, mois: MOIS[d.getMonth()], annee: d.getFullYear(), journal_id: C.a.caisse,
    rubrique_code: 'MIS', intitule: 'Impôts du mois', entree: 0, sortie: 150000 });
  // Sortie hors budget : en attente du directeur, qui l'autorise.
  let mouvementId = s.data.id;
  if (s.status !== 201) {
    const [att] = await sql('SELECT id FROM mouvements_attente WHERE tenant_id = $1 ORDER BY id DESC LIMIT 1', [C.a.tenant]);
    const ok = await appel('PATCH', `/mouvements-attente/${att.id}/approuver`, 'dir', {});
    assert.equal(ok.status, 200, ok.message);
    [{ id: mouvementId }] = await sql('SELECT id::text AS id FROM journal WHERE tenant_id = $1 AND sortie = 150000 ORDER BY id DESC LIMIT 1', [C.a.tenant]);
  }
  s.data.id = mouvementId;
  const cands = (await appel('GET', `/finance/impots/mouvements?journal_id=${C.a.caisse}&date=${jour}`, 'cai')).data;
  assert.ok(cands.some((m) => m.id === String(s.data.id) && m.disponible === 150000));
  const base = { annee: d.getFullYear(), date_paiement: jour, mode: 'caisse', journal_id: C.a.caisse, mouvement_id: s.data.id, reference: 'Q-0001' };
  const p1 = await appel('POST', '/finance/impots/paiements', 'cai', { ...base, impot_id: tva, mois: d.getMonth() + 1, montant: 100000, ...piece });
  assert.equal(p1.status, 201, p1.message);
  assert.equal(p1.data.mouvement_numero !== null, true);
  const trop = await appel('POST', '/finance/impots/paiements', 'cai', { ...base, impot_id: patente, montant: 60000 });
  assert.equal(trop.code, 'MOUVEMENT', 'le virement ne couvre que 50 000 encore');
  const p2 = await appel('POST', '/finance/impots/paiements', 'cai', { ...base, impot_id: patente, montant: 50000 });
  assert.equal(p2.status, 201, p2.message);
  const sansJournal = await appel('POST', '/finance/impots/paiements', 'cai', { annee: d.getFullYear(), date_paiement: jour, mode: 'banque', impot_id: tva, montant: 1 });
  assert.equal(sansJournal.status, 400);
  const autre = await appel('POST', '/finance/impots/paiements', 'dir', { annee: d.getFullYear(), mois: 1, date_paiement: jour, mode: 'autre', impot_id: tva, montant: 25000, reference: 'Compensation' });
  assert.equal(autre.status, 201, autre.message);
  const et = (await appel('GET', '/finance/impots?annee=' + d.getFullYear(), 'dir')).data;
  const ligneTva = et.grille.find((g) => g.impot_id === tva);
  assert.equal(ligneTva.mois[d.getMonth()] + (d.getMonth() === 0 ? 0 : ligneTva.mois[0]), d.getMonth() === 0 ? 125000 : 125000);
  assert.equal(et.grille.find((g) => g.impot_id === patente).annuel, 50000, 'impôt sans mois : annuel');
  assert.equal(et.total, 175000);
  assert.deepEqual(et.par_mode, { caisse: 150000, autre: 25000 });
  // Quittance : lisible ; isolement des clients.
  const q = await fetch(`${BASE}/finance/impots/paiements/${p1.data.id}/piece`, { headers: { Authorization: `Bearer ${C.a.u.cai.token}` } });
  assert.equal(q.status, 200);
  assert.equal((await fetch(`${BASE}/finance/impots/paiements/${p1.data.id}/piece`, { headers: { Authorization: `Bearer ${C.b.u.dir.token}` } })).status, 404);
  assert.equal((await appel('GET', '/finance/impots', 'dir', undefined, 'b')).data.total, 0);
  // Modification et retrait : l'auteur ou le directeur seulement.
  assert.equal((await appel('PUT', `/finance/impots/paiements/${autre.data.id}`, 'cai', { annee: d.getFullYear(), mois: 1, date_paiement: jour, mode: 'autre', impot_id: tva, montant: 1 })).status, 403);
  const mod = await appel('PUT', `/finance/impots/paiements/${p2.data.id}`, 'cai', { ...base, impot_id: patente, montant: 40000 });
  assert.equal(mod.status, 200, mod.message);
  assert.equal((await appel('DELETE', `/finance/impots/paiements/${p2.data.id}`, 'dir')).status, 200);
  // Types : ajout d'un impôt propre au client, code unique.
  assert.equal((await appel('POST', '/finance/impots/types', 'cai', { code: 'TDL', libelle: 'Taxe de développement local' })).status, 201);
  assert.equal((await appel('POST', '/finance/impots/types', 'cai', { code: 'TDL', libelle: 'x' })).code, 'DOUBLON');
});
