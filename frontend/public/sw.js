// =====================================================================
// NJ Caisse Pro — Service Worker (PWA)
// Même stratégie que l'ancien frontend/legacy/sw.js (cache-first pour les
// assets statiques, network-first pour les GET API), mais sans liste figée
// de fichiers : le build Vite produit des noms de bundle hashés à chaque
// build, donc les assets statiques sont mis en cache à la volée dès qu'ils
// sont récupérés avec succès (cacheFirstStatic), plutôt que pré-listés.
// =====================================================================

// v5 : la page HTML passe en NETWORK-FIRST. En v4 elle était servie
// cache-first : une fois « / » en cache, le navigateur gardait l'ancien
// index.html — donc l'ancien bundle JS — indéfiniment, et aucun déploiement
// n'apparaissait chez les utilisateurs. Changer de nom de cache purge tout.
const CACHE_STATIC  = 'nj-caisse-pro-static-v110';   // v110 : achats — catégorie créée depuis la facture, autres taxes ajoutées ou retenues, compte retiré, pièce jointe obligatoire, demande d'avoir et avoir reçu, tableau en trois listes, autorisation de paiement et paiement par un tiers en fin de menu, dettes simplifiées (migration 092) ; v109 : facture client par type de service (colonne « Prestation » retirée de la saisie et du PDF, catalogue des prestations retiré de la configuration) ; v108 : facture d'avoir client sur réclamation (motif, produits de la facture réclamée, plafonds, directeur seul), bouton « + Facture d'avoir » au tableau de facturation (migration 091) ; v107 : dettes fournisseurs — factures déjà payées (période) et détail des règlements par facture ; v106 : registre des achats (montant global HT et TVA, numéro à l'enregistrement, aucune suppression), autorisation de paiement par le directeur, factures à payer par la caisse dans Dépenses en attente avec bon de sortie, dettes fournisseurs par fournisseur et par facture (migration 090) ; v105 : nouvel ordre du menu (Missions après Gestion des activités, Inventaire avec le solde physique de caisse), état des impôts payés (migration 089) ; v104 : menu Facturation allégé, nature du document en onglets du tableau de facturation ; v103 : bouton « Modifier » sur les types d'achat (compte comptable) ; v102 : types d'achat configurables (Configuration → Achats, migration 088), photo de facture au téléphone ; v101 : menu Achats allégé (les types d'achat restent en onglets du tableau) ; v100 : Missions (ordre de mission, avance facultative, justification, régularisation, migration 087), tiers payeur sur les factures fournisseurs, tableau des contrôles, règlements reçus ; v99 : validation de la sortie par la caissière fiable (ordre retrouvé même depuis un écran en cache, bon de sortie non bloqué par le navigateur) ; v98 : décaissement en deux temps (ordre du chef de projet en attente, sortie validée par la caissière, bon de sortie à signer) et invitation par e-mail pour créer son mot de passe, migration 086 ; v97 : équipe des projets (création des chefs de projet et responsables d'activité, ONG et associations) ; v96 : demandes de fonds — solde de la caisse vérifié avant décaissement, manque porté à la Demande de fonds, mails à chaque étape, migration 085 ; v95 : lot F10, tableau des immobilisations (registre, plan d'amortissement, tableau de l'exercice), migration 084 ; v94 : menu relu aussitôt quand la forme juridique change (PME ↔ ONG / association) ; v93 : gestion des activités simplifiée (demandes de fonds → budget approuvé → caisse, dépenses et justificatifs, rapport financier ; projets et responsables en configuration), migration 083 ; v92 : NJ FINANCE lot F7 (import et lecture automatique des factures fournisseurs : PDF et photos lus sur le serveur, champs proposés à vérifier, pièce à côté de la saisie), migration 082 ; v91 : Caisse Pro en trois volets (Prévision, Saisies, Reporting), arrêts de caisse et écarts dans Contrôle ; v90 : NJ FINANCE, menu réorganisé (Configuration avec clients et fournisseurs, Achats, Gestion des activités, Facturation, Caisse Pro, Contrôle, Reporting) ; v89 : NJ FINANCE lot F8 (ventes et facturation : factures, avoirs et proformas clients, PDF au logo, paiement créé depuis la facture, règlements hors caisse validés par le directeur), migration 081 ; v88 : NJ FINANCE lot F6 (achats : factures fournisseurs de NJ FINANCE et de NJ COMMERCIAL, validation et écriture d'achat, avoirs, règlements reliés aux sorties de caisse, échéancier), migration 080 ; v87 : activités et projets réservés aux ONG et associations (rubrique Gestion d'activité, onglet Activités, choix à la saisie et réglage « activité obligatoire » retirés pour les PME) ; v86 : NJ FINANCE lot F5 (configuration de la facturation : catégories de charges et de produits, prestations et articles, familles, modes de règlement, comptes des taxes, numérotation des documents), migration 079 ; v85 : NJ FINANCE lot F4 (clients et fournisseurs : fiches, conditions de paiement, relevé de compte, mouvements de caisse, créances et dettes), migration 078 ; v84 : NJ FINANCE lot F3 (chaque mouvement de caisse produit son écriture, validée avec l'arrêté ; page Écritures de caisse dans NJ COMPTABILITÉ), migration 077 ; v83 : NJ COMPTABILITÉ, module à part relié à NJ FINANCE (écritures, grand livre, balance, exercices et journaux), migration 076 ; v82 : NJ FINANCE lot F2 (comptabilité : exercices et périodes, journaux comptables, écritures en partie double, validation, extourne, grand livre, balance), migration 075 ; v81 : arrêtés et inventaires de caisse ramenés dans la rubrique Caisse ; v80 : NJ FINANCE lot F1 (menu en rubriques : Clients et fournisseurs, Gestion d'activité, Caisse, Inventaire, Reporting et états financiers ; nom NJ FINANCE), migration 074 ; v79 : pièces justificatives ouvertes par l'API authentifiée (plus de lien public /uploads), migration 073 ; v78 : ligne budgétaire au forfait ou par unité (quantité × jours × prix unitaire), quantité réalisée sur les justificatifs ; v77 : suppression d'un budget validé par le directeur (motif, version précédente rétablie) ; v76 : suppression d'un projet ou d'une activité sans mouvement ; v75 : projets ONG lot P4 (remise globale, lignes budgétaires, utilisation lisible) ; v74 : tableau de bord — cumuls du mois (entrées, sorties) ; v73 : projets des ONG, lot P3 (justificatifs, contrôle, archives, bilan des activités) ; v72 : menu « Projets » des ONG / associations, lot P2 (projets, activités, responsables, budget soumis au directeur) ; v71 : projets des ONG / associations, lot P1 (nature de recette des rubriques, projet bénéficiaire d'un financement, remise de fonds contrôlée par le budget du projet) ; v70 : section « Signataires et exercice » retirée de l'onglet Entité de la caisse ; v69 : lot E, accueil NJ BUSINESS après chaque connexion (même avec un seul module), message propre à chaque situation (aucun module, accès retiré, module désactivé) ; v68 : téléphone reconnu même en « version pour ordinateur » (indices de l'appareil) ; v67 : ordinateur et téléphone connectés en même temps (une session par type d'appareil) ; v66 : une seule session par compte (refus d'un deuxième appareil, remplacement avec alerte e-mail, sessions ouvertes, déconnexion de tous les appareils) ; v65 : utilisateurs par module (listes par module, rattachement, profil du module, retrait, administration) ; v64 : création d'un client sans module (modules cochés à la création), paramètres de la caisse (choix du plan comptable, signataires, exercice) ; v63 : accès à la configuration de l'entreprise depuis la barre du haut (retiré du menu de la caisse) ; v62 : configuration centrale de l'entreprise (socle NJ BUSINESS : identité, informations légales, logo, représentant légal) ; v61 : NJ COMMERCIAL lot 8, approvisionnement (demande d'achat avec stock de sécurité, consultations et portail fournisseur, comparaison, plusieurs bons, frais d'achat et coût réel) ; v60 : NJ COMMERCIAL, types de gestion des utilisateurs (achats, ventes, stock), familles (unité de stock en tête, achat et vente identiques par défaut), création rapide d'une unité, taxes choisies à la saisie des opérations ; v59 : plan SYCEBNL (associations / ONG) piloté par la forme juridique, compte d'emploi par compte comptable, registre des écarts de caisse ; v58 : état du stock en consultation seule, saisies dans Traitements → Stock (ouvertes sur place) ; v57 : saisies de stock ouvertes sur place dans l'état du stock ; v56 : « État du stock » déplacé dans Suivi et états ; v55 : NJ COMMERCIAL lot 6 (devis, commandes clients, livraisons) ; v54 : Société sans documents d'achat ; v53 : Société (remplissage sans caisse, documents d'achat rétablis) et accès sans caisse ; v52 : NJ COMMERCIAL, Société (compléments d'identité, documents d'achat retirés) ; v51 : NJ COMMERCIAL, menu en tiroirs et Configuration à onglets ; v50 : NJ COMMERCIAL lot 5 (réceptions, retours, factures et avoirs fournisseurs) ; v49 : permissions détaillées du stock (une par fonction) ; v48 : NJ COMMERCIAL lot 4 (moteur de stock CMUP/FIFO, entrées, sorties, transferts, inventaires) ; v47 : NJ COMMERCIAL lot 3 (unités et conversions) ; v46 : NJ COMMERCIAL lots 1-2 (menu en 4 rubriques, agences, familles, périmètre) ; v45 : accès à NJ COMMERCIAL (profils par module, accueil explicite) ; v44 : NJ COMMERCIAL, bons de commande, tableau de bord, documents, historique, vérification publique ; v43 : NJ COMMERCIAL, demandes d'achat et autorisations ; v42 : NJ COMMERCIAL, paramétrage des achats ; v41 : catalogue des modules (DSF, REVIS, CG) ; v40 : suppression d'un client (plateforme) ; v39 : passerelle interactive ; v38 : bouton Rafraîchir ; v37 : NJ BUSINESS (accueil, modules, logo)
const CACHE_DYNAMIC = 'nj-caisse-pro-dynamic-v91';

