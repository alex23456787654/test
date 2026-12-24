'use strict';
{
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const copie = o => JSON.parse(JSON.stringify(o));
const octets = t => new TextEncoder().encode(t).length;
const idTour = n => 't' + String(n).padStart(5, '0');
const insecable = t => String(t ?? '').replace(/ ([?!:;»])/g, '\u00a0$1').replace(/« /g, '«\u00a0');
const liste = v => Array.isArray(v) ? v : [];
const heure = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('fr-FR', {day:'numeric', month:'long', hour:'2-digit', minute:'2-digit'}); };
const garde = { lire(c) { try { return localStorage.getItem(c); } catch { return null; } },
                ecrire(c, v) { try { localStorage.setItem(c, v); } catch { /* sans stockage, la page marche quand même */ } } };

const LISTES = {memoire:'Faits établis ici', fils:'Fils ouverts ici', a_verifier:'À vérifier sur l’ordinateur', a_compter:'XP à compter', arbitrages:'Arbitrages de table'};
const BUDGET = 235000;          // l'appel accepte 262 144 octets
const BUDGET_TOURS = 60000;
const RONDES = 7;               // allers et retours au plus dans un tour (jets, consultations)

const moi = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);
let db = null, sample = null;
let socle = {}, etat = null, tours = new Map(), coffreMeta = null, coffre = null;
let confirme = false, limite = 60, stopTours = null;
let courant = null;             // {tour, flux, phase, ctl} : le tour que cette page joue
let onglet = 'situation', chapitre = 0, avisHaut = '';

/* ---------- Texte ---------- */

function html(md) {
  const texte = insecable(md).replace(/<!--[\s\S]*?(-->|$)/g, '');
  if (!window.marked || !window.DOMPurify) return texte.split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');
  const propre = DOMPurify.sanitize(marked.parse(texte), {FORBID_TAGS:['style','form','input','button','textarea','select','img','iframe'], FORBID_ATTR:['style','class','id']});
  return propre.replace(/<table>([\s\S]*?)<\/table>/g, (t) => {
    const colonnes = (t.match(/<tr>[\s\S]*?<\/tr>/) || [''])[0].split(/<t[hd]/).length - 1;
    const court = t.replace(/<[^>]+>/g, '').length < 220;
    return `<div class="scroll${court || colonnes < 3 ? ' court' : ''}">${t}</div>`;
  });
}