const APP_SHELL = ['/', '/manifest.json'];

const CACHEABLE_API = ['/api/rubriques', '/api/config', '/api/projets/saisie'];

self.addEventListener('install', (event) => {
  console.log('[SW] Install');
  event.waitUntil(
    caches.open(CACHE_STATIC).then((cache) =>
      cache.addAll(APP_SHELL).catch((err) => console.warn('[SW] Certains assets non mis en cache :', err))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  console.log('[SW] Activate');
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_STATIC && k !== CACHE_DYNAMIC).map((k) => {
          console.log('[SW] Suppression ancien cache :', k);
          return caches.delete(k);
        })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.protocol.startsWith('http')) return;

  if (url.pathname.startsWith('/api/')) {
    if (event.request.method === 'GET') {
      event.respondWith(networkFirstApi(event.request));
    }
    // Mutations (POST/PUT/DELETE/PATCH) : on laisse passer, gérées côté app (syncManager.js).
    return;
  }

  if (event.request.method !== 'GET') return;

  // Page HTML (navigation) : toujours le réseau d'abord, cache si hors ligne.
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(networkFirstPage(event.request));
    return;
  }

  // Ressources d'un autre domaine (polices, CDN…) : pas d'interception.
  if (url.origin !== self.location.origin) return;

  // Bundles Vite hashés (/assets/index-XXXX.js) : immuables → cache-first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirstStatic(event.request));
    return;
  }

  // Le reste (manifest, icônes…) : réseau d'abord, cache en secours.
  event.respondWith(networkFirstPage(event.request));
});