const sansBout = t => t.replace(/<\/?[a-z]*$/, '');
function balise(texte, nom) {
  const m = texte.match(new RegExp(`<${nom}>([\\s\\S]*?)(</${nom}>|$)`));
  return m ? sansBout(m[1]).trim() : '';
}
function recitDe(texte) {
  const morceaux = [...texte.matchAll(/<recit>([\s\S]*?)(<\/recit>|$)/g)].map(m => sansBout(m[1]).trim());
  if (morceaux.length) return morceaux.join('\n\n');
  if (/<(rappel|jets|maj|consulter)\b/.test(texte)) return '';
  return texte.trim().startsWith('<') ? '' : sansBout(texte).trim();
}
function json(texte) {
  if (!texte) return null;
  for (const t of [texte, texte.slice(texte.search(/[\[{]/), Math.max(texte.lastIndexOf('}'), texte.lastIndexOf(']')) + 1)]) {
    try { return JSON.parse(t); } catch { /* on essaie la forme suivante */ }
  }
  return undefined;
}

/* ---------- Dés ---------- */

function de(faces) {
  const plafond = Math.floor(4294967296 / faces) * faces, b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= plafond);
  return b[0] % faces + 1;
}
function evaluer(notation, mode, critique) {
  let e = String(notation ?? '').replace(/\s+/g, '').toLowerCase();
  if (!/^[+-]?(\d*d\d+(k[hl]\d+)?|\d+)([+-](\d*d\d+(k[hl]\d+)?|\d+))*$/.test(e)) throw new Error('notation illisible');
  if (mode === 'avantage' || mode === 'desavantage') e = e.replace(/(^|[+-])1?d20(?!\d|k)/, `$12d20k${mode === 'avantage' ? 'h' : 'l'}1`);
  let total = 0, naturel = null; const morceaux = [];
  for (const terme of e.match(/[+-]?[^+-]+/g)) {
    const signe = terme[0] === '-' ? -1 : 1, corps = terme.replace(/^[+-]/, ''), avant = signe < 0 ? '−' : morceaux.length ? '+' : '';
    if (/^\d+$/.test(corps)) { total += signe * +corps; morceaux.push(avant + corps); continue; }
    const [, nb, faces, sens, combien] = corps.match(/^(\d*)d(\d+)(?:k([hl])(\d+))?$/);
    const nombre = (+nb || 1) * (critique ? 2 : 1), f = +faces;
    if (nombre > 100 || f < 2 || f > 1000) throw new Error('dés hors limites');
    const tirages = Array.from({length: nombre}, () => de(f));
    let retenus = tirages;
    if (sens) retenus = [...tirages].sort((a, b) => sens === 'h' ? b - a : a - b).slice(0, Math.max(1, +combien));
    total += signe * retenus.reduce((a, b) => a + b, 0);
    if (f === 20 && retenus.length === 1) naturel = retenus[0];
    morceaux.push(`${avant}${nombre}d${f} [${tirages.join(', ')}]${sens ? ` → ${retenus.join(', ')}` : ''}`);
  }
  return {total, naturel, detail: morceaux.join(' ')};
}
function lancer(demandes) {
  const faits = {}, rendus = [];
  for (const d of liste(demandes).slice(0, 12)) {
    const jet = {id:String(d.id ?? rendus.length), qui:String(d.qui ?? ''), quoi:String(d.quoi ?? ''), type:String(d.type ?? 'autre'),
      de:String(d.de ?? ''), mode:String(d.mode ?? 'normal'), dd:Number.isFinite(+d.dd) && d.dd !== null ? +d.dd : null,
      secret:!!d.secret, total:null, detail:'', naturel:null, reussi:null, lance_le:new Date().toISOString()};
    if (d.si !== undefined) jet.si = String(d.si);
    if (d.sinon !== undefined) jet.sinon = String(d.sinon);
    const parent = faits[jet.si ?? jet.sinon];
    const retenu = jet.si !== undefined ? parent?.reussi === true : jet.sinon !== undefined ? parent?.reussi === false : true;
    if (retenu) {
      try {
        const critique = jet.type === 'degats' && parent?.type === 'attaque' && parent.naturel === 20;
        Object.assign(jet, evaluer(jet.de, jet.mode, critique));
        if (jet.dd !== null) jet.reussi = jet.type === 'attaque' && jet.naturel === 20 ? true : jet.type === 'attaque' && jet.naturel === 1 ? false : jet.total >= jet.dd;
      } catch (e) { jet.detail = 'non lancé, ' + e.message; }
    } else jet.detail = 'non lancé, la condition n’est pas remplie';
    faits[jet.id] = jet; rendus.push(jet);
  }
  return rendus;
}
const direJet = j => `${j.id}) ${j.qui}, ${j.quoi}${j.dd !== null ? `, ${j.type === 'attaque' ? 'CA' : 'DD'} ${j.dd}` : ''} : ` +
  (j.total === null ? j.detail : `${j.total} (${j.detail})${j.reussi === null ? '' : j.reussi ? ', réussi' : ', raté'}${j.naturel === 20 ? ', 20 naturel' : j.naturel === 1 ? ', 1 naturel' : ''}`);

/* ---------- Ce que Claude reçoit ---------- */

const jusqua = () => socle.meta?.jusqua_tour || 0;
const joues = () => [...tours.values()].filter(t => t.statut === 'fait' && t.n > jusqua()).sort((a, b) => a.n - b.n);
const joueur = () => liste(socle.fiches?.persos).find(p => p.categorie === 'pj');

async function lireCoffre() {
  if (!coffreMeta) return [];
  if (coffre?.date !== coffreMeta.depose_le) {
    const s = await db.collection('coffre').get();
    coffre = {date: coffreMeta.depose_le, docs: s.docs.filter(d => d.id !== 'meta').map(d => d.data()).sort((a, b) => a.ordre - b.ordre)};
  }
  return coffre.docs;
}

function documents(secrets) {
  const s = socle, presents = liste(etat.presents).join(' ').toLowerCase();
  const d = [
    ['La table, ses limites, son tempo', s.table?.md, 1],
    ['L’état de la campagne au dernier dépôt', s.etat?.md, 1],
    ['Les fiches des personnages', liste(s.fiches?.persos).map(p => `### ${p.nom}\n${p.qui}\n${p.recit || ''}\n${liste(p.sections).map(x => `#### ${x.titre}\n${x.md}`).join('\n')}`).join('\n\n'), 1],
    ['Les gens rencontrés', liste(s.gens?.liste).map(p => `- ${p.nom}, ${p.qui} (${p.statut}). ${p.on_sait}`).join('\n'), 3],
    ['Le monde public', s.monde?.md, 4],
    ['La dernière séance jouée sur l’ordinateur', s.seance ? `${s.seance.titre}\n\n${s.seance.md}` : '', 2],
  ].filter(x => x[1]);
  for (const c of secrets) {
    const present = c.genre === 'pnj' && presents.split(/[\s,-]+/).some(m => m.length > 3 && c.id.includes(m.normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
    d.push([`SECRET, ${c.genre} ${c.id}`, c.md, c.genre === 'pnj' ? (present ? 1 : 5) : c.genre === 'reserve' ? 5 : 1]);
  }
  return d;
}

function enMessages(t) {
  const m = [{role:'user', content: t.action}];
  t.echanges.forEach((e, i) => {
    let c = '';
    if (e.rappel) c += `<rappel>\n${e.rappel}\n</rappel>\n`;
    if (e.recit) c += `<recit>\n${e.recit}\n</recit>\n`;
    if (e.jets?.length) c += `<jets>${JSON.stringify(e.jets.map(({id, qui, quoi, type, de, mode, dd, secret, si, sinon}) => ({id, qui, quoi, type, de, mode, dd, secret, si, sinon})))}</jets>`;
    else if (e.consulte?.length) c += `<consulter>${JSON.stringify(e.consulte)}</consulter>`;
    else if (t.statut === 'fait' && i === t.echanges.length - 1) c += `<maj>${JSON.stringify(t.maj || {})}</maj>`;
    m.push({role:'assistant', content: c || '<recit></recit>'});
    if (e.jets?.length) m.push({role:'user', content:`Résultats lancés par la page :\n${e.jets.map(direJet).join('\n')}\n\nReprends le récit à partir de ces résultats, sans répéter ce que tu as déjà raconté ni le <rappel>.`});
    else if (e.consulte?.length) m.push({role:'user', content:`${e.reponse || 'Rien trouvé.'}\n\nReprends.`});
    else if (e.relance) m.push({role:'user', content: e.relance});
  });
  return m;
}

function consulter(noms) {
  return liste(noms).slice(0, 6).map(n => {
    const nom = String(n).trim();
    if (/^recit\s*:/i.test(nom)) {
      const mot = nom.replace(/^recit\s*:/i, '').trim().toLowerCase();
      const passages = mot.length < 3 ? [] : String(socle.recit?.md || '').split(/\n{2,}/).filter(p => p.toLowerCase().includes(mot));
      return `Séances passées, « ${mot} » : ${passages.length ? '\n' + passages.slice(-8).join('\n…\n').slice(0, 9000) : 'aucun passage'}`;
    }
    const bloc = socle.blocs?.blocs?.[nom.toLowerCase().replace(/\s+/g, '-')];
    return `Bloc ${nom} : ${bloc ? JSON.stringify(bloc) : 'absent des données, pars du plus proche et note l’écart'}`;
  }).join('\n\n');
}

function composer(tour, secrets) {
  const blocs = Object.keys(socle.blocs?.blocs || {}).join(', ');
  const vivant = copie(etat); delete vivant.main; delete vivant.maj_le;
  const tete = [REGLES, secrets.length ? AVEC_COFFRE : SANS_COFFRE, FORMAT + (blocs ? `\n- Blocs disponibles : ${blocs}.` : '')].join('\n\n');
  const fin = `# La scène au dernier dépôt\n${socle.reprise?.seance || ''}, « ${socle.reprise?.scene || ''} »\n\n${socle.reprise?.texte || ''}`;

  // Les tours passés, du plus récent au plus ancien, tant qu'il y a de la place.
  const passes = []; let poids = 0;
  for (const t of joues().filter(t => t.n < tour.n).reverse()) {
    const m = enMessages(t), p = octets(m.map(x => x.content).join(''));
    if (poids + p > BUDGET_TOURS) break;
    poids += p; passes.unshift(m);
  }
  const present = enMessages(tour);
  present[0].content = `# L’état exact de la partie, maintenant (il fait foi sur les documents)\n${JSON.stringify(vivant)}\n\n# Ce que dit le joueur\n${tour.action}`;

  let reste = BUDGET - octets(tete) - octets(fin) - poids - octets(present.map(x => x.content).join(''));
  const tous = documents(secrets), pris = new Set();
  for (const d of [...tous].sort((a, b) => a[2] - b[2])) {
    const p = octets(d[0]) + octets(d[1]) + 8;
    if (p <= reste) { pris.add(d); reste -= p; }
  }
  const manque = tous.filter(d => !pris.has(d)).map(d => d[0]);
  const corps = tous.filter(d => pris.has(d)).map(d => `# ${d[0]}\n${d[1]}`).join('\n\n');
  const absent = manque.length ? `\n\n# Documents non joints, faute de place\n${manque.join('\n')}\nNe tranche rien qui en dépende.` : '';
  return [{role:'user', content:`${tete}\n\n${corps}${absent}\n\n${fin}`}, ...passes.flat(), ...present];
}

/* ---------- La fiche vivante ---------- */

const borne = (v, max, defaut) => Number.isFinite(+v) && v !== null && v !== '' ? Math.max(0, Math.min(max, Math.round(+v))) : defaut;
function trouverPerso(e, cle) {
  const c = String(cle).toLowerCase();
  return Object.entries(e.persos).find(([id, p]) => id === c || p.nom.toLowerCase() === c || c.startsWith(p.nom.toLowerCase()))?.[1];
}
function appliquer(depart, maj, n) {
  const e = copie(depart);
  for (const k of ['scene', 'date_db', 'bourse', 'notes_mj']) if (typeof maj[k] === 'string' && maj[k].trim()) e[k] = maj[k].trim();
  if (['ouverte', 'serrée', 'serree'].includes(maj.tempo)) e.tempo = maj.tempo === 'ouverte' ? 'ouverte' : 'serrée';
  if (Array.isArray(maj.presents)) e.presents = maj.presents.map(String);
  for (const [cle, m] of Object.entries(maj.persos && typeof maj.persos === 'object' ? maj.persos : {})) {
    const p = trouverPerso(e, cle);
    if (!p || !m || typeof m !== 'object') continue;
    p.pv = borne(m.pv, p.pv_max, p.pv);
    p.pv_temp = borne(m.pv_temp, 99, p.pv_temp);
    for (const [niv, v] of Object.entries(m.emplacements || {})) if (p.emplacements[niv]) p.emplacements[niv].reste = borne(v?.reste ?? v, p.emplacements[niv].max, p.emplacements[niv].reste);
    if (p.points) p.points.reste = borne(m.points?.reste ?? m.points, p.points.max, p.points.reste);
    if (typeof m.inspiration === 'boolean') p.inspiration = m.inspiration;
    if (typeof m.concentration === 'string') p.concentration = m.concentration;
    if (Array.isArray(m.etats)) p.etats = m.etats.map(String);
  }
  if (Array.isArray(maj.objets)) e.objets = [...liste(e.objets), ...maj.objets.map(String)];
  for (const k of Object.keys(LISTES)) if (Array.isArray(maj[k])) e[k] = [...liste(e[k]), ...maj[k].map(String).filter(x => !liste(e[k]).includes(x))];
  e.tour = n; e.maj_le = new Date().toISOString();
  return e;
}

/* ---------- Écrire dans la base ---------- */

let file = Promise.resolve();
function ecrire(chemin, donnees) {
  const propre = copie(donnees);
  const suite = file.catch(() => {}).then(() => db.doc(chemin).set(propre))
    .catch(async e => { if (e?.code !== 'unavailable') throw e; await new Promise(r => setTimeout(r, 900 + Math.random() * 900)); return db.doc(chemin).set(propre); });
  file = suite;
  return suite;
}
const verrou = ttlMs => db.doc('partie/verrou').acquire({holder: moi, ttlMs});

// L'état et les tours s'écrivent en deux fois. Si la seconde a manqué, le dernier tour fait foi.
function etatJuste() {
  const fini = joues().at(-1);
  if (fini) return fini.n !== etat.tour && fini.apres ? fini.apres : etat;
  const annule = [...tours.values()].filter(t => t.statut === 'annule' && t.n > jusqua()).sort((a, b) => a.n - b.n)[0];
  return etat.tour > jusqua() && annule ? annule.avant : etat;
}

/* ---------- Jouer un tour ---------- */

const PANNES = {
  not_granted:'La page n’a pas l’autorisation d’appeler Claude. Rouvre-la et accepte la demande pour jouer.',
  sampling_disabled:'Claude n’est pas disponible pour ce compte en ce moment.',
  rate_limited:'Ta limite d’usage Claude est atteinte, ou les appels sont trop rapprochés. Le tour est gardé, reprends-le plus tard.',
  session_expired:'Ta session Claude a expiré. Reconnecte-toi, le tour est gardé.',
  refused:'Claude a refusé de répondre à ce tour. Annule-le et formule l’action autrement.',
  empty_completion:'Claude n’a rien répondu. Tu peux reprendre le tour.',
  prompt_too_large:'La partie est devenue trop longue pour un seul appel. Fais rentrer les tours sur l’ordinateur, depuis Liaison.',
  quota_exceeded:'La base de la page est pleine. Exporte la partie depuis Liaison.',
  revoked:'La page a perdu l’accès aux données. Recharge-la.',
};
const panne = e => PANNES[e?.code] || 'La connexion a été coupée. Le tour est gardé, tu peux le reprendre.';

async function prendreLaMain() {
  if (!confirme) { avisHaut = 'La page n’a pas encore joint la base. Attends la connexion avant de jouer, pour ne pas écraser une partie plus récente.'; return false; }
  if (ecritureFiche) { clearTimeout(ecritureFiche); ecritureFiche = null; await ecrire('partie/etat', etat); }
  const v = await verrou(60000);
  if (!v.acquired) { avisHaut = 'Un tour se joue en ce moment sur un autre appareil. S’il a été interrompu, réessaie dans une minute.'; return false; }
  const frais = await db.doc('partie/etat').get();
  if (frais.exists) {
    const f = frais.data();
    if (f.tour !== etat.tour || f.maj_le !== etat.maj_le) { etat = copie(f); avisHaut = 'La partie a avancé sur un autre appareil. Relis la suite avant de jouer.'; await verrou(1000); return false; }
  }
  if (etat.main !== 'page') { await verrou(1000); return false; }
  avisHaut = '';
  return true;
}

async function commencer(action) {
  if (courant || !db || !sample || !etat) return;
  courant = {tour:null, flux:'', phase:'J’enregistre le tour.'};
  peindreSaisie();
  try {
    if (!await prendreLaMain()) { courant = null; peindre(); return; }
    etat = copie(etatJuste());
    const haut = await db.collection('tours').orderBy('n', 'desc').limit(1).get();
    const n = Math.max(etat.tour, jusqua(), haut.docs[0]?.data().n || 0) + 1;
    const tour = {n, action, scene: etat.scene || '', echanges: [], statut:'en_cours', avant: copie(etat), cree_le: new Date().toISOString()};
    await ecrire('tours/' + idTour(n), tour);
    tours.set(n, tour);
    $('action').value = ''; garde.ecrire('brouillon', ''); ajuster();
    await derouler(tour);
  } catch (e) { courant = null; avisHaut = panne(e); peindre(); }
}

async function continuer(n) {
  if (courant || !db || !sample) return;
  courant = {tour:null, flux:'', phase:'Je reprends le tour.'};
  peindreSaisie();
  try {
    if (!await prendreLaMain()) { courant = null; peindre(); return; }
    await derouler(copie(tours.get(n)));
  } catch (e) { courant = null; avisHaut = panne(e); peindre(); }
}

async function derouler(tour) {
  const ctl = new AbortController();
  courant = {tour, flux:'', phase:'Le MJ réfléchit.', ctl};
  delete tour.panne;
  const chemin = 'tours/' + idTour(tour.n);
  const battement = setInterval(() => verrou(60000).catch(() => {}), 25000);
  peindre(); versTour(tour.n);
  try {
    const secrets = await lireCoffre();
    for (let ronde = tour.echanges.length; ; ronde++) {
      courant.flux = ''; courant.phase = ronde ? 'Le MJ reprend.' : 'Le MJ réfléchit.';
      peindreTour(tour.n);
      const {text, truncated} = await sample(composer(tour, secrets), {
        cache:false, signal: ctl.signal, modelTier: garde.lire('narration') === 'complex' ? 'complex' : 'default',
        onText: ({text}) => { courant.flux = text; peindreTour(tour.n); },
      });
      const e = {rappel: ronde ? '' : balise(text, 'rappel'), recit: recitDe(text), jets: []};
      const demandes = json(balise(text, 'jets')), noms = json(balise(text, 'consulter')), maj = json(balise(text, 'maj'));
      const dernier = ronde >= RONDES - 1;
      let fini = false;
      if (Array.isArray(demandes) && demandes.length && !dernier) e.jets = lancer(demandes);
      else if (demandes === undefined && !dernier) e.relance = 'Ton bloc <jets> est illisible. Renvoie seulement ce bloc, en JSON valide.';
      else if (Array.isArray(noms) && noms.length && !dernier) { e.consulte = noms.map(String).slice(0, 6); e.reponse = consulter(noms); }
      else fini = true;
      tour.echanges.push(e);
      courant.flux = '';
      if (!fini) { courant.frais = tour.echanges.length - 1; await ecrire(chemin, tour); peindreTour(tour.n); continue; }

      tour.maj = maj && typeof maj === 'object' && !Array.isArray(maj) ? maj : {};
      if (truncated) tour.note = 'La réponse a été coupée avant la fin.';
      else if (maj === undefined || dernier) tour.note = 'La fiche n’a pas pu être mise à jour par ce tour. Vérifie-la.';
      tour.apres = appliquer(etat, tour.maj, tour.n);
      tour.statut = 'fait';
      await ecrire(chemin, tour);
      etat = copie(tour.apres);
      tours.set(tour.n, tour);
      await ecrire('partie/etat', etat);
      break;
    }
  } catch (e) {
    if (tour.statut !== 'fait') { tour.panne = e?.code === 'cancelled' ? 'Tu as arrêté le tour.' : panne(e); tours.set(tour.n, tour); }
    else avisHaut = 'Le récit est gardé, mais la fiche n’a pas pu être enregistrée. Elle se corrigera au prochain tour.';
  } finally {
    clearInterval(battement);
    courant = null;
    verrou(1000).catch(() => {});
    peindre();
  }
}

// Revenir après le tour n : les suivants sont annulés, l'état d'alors est remis.
async function revenir(n, reprendreTexte) {
  if (courant) return;
  try { if (!await prendreLaMain()) return peindre(); } catch (e) { avisHaut = panne(e); return peindre(); }
  const apres = [...tours.values()].filter(t => t.n > n && t.n > jusqua() && t.statut !== 'annule').sort((a, b) => a.n - b.n);
  if (!apres.length) return;
  try {
    const cible = {...copie(apres[0].avant), main:'page', maj_le: new Date().toISOString()};
    for (const t of apres.reverse()) { const a = {...copie(t), statut:'annule'}; delete a.panne; await ecrire('tours/' + idTour(t.n), a); tours.set(t.n, a); }
    etat = cible; await ecrire('partie/etat', etat);
    if (reprendreTexte && !$('action').value.trim()) { $('action').value = reprendreTexte; garde.ecrire('brouillon', reprendreTexte); ajuster(); }
  } catch (e) { avisHaut = panne(e); }
  verrou(1000).catch(() => {});
  peindre();
}

/* ---------- Affichage : jouer ---------- */

const rappelHtml = t => t ? `<div class="rappel">${t.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const m = l.match(/^[-*\s]*([^—:]{2,16}?)\s*[—:]\s*(.+)$/); return `<span>${m ? `<b>${esc(m[1].replace(/\*/g, ''))}</b> ${esc(m[2])}` : esc(l)}</span>`; }).join('')}</div>` : '';

function jetHtml(j, frais) {
  if (j.total === null) return '';
  if (j.secret) return `<li><span class="nom">Un jet secret a été lancé</span><span class="detail">Son détail est gardé dans le carnet, page Dés</span></li>`;
  const seuil = j.dd !== null ? `, ${j.type === 'attaque' ? 'CA' : 'DD'} ${j.dd}` : '';
  const issue = j.reussi === null ? '' : `<small>${j.reussi ? 'réussi' : 'raté'}</small>`;
  return `<li${frais ? ' class="roule"' : ''}><span class="nom">${esc([j.qui, j.quoi].filter(Boolean).join(', ') + seuil)}</span><span class="detail">${esc(j.detail)}</span><span class="total ${j.reussi === null ? '' : j.reussi ? 'oui' : 'non'}">${esc(j.total)}${issue}</span></li>`;
}

function tourHtml(t) {
  const mien = courant?.tour?.n === t.n;
  let h = `<p class="action">${esc(insecable(t.action))}</p>`;
  t.echanges.forEach((e, i) => {
    h += rappelHtml(e.rappel) + (e.recit ? `<div class="recit">${html(e.recit)}</div>` : '');
    const jets = liste(e.jets).map(j => jetHtml(j, mien && courant.frais === i)).join('');
    if (jets) h += `<ul class="jets">${jets}</ul>`;
  });
  if (mien) {
    const f = courant.flux, recit = recitDe(f);
    if (f) h += (t.echanges.length ? '' : rappelHtml(balise(f, 'rappel'))) + (recit ? `<div class="recit">${html(recit)}</div>` : '');
    h += `<p class="attente">${esc(/<(jets|consulter)>/.test(f) ? 'Les dés arrivent.' : /<maj>/.test(f) ? 'La fiche se met à jour.' : recit ? 'Le MJ raconte.' : courant.phase)}</p>`;
    return h;
  }
  if (t.note) h += `<p class="avis">${esc(t.note)}</p>`;
  if (t.statut === 'en_cours') h += `<div class="avis grave"><span>${esc(t.panne || 'Ce tour n’est pas fini. Il se joue sur un autre appareil, ou il a été interrompu.')}</span><div class="rang"><button class="fort" data-continuer="${t.n}">Reprendre le tour</button><button class="sobre" data-annuler="${t.n}">Annuler le tour</button></div></div>`;
  else if (etat?.main === 'page') {
    const dernier = joues().at(-1)?.n === t.n;
    h += `<div class="pied"><button class="lien" data-${dernier ? 'refaire' : 'revenir'}="${t.n}">${dernier ? 'Refaire ce tour' : 'Revenir ici'}</button></div>`;
  }
  return h;
}

const visibles = () => [...tours.values()].filter(t => t.statut !== 'annule' && t.n > jusqua()).sort((a, b) => a.n - b.n);
function peindreTour(n) {
  const el = $('tour-' + n), t = courant?.tour?.n === n ? courant.tour : tours.get(n);
  if (el && t) { const h = tourHtml(t); if (el._h !== h) { el.innerHTML = h; el._h = h; } }
}
function ouvertureHtml() {
  const r = socle.reprise;
  if (!r) return '';
  const image = /^images\/[\w.-]+$/.test(r.image || '') ? `<figure><img src="${esc(r.image)}" alt="" width="1300" height="867"></figure>` : '<div style="height:60px"></div>';
  return `${image}<div class="colonne" style="padding-bottom:0"><h2>${esc(r.scene)}</h2><p class="date">${esc(socle.meta?.date_db || '')}</p><div class="recit">${html(r.texte)}</div></div>`;
}
let ouverture = '';
function peindreFil() {
  if (!socle.reprise || !etat) return;
  const c = $('tours');
  if (!$('ouverture')) c.innerHTML = '<div class="ouverture" id="ouverture"></div><div class="colonne"><button class="lien" id="plus" hidden>Voir les tours précédents</button><div id="liste"></div><div id="avis" aria-live="polite"></div></div>';
  const o = ouvertureHtml();
  if (o !== ouverture) { $('ouverture').innerHTML = ouverture = o; }
  $('plus').hidden = tours.size < limite;
  const l = $('liste'), vus = visibles(), ids = new Set(vus.map(t => 'tour-' + t.n));
  for (const el of [...l.children]) if (!ids.has(el.id)) el.remove();
  vus.forEach((t, i) => {
    let el = $('tour-' + t.n);
    if (!el) { el = document.createElement('article'); el.className = 'tour'; el.id = 'tour-' + t.n; }
    if (l.children[i] !== el) l.insertBefore(el, l.children[i] || null);
    peindreTour(t.n);
  });
  let a = avisHaut ? `<p class="avis">${esc(avisHaut)}</p>` : '';
  if (etat.main !== 'page') a += `<div class="avis"><span>La partie est ouverte sur l’ordinateur${etat.maj_le ? ` depuis le ${esc(heure(etat.maj_le))}` : ''}. Si la séance y est finie et enregistrée, tu peux reprendre ici.</span><button class="fort" data-reprendre>Reprendre ici</button></div>`;
  if (!sample && claudeCherche === false) a += '<p class="avis">Cette vue ne peut pas appeler Claude. Tu peux lire, mais pas jouer. Ouvre la page depuis l’app Claude ou claude.ai, connecté à ton compte.</p>';
  $('avis').innerHTML = a;
}
let claudeCherche = true;

function versTour(n) { requestAnimationFrame(() => { const el = $('tour-' + n); if (!el) return; for (const x of $('liste').children) x.style.minHeight = ''; el.style.minHeight = $('fil').clientHeight + 'px'; $('fil').scrollTop = el.offsetTop - $('fil').offsetTop - 4; }); }
function ajuster() { const t = $('action'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, innerHeight * .34) + 'px'; }

function peindreSaisie() {
  const attend = visibles().some(t => t.statut === 'en_cours' && courant?.tour?.n !== t.n);
  $('saisie').hidden = !(etat && sample && etat.main === 'page');
  $('mots').hidden = !!courant;
  const b = $('envoyer');
  b.textContent = courant ? 'Arrêter' : 'Jouer';
  b.disabled = courant ? !courant.ctl : attend;
}

/* ---------- Affichage : fiches, carnet, liaison ---------- */

function peindreTete() {
  if (!etat) return;
  const p = etat.persos[joueur()?.id];
  $('etat-court').innerHTML = p ? `${p.pv}/${p.pv_max} PV<span class="large">${Object.entries(p.emplacements).map(([n, s]) => `, sorts de niveau ${esc(n)} ${s.reste}/${s.max}`).join('')}${p.points ? `, points ${p.points.reste}/${p.points.max}` : ''}</span>` : '';
}
function ronds(id, cle, r, nom) {
  return `<span class="points">${Array.from({length: r.max}, (_, i) => `<button aria-pressed="${i < r.reste}" aria-label="${esc(nom)}, ${i + 1} sur ${r.max}" data-perso="${esc(id)}" data-cle="${esc(cle)}" data-val="${i < r.reste ? i : i + 1}"></button>`).join('')}</span>`;
}
function peindreFiches() {
  const c = $('fiches');
  if (!etat || !socle.fiches) return;
  const ouverts = new Set([...c.querySelectorAll('details[open]')].map(d => d.dataset.k));
  c.innerHTML = liste(socle.fiches.persos).map(f => {
    const p = etat.persos[f.id]; if (!p) return '';
    const portrait = /^images\/[\w.-]+$/.test(f.portrait || '') ? `<img src="${esc(f.portrait)}" alt="" width="84" height="84">` : '<span></span>';
    let h = `<section class="perso"><div class="entete">${portrait}<div><h2>${esc(f.nom)}</h2><p>${esc(f.qui)}</p></div></div>
      <div class="vie"><strong>${p.pv}</strong><span><span class="jauge" style="display:block"><i style="width:${100 * p.pv / p.pv_max}%"></i></span></span><button data-perso="${esc(f.id)}" data-pv="-1" aria-label="Retirer un PV à ${esc(p.nom)}">−</button><button data-perso="${esc(f.id)}" data-pv="1" aria-label="Rendre un PV à ${esc(p.nom)}">+</button></div>
      <div class="ligne"><span>Points de vie</span><span>${p.pv} sur ${p.pv_max}${p.pv_temp ? `, plus ${p.pv_temp} temporaires` : ''}</span></div>`;
    for (const [n, s] of Object.entries(p.emplacements)) h += `<div class="ligne"><span>Emplacements de niveau ${esc(n)}</span>${ronds(f.id, 'e' + n, s, 'Emplacement de niveau ' + n)}</div>`;
    if (p.points) h += `<div class="ligne"><span>Points de sorcellerie</span>${ronds(f.id, 'points', p.points, 'Point de sorcellerie')}</div>`;
    if (f.categorie === 'pj') h += `<div class="ligne"><span>Inspiration</span>${ronds(f.id, 'inspiration', {reste: p.inspiration ? 1 : 0, max: 1}, 'Inspiration')}</div><div class="ligne"><span>Bourse</span><span>${esc(etat.bourse)}</span></div>`;
    if (p.concentration) h += `<div class="ligne"><span>Concentration</span><span>${esc(p.concentration)}</span></div>`;
    if (p.etats.length) h += `<div class="ligne"><span>États</span><span>${esc(p.etats.join(', '))}</span></div>`;
    if (f.categorie === 'pj' && liste(etat.objets).length) h += `<div class="ligne"><span>Gagné ou perdu ici</span><span>${etat.objets.map(esc).join('<br>')}</span></div>`;
    for (const s of [...liste(f.sections), ...(f.recit ? [{titre:'Son histoire', md:f.recit}] : [])]) {
      const k = f.id + s.titre;
      h += `<details data-k="${esc(k)}"${ouverts.has(k) ? ' open' : ''}><summary>${esc(s.titre)}</summary><div class="md">${html(s.md)}</div></details>`;
    }
    return h + '</section>';
  }).join('');
}

let ecritureFiche = null;
function toucher(b) {
  if (courant || etat.main !== 'page') return;
  const e = copie(etat), p = e.persos[b.dataset.perso]; if (!p) return;
  if (b.dataset.pv) p.pv = borne(p.pv + +b.dataset.pv, p.pv_max, p.pv);
  else if (b.dataset.cle === 'points') p.points.reste = borne(b.dataset.val, p.points.max, p.points.reste);
  else if (b.dataset.cle === 'inspiration') p.inspiration = b.dataset.val === '1';
  else { const s = p.emplacements[b.dataset.cle.slice(1)]; s.reste = borne(b.dataset.val, s.max, s.reste); }
  e.maj_le = new Date().toISOString(); etat = e;
  peindreTete(); peindreFiches();
  clearTimeout(ecritureFiche);
  ecritureFiche = setTimeout(() => { ecritureFiche = null; ecrire('partie/etat', etat).catch(x => { avisHaut = panne(x); peindre(); }); }, 700);
}

const ONGLETS = {situation:'Situation', recit:'Récit', seance:'Dernière séance', gens:'Gens', monde:'Monde', des:'Dés'};
const chapitres = () => String(socle.recit?.md || '').split(/^## /m).slice(1).map(c => { const i = c.indexOf('\n'); return {titre: c.slice(0, i).replace(/\*?\(.*?\)\*?/g, '').trim(), md: c.slice(i)}; });
function peindreCarnet() {
  if (!etat) return;
  $('choix-carnet').innerHTML = Object.entries(ONGLETS).map(([k, v]) => `<button data-onglet="${k}" aria-pressed="${k === onglet}">${v}</button>`).join('');
  let h = '';
  if (onglet === 'situation') {
    const presents = liste(etat.presents).join(', ');
    h = `<div class="md"><p><strong>${esc(etat.scene)}</strong><br>${esc(etat.date_db)}${presents ? `<br>${esc(presents)}` : ''}<br>Scène ${esc(etat.tempo)}</p>${Object.entries(LISTES).filter(([k]) => liste(etat[k]).length).map(([k, t]) => `<h3>${t}</h3><ul>${etat[k].map(x => `<li>${esc(x)}</li>`).join('')}</ul>`).join('')}</div>
      <h2 style="font-size:24px;margin:14px 0">Au dernier dépôt</h2><div class="md">${html(socle.etat?.md)}</div>`;
  } else if (onglet === 'recit') {
    const c = chapitres(); chapitre = Math.min(chapitre, Math.max(0, c.length - 1));
    h = c.length ? `<label><span class="date">Chapitre</span><select id="chapitre">${c.map((x, i) => `<option value="${i}"${i === chapitre ? ' selected' : ''}>${esc(x.titre)}</option>`).join('')}</select></label><div class="recit">${html(c[chapitre].md)}</div>` : '<p>Le récit n’a pas été déposé.</p>';
  } else if (onglet === 'seance') h = `<div class="md"><h2>${esc(String(socle.seance?.titre || '').replace(/\*/g, ''))}</h2>${html(socle.seance?.md)}</div>`;
  else if (onglet === 'monde') h = `<div class="md">${html(socle.monde?.md)}</div>`;
  else if (onglet === 'gens') h = liste(socle.gens?.liste).map(g => `<details><summary>${esc(g.nom)}</summary><div class="md"><p>${esc(g.qui)}<br>${esc(g.statut)}</p>${html(g.on_sait)}</div></details>`).join('');
  else {
    const jets = [...tours.values()].sort((a, b) => b.n - a.n).flatMap(t => liste(t.echanges).flatMap(e => liste(e.jets).filter(j => j.total !== null).map(j => ({j, t}))));
    h = jets.length ? jets.map(({j, t}) => `<details><summary>${j.secret ? 'Jet secret' : esc([j.qui, j.quoi].filter(Boolean).join(', '))}, tour ${t.n}${t.statut === 'annule' ? ' (annulé)' : ''}</summary><div class="md"><p>${esc(direJet(j).replace(/^[^)]*\) /, ''))}<br>${esc(heure(j.lance_le))}</p></div></details>`).join('') : '<p>Aucun dé n’a encore roulé ici.</p>';
  }
  $('carnet').innerHTML = h;
}

function phrase() {
  return `Fais la liaison de « ${socle.meta?.titre || 'la partie'} » entre la page mobile et le dossier jdr. La page est ${socle.meta?.adresse || 'l’artefact du même nom'}. Lis d’abord protocole.md dans ses fichiers et suis-le, sans rien m’afficher de mj/.`;
}
function peindreLiaison() {
  if (!etat) return;
  const attente = joues().length, aVerifier = liste(etat.a_verifier).length, profond = garde.lire('narration') === 'complex';
  $('liaison').innerHTML = `
    <div class="bloc" style="border:0;padding-top:0"><h2>${attente ? `${attente} ${attente > 1 ? 'tours attendent' : 'tour attend'} l’ordinateur` : 'Rien n’attend l’ordinateur'}</h2>
      <p>Tes tours s’enregistrent ici au fur et à mesure. Le téléphone et l’ordinateur voient la même partie dès que la page est ouverte.</p>
      <p>Le dossier jdr de ton Mac a été déposé le ${esc(heure(socle.meta?.depose_le))}. Pour y faire rentrer ce qui s’est joué ici, ou pour déposer ici ce qui s’est joué là-bas, donne cette phrase à Claude sur le Mac.</p>
      <p class="phrase" id="phrase">${esc(phrase())}</p><div class="rang"><button class="fort" data-copier>Copier la phrase</button>${telecharge ? '<button class="sobre" data-exporter>Exporter la partie</button>' : ''}</div></div>
    <div class="bloc"><h2>${coffreMeta ? 'Le MJ a ses secrets' : 'Le MJ joue sans ses secrets'}</h2>
      <p>${coffreMeta ? `Déposés le ${esc(heure(coffreMeta.depose_le))}. La page s’en sert pour mener et ne te les montre pas.` : 'Les vérités de la campagne sont restées sur le Mac. Ici, le MJ ne tranche donc aucun mystère et note ce qu’il invente. La première liaison peut les déposer.'}</p>
      ${aVerifier ? `<p>${aVerifier} ${aVerifier > 1 ? 'inventions sont' : 'invention est'} à vérifier, dans Carnet, page Situation.</p>` : ''}</div>
    <div class="bloc"><h2>La narration</h2><p>Chaque tour compte dans ton usage de Claude. Approfondie prend plus de temps et consomme davantage.</p>
      <div class="deux"><button data-narration="default" aria-pressed="${!profond}">Ordinaire</button><button data-narration="complex" aria-pressed="${profond}">Approfondie</button></div></div>`;
}

function peindre() { peindreTete(); peindreFil(); peindreSaisie(); peindreFiches(); peindreCarnet(); peindreLiaison(); }

/* ---------- Commandes ---------- */

function aller(v) {
  const large = matchMedia('(min-width:1000px)').matches;
  if (large && v === 'jouer') v = 'fiches';
  for (const k of ['jouer', 'fiches', 'carnet', 'liaison']) $('v-' + k).hidden = k !== v;
  for (const b of document.querySelectorAll('nav [data-va]')) b.dataset.va === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
}
function confirmer(b, texte, faire) {
  if (b.dataset.sur) return faire();
  const avant = b.textContent; b.dataset.sur = '1'; b.textContent = texte;
  setTimeout(() => { if (b.isConnected) { delete b.dataset.sur; b.textContent = avant; } }, 4000);
}
let telecharge = null;
async function exporter() {
  const s = await db.collection('tours').get();
  const lignes = s.docs.map(d => JSON.stringify(d.data())).join('\n');
  await telecharge.save({filename: `partie-mobile-${new Date().toLocaleDateString('sv')}.jsonl`, data: lignes + '\n'});
}

document.addEventListener('click', async ev => {
  const b = ev.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.va) aller(d.va);
  else if (d.mot) { const t = $('action'); t.value = d.mot + t.value; t.focus(); t.setSelectionRange(t.value.length, t.value.length); garde.ecrire('brouillon', t.value); ajuster(); }
  else if (d.continuer) continuer(+d.continuer);
  else if (d.annuler) { const n = +d.annuler; confirmer(b, 'Confirmer', () => revenir(n - 1, tours.get(n).action)); }
  else if (d.refaire) { const n = +d.refaire; confirmer(b, 'Confirmer, ce tour sera effacé', () => revenir(n - 1, tours.get(n).action)); }
  else if (d.revenir) { const n = +d.revenir, nb = visibles().filter(t => t.n > n).length; confirmer(b, `Confirmer, ${nb} ${nb > 1 ? 'tours seront effacés' : 'tour sera effacé'}`, () => revenir(n)); }
  else if ('reprendre' in d) { etat = {...copie(etat), main:'page', maj_le: new Date().toISOString()}; peindre(); ecrire('partie/etat', etat).catch(e => { avisHaut = panne(e); peindre(); }); }
  else if (d.perso) toucher(b);
  else if (d.onglet) { onglet = d.onglet; peindreCarnet(); }
  else if (d.narration) { garde.ecrire('narration', d.narration); peindreLiaison(); }
  else if ('copier' in d) { try { await navigator.clipboard.writeText(phrase()); b.textContent = 'Copiée'; } catch { getSelection().selectAllChildren($('phrase')); b.textContent = 'Sélectionnée, copie-la'; } }
  else if ('exporter' in d) { try { await exporter(); } catch { b.textContent = 'Export refusé'; } }
  else if (b.id === 'plus') { limite += 60; suivreTours(); }
});
document.addEventListener('change', e => { if (e.target.id === 'chapitre') { chapitre = +e.target.value; peindreCarnet(); $('v-carnet').scrollTop = 0; } });
$('saisie').addEventListener('submit', e => {
  e.preventDefault();
  if (courant) return courant.ctl?.abort();
  const a = $('action').value.trim();
  if (a && !$('envoyer').disabled) { $('action').blur(); aller('jouer'); commencer(a); }
});
$('action').addEventListener('input', () => { garde.ecrire('brouillon', $('action').value); ajuster(); });
$('action').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('saisie').requestSubmit(); });
matchMedia('(min-width:1000px)').addEventListener('change', () => aller('jouer'));

/* ---------- Démarrage ---------- */

let premier = true, minuterie = null;
function premierAffichage() {
  if (!premier || !socle.reprise || !etat || !stopTours?.recu) return;
  premier = false;
  const d = visibles().at(-1); if (d) versTour(d.n);
}
function suivreTours() {
  stopTours?.();
  stopTours = db.collection('tours').orderBy('n', 'desc').limit(limite).onSnapshot(s => {
    const recus = new Map(s.docs.map(d => { const t = copie(d.data()); return [t.n, t]; }));
    for (const [n, t] of recus) { const local = tours.get(n); if (local?.panne && t.statut === 'en_cours') t.panne = local.panne; }
    if (courant?.tour) recus.set(courant.tour.n, courant.tour);
    tours = recus; stopTours.recu = true;
    peindre(); premierAffichage();
  }, coupure);
  stopTours.recu = false;
}
function coupure(e) { clearTimeout(minuterie); confirme = false; avisHaut = panne(e); if (etat) peindre(); else dire(avisHaut); }
const dire = t => { if (!$('ouverture')) $('tours').innerHTML = `<div class="colonne"><p class="avis">${esc(t)}</p></div>`; $('etat-court').textContent = ''; };

async function demarrer(repris) {
  aller('jouer');
  $('action').value = repris?.brouillon || garde.lire('brouillon') || ''; ajuster();
  if (repris?.onglet && ONGLETS[repris.onglet]) onglet = repris.onglet;
  if (!window.claude?.use) return dire('Ouvre cette page depuis l’app Claude ou claude.ai pour retrouver la partie.');
  claude.use('sample').then(s => { sample = s; claudeCherche = false; peindreSaisie(); peindreFil(); }, () => { claudeCherche = false; peindreFil(); });
  claude.use('downloads').then(d => { telecharge = d; peindreLiaison(); }, () => {});
  db = await claude.use('db').catch(() => null);
  if (!db) return dire('Cette vue n’a pas accès aux données de la partie. Ouvre la page depuis l’app Claude ou claude.ai, connecté à ton compte.');
  minuterie = setTimeout(() => { avisHaut = 'La base tarde à répondre. Ce qui s’affiche peut être en retard.'; if (etat) peindre(); else dire(avisHaut); }, 10000);

  db.collection('socle').onSnapshot(s => {
    if (s.empty) { if (!s.metadata.fromCache) { clearTimeout(minuterie); dire('La partie n’a pas encore été déposée depuis l’ordinateur.'); } return; }
    socle = Object.fromEntries(s.docs.map(d => [d.id, d.data()]));
    if (socle.meta?.titre) $('titre').textContent = socle.meta.titre;
    peindre(); premierAffichage();
  }, coupure);
  db.doc('partie/etat').onSnapshot(s => {
    if (!s.metadata.fromCache) { confirme = true; clearTimeout(minuterie); if (/^La base tarde/.test(avisHaut)) avisHaut = ''; }
    if (!s.exists || courant || ecritureFiche) return;
    etat = copie(s.data()); peindre(); premierAffichage();
  }, coupure);
  db.doc('coffre/meta').onSnapshot(s => { coffreMeta = s.exists ? s.data() : null; peindreLiaison(); }, () => {});
  suivreTours();
}

window.claude?.hot?.snapshot?.(() => ({brouillon: $('action').value, onglet}));
if (window.claude?.hot?.ready) window.claude.hot.ready(demarrer); else demarrer(window.claude?.hot?.data);
}