const networkFirstPage = async (request) => {
  try {
    let networkResponse = await fetch(request);
    // Route React (/demande-demo, /activation/…, /prospects…) inconnue du
    // serveur statique : on sert l'application (index.html), qui affiche la page.
    if (request.mode === 'navigate' && networkResponse.status === 404) {
      networkResponse = await fetch('/', { cache: 'no-store' });
    }
    if (networkResponse.ok) {
      const cache = await caches.open(CACHE_STATIC);
      cache.put(request.mode === 'navigate' ? '/' : request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    const cached = await caches.match(request.mode === 'navigate' ? '/' : request);
    if (cached) return cached;
    return new Response('Hors ligne', { status: 503 });
  }
};

const networkFirstApi = async (request) => {
  const url = new URL(request.url);
  const isCacheable = CACHEABLE_API.some((p) => url.pathname.startsWith(p));

  try {
    const networkResponse = await fetch(request.clone());
    if (networkResponse.ok && isCacheable) {
      const cache = await caches.open(CACHE_DYNAMIC);
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    if (isCacheable) {
      const cached = await caches.match(request);
      if (cached) {
        console.log('[SW] Offline fallback cache :', url.pathname);
        return cached;
      }
    }
    return new Response(
      JSON.stringify({ error: 'Hors ligne. Données non disponibles.', offline: true }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
};

const cacheFirstStatic = async (request) => {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const networkResponse = await fetch(request.clone());
    if (networkResponse.ok) {
      const cache = await caches.open(CACHE_STATIC);
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    if (request.destination === 'document') {
      const indexCached = await caches.match('/');
      if (indexCached) return indexCached;
    }
    return new Response('Hors ligne', { status: 503 });
  }
};

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'CLEAR_CACHE') {
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))));
  }
});
