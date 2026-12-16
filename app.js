// Nuit au Village : version reliée à Supabase.
// La clé « publishable » est faite pour être publique : la sécurité est assurée
// par les règles de la base (voir supabase/01-base-de-donnees.sql).
(() => {
"use strict";
const SB_URL = "https://bcwwnjtibkrrczvwlkbs.supabase.co";
const SB_KEY = "sb_publishable_jHcuzJdQ102ugMnvo_zOYg_8aLtUcmB";
// Horloge : certains appareils (ex. iPad) n'ont pas exactement la même heure que le serveur.
// On mesure l'écart grâce à l'heure renvoyée par le serveur à chaque échange, pour que le
// minuteur affiche le même temps sur tous les appareils.
let decalage = 0, dMin = -Infinity, dMax = Infinity;  // millisecondes : heure du serveur moins heure de l'appareil
const fetchHorloge = async (...a) => {
  const t0 = Date.now(), r = await fetch(...a), t1 = Date.now(), d = Date.parse(r.headers.get("date") || "");
  if (d) {
    // L'heure du serveur (à la seconde près) encadre l'écart ; chaque échange resserre l'encadrement.
    let lo = Math.max(dMin, d - t1), hi = Math.min(dMax, d + 1000 - t0);
    if (lo > hi) { lo = d - t1; hi = d + 1000 - t0; }  // l'heure de l'appareil a changé : on repart de zéro
    dMin = lo; dMax = hi; decalage = (lo + hi) / 2;
  }
  return r;
};
// Lit une date du serveur de façon fiable sur tous les navigateurs (Safari compris).
const lireDate = t => Date.parse(String(t).replace(" ", "T").replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d\d)$/, "$1:00"));
const sb = supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true }, global: { fetch: fetchHorloge } });

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ini = n => String(n || "?").slice(0, 2).toUpperCase();
const cols = ["#e7a977", "#9fc7a8", "#c9a7e0", "#e8d27a", "#8fb8de", "#e59a9a", "#b4d68a", "#d9b38c"];
const coul = id => cols[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % cols.length];
const fmt = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------- état
let uid = null;
let salonId = localStorage.getItem("lg-salon");
let salon = null, joueurs = [], votes = [], hist = [];
const urls = {};                // chemin photo -> adresse temporaire
let canal = null, phaseVue = null, finSignale = false, rTab = null, enRegles = false;

const moi = () => joueurs.find(j => j.user_id === uid) || null;
const estMJ = () => !!salon && salon.mj_id === uid;
const J = id => joueurs.find(j => j.id === id) || { id, pseudo: "?", vivant: false };
const actifs = () => joueurs.filter(j => !j.expulse);

// ---------------------------------------------------------------- outils d'affichage
function dlg(t, x, btns, sans) {
  $("dT").textContent = t; $("dX").textContent = x; $("dB").innerHTML = "";
  (sans ? btns : btns.concat([["Annuler", null]])).forEach(([l, f, k], i) => {
    const b = document.createElement("button"); b.textContent = l; b.className = k || (i === 0 && f ? "main" : "soft");
    b.onclick = () => { $("dlg").classList.remove("on"); f && f(); }; $("dB").append(b);
  });
  $("dlg").classList.add("on"); $("dB").firstChild.focus();
}
const info = (t, x) => dlg(t, x, [["D'accord", null, "main"]], true);
document.addEventListener("keydown", e => { if (e.key === "Escape") $("dlg").classList.remove("on"); });

// Appelle une action du serveur, affiche l'erreur en clair, puis recharge.
async function act(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) { info("Action impossible", error.message || "Erreur inconnue."); await charger(); return null; }
  await charger(); return data ?? true;
}

function bandeau(t) { const b = $("bandeau"); b.textContent = t || ""; b.hidden = !t; }

const av = p => {
  const u = p.photo && urls[p.photo];
  return u ? `<span class="av" style="background:center/cover url('${u}')"></span>` : `<span class="av" style="background:${coul(p.id)}">${esc(ini(p.pseudo))}</span>`;
};
const mini = (p, auto, neu) => {
  const u = p.photo && urls[p.photo], c = `mini ${auto ? "auto" : ""} ${neu ? "neu" : ""}`;
  return u ? `<span class="${c}" title="${esc(p.pseudo)}" style="background-image:url('${u}')"></span>` : `<span class="${c}" title="${esc(p.pseudo)}" style="background:${coul(p.id)}">${esc(ini(p.pseudo))}</span>`;
};
const vus = new Set();
// Photos (ou pastilles noires en vote anonyme) des votants sous leur cible, par ordre d'arrivée.
function chips(cible, liste, anonN) {
  if (anonN !== undefined) {
    return (anonN ? `<span class="nbv">${anonN}</span>` : "") + `<div class="chips">${'<span class="dot" title="Vote anonyme"></span>'.repeat(anonN || 0)}</div>`;
  }
  const v = liste.filter(x => x.cible === cible);
  return (v.length ? `<span class="nbv">${v.length}</span>` : "") + `<div class="chips">${v.map(x => {
    const k = cible + ":" + x.votant + ":" + (x.le || ""); const neu = !vus.has(k); vus.add(k); return mini(J(x.votant), x.auto, neu);
  }).join("")}</div>`;
}
function setH(el, html, rev) {
  if (el._h === html) return; el._h = html; el.innerHTML = html;
  if (rev) { const c = el.classList.contains("jres") ? el : el.querySelector(".jres"); if (c) { c.classList.remove("revele"); void c.offsetWidth; c.classList.add("revele"); } }
}
const voile = t => { const v = $("voile"); v.textContent = t; v.style.background = t.startsWith("La nuit") ? "radial-gradient(circle,#141a3ccc,#05061aee)" : "radial-gradient(circle,#ffe9a8cc,#f0a35eee)"; v.classList.remove("go"); void v.offsetWidth; v.classList.add("go"); };
let tBasc = null;
function bascule(jour) {
  const v = document.querySelector("#sky .vil"), f = document.querySelector("#sky .foret"), e = jour ? v : f, s = jour ? f : v;
  clearTimeout(tBasc); [v, f].forEach(x => x.classList.remove("entre", "sort")); void e.offsetWidth; e.classList.add("entre"); s.classList.add("sort");
  tBasc = setTimeout(() => [v, f].forEach(x => x.classList.remove("entre", "sort")), 2300);
}

// ---------------------------------------------------------------- données
async function photosManquantes() {
  const paths = [...new Set(joueurs.map(j => j.photo).filter(p => p && !urls[p]))];
  if (!paths.length) return;
  const { data } = await sb.storage.from("photos").createSignedUrls(paths, 6 * 3600);
  (data || []).forEach(d => { if (d.signedUrl) urls[d.path] = d.signedUrl; });
}

let chargeEnCours = null, rechargerApres = false;
async function charger() {
  if (!salonId) { salon = null; render(); return; }
  if (chargeEnCours) { rechargerApres = true; return chargeEnCours; }
  chargeEnCours = (async () => {
    // On note de quel salon il s'agit : si l'appareil a changé de salon pendant le chargement
    // (quitter puis créer une nouvelle partie), les anciennes réponses sont ignorées.
    const id = salonId;
    const [s, j, v] = await Promise.all([
      sb.from("salons").select("*").eq("id", id).maybeSingle(),
      sb.from("joueurs").select("*").eq("salon_id", id).order("cree_le"),
      sb.from("votes").select("*").eq("salon_id", id).order("vote_le"),
    ]);
    if (id !== salonId) { rechargerApres = !!salonId; return; }
    if (s.error || j.error || v.error) { bandeau("Connexion difficile : nouvel essai dans quelques secondes…"); return; }
    bandeau("");
    if (!s.data) { quitterLocal(); return; }
    salon = s.data; joueurs = j.data || []; votes = v.data || [];
    if (estMJ()) { const h = await sb.from("historique").select("texte").eq("salon_id", id).order("id"); if (id !== salonId) return; hist = (h.data || []).map(x => x.texte); } else hist = [];
    await photosManquantes();
    if (id !== salonId) return;
    if (salon.etat === "ferme") {
      const mj = estMJ(); quitterLocal();
      if (!mj) info("Salon fermé", "Le maître du jeu a fermé le salon. Merci d'avoir joué !");
      return;
    }
    render();
  })();
  try { await chargeEnCours; } finally { chargeEnCours = null; if (rechargerApres) { rechargerApres = false; charger(); } }
}

let tPlan = null;
const planifier = () => { clearTimeout(tPlan); tPlan = setTimeout(charger, 120); };

function ecouter() {
  if (canal) { sb.removeChannel(canal); canal = null; }
  if (!salonId) return;
  const f = { schema: "public" };
  canal = sb.channel("salon-" + salonId)
    .on("postgres_changes", { ...f, event: "*", table: "salons", filter: "id=eq." + salonId }, planifier)
    .on("postgres_changes", { ...f, event: "*", table: "joueurs", filter: "salon_id=eq." + salonId }, planifier)
    .on("postgres_changes", { ...f, event: "*", table: "votes", filter: "salon_id=eq." + salonId }, planifier)
    .on("postgres_changes", { ...f, event: "*", table: "historique", filter: "salon_id=eq." + salonId }, planifier)
    .subscribe(st => { if (st === "SUBSCRIBED") charger(); });
}

async function entrerSalon(id) {
  salonId = id; localStorage.setItem("lg-salon", id); phaseVue = null;
  salon = null; joueurs = []; votes = []; hist = [];  // on efface tout de suite l'ancien salon
  ecouter(); await charger();
  if (!salon || salon.id !== id) await charger();  // un ancien chargement était encore en cours
}
function quitterLocal() {
  localStorage.removeItem("lg-salon"); salonId = null; salon = null; joueurs = []; votes = []; hist = [];
  if (canal) { sb.removeChannel(canal); canal = null; }
  location.hash = "accueil"; render();
}

// ---------------------------------------------------------------- navigation
function vueAuto() {
  if (!salon) return null;
  const m = moi();
  if (salon.etat === "attente") return "attente";
  if (salon.etat === "fini") return "fin";
  if (estMJ()) return "mj";
  return m ? "joueur" : "attente";
}
function nav() {
  let h = location.hash.slice(1) || "accueil";
  const auto = vueAuto();
  if (auto) { enRegles = h === "regles"; if (!enRegles && h !== auto) { history.replaceState(null, "", "#" + auto); h = auto; } }
  else if (!["accueil", "regles", "creer", "rejoindre"].includes(h)) h = "accueil";
  const liens = auto ? [[auto, auto === "mj" ? "Ma partie (MJ)" : auto === "attente" ? "Salle d'attente" : auto === "fin" ? "Fin" : "Ma partie"], ["regles", "Règles"]]
                     : [["accueil", "Accueil"], ["regles", "Règles"], ["creer", "Créer"], ["rejoindre", "Rejoindre"]];
  $("nav").innerHTML = liens.map(([k, l]) => `<a href="#${k}" ${k === h ? 'aria-current="page"' : ""}>${l}</a>`).join("");
  $("rRetour").hidden = !auto;
  const avant = document.querySelector("section.on")?.dataset.v;
  document.querySelectorAll("section[data-v]").forEach(s => s.classList.toggle("on", s.dataset.v === h));
  if (avant !== h) {
    if (h === "mj") { const r = salon?.minuteur_reste; wSet("wMin", wv($("wMin")) || (r ? Math.floor(r / 60) : 1)); wSet("wSec", wv($("wSec"))); }
    window.scrollTo(0, 0);
    document.querySelectorAll("section.on .card, section.on .hero > *").forEach((e, i) => { e.classList.remove("ent"); void e.offsetWidth; e.style.animationDelay = Math.min(i * 45, 600) + "ms"; e.classList.add("ent"); });
  }
  return h;
}
addEventListener("hashchange", render);
$("retourPartie").onclick = () => { location.hash = vueAuto() || "accueil"; };

// ---------------------------------------------------------------- minuteur
function resteMinuteur() {
  if (!salon) return 0;
  if (salon.minuteur_fin) return Math.max(0, Math.ceil((lireDate(salon.minuteur_fin) - (Date.now() + decalage)) / 1000));
  return salon.minuteur_reste || 0;
}
function majMinuteur() {
  if (!salon) return;
  const tourne = !!salon.minuteur_fin, reste = resteMinuteur(), fini = tourne && reste === 0;
  if (fini && !finSignale) { finSignale = true; try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch {} }
  if (!fini) finSignale = false;
  const actif = tourne || reste > 0;
  // vue MJ
  $("wheels").style.display = actif ? "none" : ""; $("mCount").style.display = actif ? "" : "none";
  $("mCount").textContent = fmt(reste); $("mCount").classList.toggle("zero", fini);
  $("mGo").style.display = tourne && !fini ? "none" : ""; $("mStop").style.display = tourne && !fini ? "" : "none";
  $("mGo").textContent = !tourne && reste > 0 ? "Reprendre" : "Démarrer";
  $("mTimer").textContent = actif ? fmt(reste) : ""; $("mTimer").classList.toggle("zero", fini);
  // vue joueur
  const voit = actif && salon.minuteur_visible;
  $("jTimeCard").hidden = !voit;
  if (voit) { $("jCount").textContent = fmt(reste); $("jCount").classList.toggle("zero", fini); $("jTimeEtat").textContent = fini ? "Temps écoulé !" : tourne ? "" : "En pause"; }
}
setInterval(majMinuteur, 500);

// ---------------------------------------------------------------- affichage principal
function render() {
  $("charge").hidden = true;
  const vue = nav();
  const rt = rTab || (estMJ() || !salon ? (salon ? "mj" : "joueur") : "joueur");
  $("rMJ").style.display = rt === "mj" ? "" : "none"; $("rJ").style.display = rt === "mj" ? "none" : "";
  $("tMJ").className = rt === "mj" ? "main" : "soft"; $("tJ").className = rt === "mj" ? "soft" : "main";
  const sk = $("sky"), enJeu = salon && (vue === "joueur" || vue === "mj");
  if (!salon) { sk.classList.remove("on"); document.body.classList.remove("sky"); return; }

  const m = moi(), mj = estMJ(), anon = salon.vote_anonyme;
  const mjNom = esc(salon.mj_pseudo);
  const mjc = `<div class="p mjc"><span class="av">${esc(ini(salon.mj_pseudo))}</span><div><div class="nm">${mjNom}</div><div class="st">Maître du jeu · ne joue pas</div></div><span class="mjt">MJ</span></div>`;

  // jour / nuit
  if (phaseVue && phaseVue !== salon.phase && salon.etat === "en_cours") { voile(salon.phase === "nuit" ? "La nuit tombe…" : "Le jour se lève…"); if (sk.classList.contains("on")) bascule(salon.phase === "jour"); }
  phaseVue = salon.phase;
  sk.classList.toggle("on", !!enJeu); sk.classList.toggle("day", salon.phase === "jour"); document.body.classList.toggle("sky", !!enJeu);
  const titre = (salon.phase === "nuit" ? "Nuit " : "Jour ") + salon.jour;
  for (const [box, t] of [["jPhase", "jTitre"], ["mPhase", "mTitre"]]) { $(box).className = "phase " + (salon.phase === "nuit" ? "night" : "day"); $(t).textContent = titre; }

  // ---------- salle d'attente
  const modeTxt = (anon ? "Vote anonyme" : "Votes visibles en direct") + (salon.vote_modifiable ? " · changement de vote autorisé" : " · changement de vote interdit");
  $("aNom").textContent = salon.nom; $("aCode").textContent = salon.code; $("aReg").textContent = modeTxt;
  $("moi").innerHTML = mj ? `<div class="p mjc" style="margin:10px 0 0"><span class="av">${esc(ini(salon.mj_pseudo))}</span><div><div class="nm">${mjNom}</div><div class="st">Vous êtes le maître du jeu</div></div><span class="mjt">MJ</span></div>`
    : m ? `<div class="p" style="margin-top:10px">${av(m)}<div><div class="nm">${esc(m.pseudo)}</div><div class="st ${m.pret ? "ok" : "ko"}">${m.pret ? "Prêt" : "Pas prêt"}</div></div></div>` : "";
  $("pret").style.display = mj || !m || m.expulse ? "none" : ""; $("pret").textContent = m && m.pret ? "Je ne suis plus prêt" : "Je suis prêt";
  $("cmdMJ").style.display = mj ? "" : "none";
  const act_ = actifs(), att = act_.filter(p => !p.pret).length;
  $("lancer").disabled = att > 0 || !act_.length;
  $("lancerInfo").textContent = !act_.length ? "En attente des joueurs : partagez le code secret." : att ? `En attente de ${att} joueur${att > 1 ? "s" : ""} pas encore prêt${att > 1 ? "s" : ""}.` : "Tout le monde est prêt !";
  $("nbP").textContent = act_.length; $("nbPret").textContent = act_.filter(p => p.pret).length + " prêts sur " + act_.length;
  $("aMJ").innerHTML = mjc; $("jMJ").innerHTML = mjc;
  $("lAtt").innerHTML = act_.map(p => { const c = `${av(p)}<div><div class="nm">${esc(p.pseudo)}</div><div class="st ${p.pret ? "ok" : "ko"}">${p.pret ? "Prêt" : "Pas prêt"}</div></div>`;
    return mj ? `<li><button class="p" data-exp="${p.id}">${c}</button></li>` : `<li class="p">${c}</li>`; }).join("");
  $("aExclu").innerHTML = m && m.expulse ? `<div class="card" style="margin-top:20px;border-color:var(--acc)"><p>${m.parti ? "Vous avez quitté le salon." : "Le maître du jeu vous a retiré du salon."} La partie n'a pas commencé : vous pouvez revenir.</p><button class="main" id="revenir">Revenir dans le salon</button> <button class="soft" id="oublier">Quitter définitivement</button></div>` : "";

  // ---------- vue joueur
  const li = p => `${av(p)}<div><div class="nm">${esc(p.pseudo)}</div><div class="st">${p.vivant ? "Vivant" : "Éliminé"}</div></div>${salon.maire_id === p.id ? '<span class="cap">Maire</span>' : ""}`;
  const liste = votes.map(v => ({ votant: v.votant_id, cible: v.cible_id, auto: v.auto, le: v.vote_le }));
  const comptes = salon.compte_votes || {};
  const sousCible = p => anon ? chips(p.id, null, comptes[p.id] || 0) : chips(p.id, liste);
  const aVote = p => !anon && votes.some(v => v.votant_id === p.id) ? '<span class="avote">A voté</span>' : "";
  let actTxt;
  if (m && m.expulse) actTxt = "Vous ne participez plus à cette partie.";
  else if (m && !m.vivant) actTxt = "Vous êtes éliminé : vous restez avec le village, sans voter.";
  else if (salon.vote_type) actTxt = salon.vote_type === "maire" ? "Élisez votre maire." : "Votez contre le joueur que vous soupçonnez.";
  else actTxt = salon.phase === "nuit" ? "Fermez les yeux et écoutez le maître du jeu." : "Discutez avec le village.";
  $("jAct").textContent = actTxt;
  $("jExclu").innerHTML = m && m.expulse ? `<div class="card" style="margin-top:20px;border-color:var(--acc)"><p>${m.parti ? "Vous avez quitté la partie." : "Le maître du jeu vous a retiré de la partie."} Vous pourrez revenir quand une nouvelle partie commencera.</p><button class="soft" id="oublier">Quitter définitivement</button></div>` : "";
  const peutVoter = !!(salon.vote_type && m && m.vivant && !m.expulse);
  $("jVoteT").textContent = salon.vote_type ? (salon.vote_type === "maire" ? "Élection du maire" : "Vote du village") : "Village";
  $("jVoteCard").classList.toggle("open", !!salon.vote_type);
  let infoV = "", vh = "";
  if (salon.vote_type && m && !m.expulse) {
    const mien = votes.find(v => v.votant_id === m.id)?.cible_id;
    const bloque = mien && !salon.vote_modifiable;
    infoV = peutVoter ? `<p class="hint">${bloque ? "" : "Touchez le joueur de votre choix. "}${esc(modeTxt)}</p>` : `<p class="aide">Vous êtes éliminé : vous suivez le vote mais vous ne pouvez plus voter.</p>`;
    $("jList").innerHTML = act_.map(p => {
      const sous = aVote(p) + (p.vivant ? sousCible(p) : "");
      if (p.vivant && peutVoter && bloque) return `<li class="p ${salon.maire_id === p.id ? "maire" : ""} ${mien === p.id ? "choisi" : ""}">${li(p)}${mien === p.id ? '<span class="avote" style="background:var(--acc);left:auto;right:-6px">Votre vote</span>' : ""}${sous}</li>`;
      if (p.vivant && peutVoter) return `<li><button class="p ${salon.maire_id === p.id ? "maire" : ""}" data-vote="${p.id}" aria-pressed="${mien === p.id}">${li(p)}${sous}</button></li>`;
      return `<li class="p ${p.vivant ? "" : "dead"} ${salon.maire_id === p.id ? "maire" : ""}">${li(p)}${sous}</li>`;
    }).join("");
    if (peutVoter && mien) vh += `<p style="margin-top:14px"><span class="tag">Vote enregistré : ${esc(J(mien).pseudo)}</span></p>`;
    const nb = Object.values(comptes).reduce((a, b) => a + b, 0);
    vh += `<p class="hint" style="margin-top:12px">${nb} vote(s) sur ${act_.filter(p => p.vivant).length}. ${anon ? "Vote anonyme : une pastille noire par voix, sans savoir qui a voté." : "Les photos des votants s'affichent sous leur cible."}</p>`;
  } else {
    $("jList").innerHTML = act_.map(p => `<li class="p ${p.vivant ? "" : "dead"} ${salon.maire_id === p.id ? "maire" : ""}">${li(p)}</li>`).join("");
  }
  $("jVoteInfo").innerHTML = infoV; $("jVote").innerHTML = vh;

  // résultat du dernier vote
  const D = salon.dernier_resultat;
  let resHTML = "";
  if (D) {
    const big = p => { const u = p.photo && urls[p.photo]; return u ? `<span class="rbig" style="background-image:url('${u}')"></span>` : `<span class="rbig" style="background:${coul(p.id)}">${esc(ini(p.pseudo))}</span>`; };
    const g = D.gagnants || [], max = D.voix_max || 0, cpt = D.comptes || {};
    const res = (D.votes || []).map(v => ({ votant: v.votant, cible: v.cible, auto: v.auto, le: "r" }));
    resHTML = `<p class="rlab">${D.type === "maire" ? "Élection du maire" : "Vote du village"} · résultat</p>`
      + (!max ? '<p class="rname">Aucune voix</p>' : `<div class="rtops">${g.map(id => `<div class="rtop">${big(J(id))}<div><div class="rname">${esc(J(id).pseudo)}</div><div class="rvx">${max} voix</div></div></div>`).join(g.length > 1 ? '<span class="rvs">égalité</span>' : "")}</div>`)
      + (D.suite ? `<p class="rsuite">${esc(D.suite.replace(/^Égalité : /, "").replace(/^./, c => c.toUpperCase()))}</p>` : "")
      + `<p class="rlab" style="margin:24px 0 10px">${D.anonyme ? "Nombre de voix (vote anonyme)" : "Qui a voté pour qui"}</p><ul class="players" style="text-align:start">${act_.map(p => `<li class="p ${p.vivant ? "" : "dead"} ${salon.maire_id === p.id ? "maire" : ""} ${g.includes(p.id) ? "choisi" : ""}">${li(p)}${D.anonyme ? chips(p.id, null, cpt[p.id] || 0) : chips(p.id, res)}</li>`).join("")}</ul>`
      + (!D.anonyme && res.some(r => r.auto) ? '<p class="hint rnote">Contour jaune : n\'a pas voté à temps, vote automatique pour soi-même.</p>' : "");
  }
  $("jRes").hidden = !D || !!salon.vote_type;
  if (D && !salon.vote_type) setH($("jRes"), resHTML, true);

  // ---------- vue MJ
  $("mPh").setAttribute("aria-checked", salon.phase === "nuit");
  $("mPhEtat").textContent = salon.phase === "nuit" ? "C'est la nuit" : "C'est le jour";
  $("mPhAct").textContent = salon.phase === "nuit" ? "Touchez pour faire lever le soleil" : "Touchez pour faire tomber la nuit";
  $("mTVis").setAttribute("aria-checked", salon.minuteur_visible);
  $("mTVisE").innerHTML = salon.minuteur_visible ? '<strong class="st ok">Oui</strong> : le temps s\'affiche en grand chez les joueurs.' : '<strong class="st ko">Non</strong> : seul le MJ voit le minuteur.';
  $("mAnon").setAttribute("aria-checked", anon);
  $("mAnonE").innerHTML = anon ? '<strong class="st ok">Oui</strong> : une pastille noire par voix, on voit le nombre de votes mais pas qui a voté.' : '<strong class="st ko">Non</strong>';
  $("mModif").setAttribute("aria-checked", salon.vote_modifiable);
  $("mModifE").innerHTML = salon.vote_modifiable ? '<strong class="st ok">Oui</strong> : un joueur peut changer d\'avis tant que le vote est ouvert.' : '<strong class="st ko">Non</strong> : le premier vote est définitif.';
  $("mOuv").disabled = !!salon.vote_type; $("mClo").disabled = !salon.vote_type; $("mType").disabled = !!salon.vote_type;
  const nbV = votes.length;
  setH($("mRes"), salon.vote_type ? `<p><span class="tag">Vote ouvert</span> ${nbV} / ${act_.filter(p => p.vivant).length} votants</p><span class="hint">Les photos des votants s'affichent sous leur cible dans la liste des joueurs.</span>` : (D ? `<div class="jres" style="margin-top:8px">${resHTML}</div>` : ""), !salon.vote_type && !!D);
  const listeMJ = votes.map(v => ({ votant: v.votant_id, cible: v.cible_id, auto: v.auto, le: v.vote_le }));
  $("mList").innerHTML = act_.map(p => `<li><button class="p ${p.vivant ? "" : "dead"} ${salon.maire_id === p.id ? "maire" : ""}" data-mj="${p.id}">${li(p)}${salon.vote_type ? (votes.some(v => v.votant_id === p.id) ? '<span class="avote">A voté</span>' : "") + chips(p.id, listeMJ) : ""}</button></li>`).join("");
  const h = hist.map(t => `<li>${esc(t)}</li>`).join("");
  $("mHist").innerHTML = h || '<li class="hint">Rien pour l\'instant.</li>';
  $("fHist").innerHTML = h; $("fHist").hidden = !mj;
  $("rejouer").style.display = mj ? "" : "none";
  $("fAttente").hidden = mj;
  $("fQuit").textContent = mj ? "Fermer le salon" : "Quitter le salon";
  majMinuteur();
}

// ---------------------------------------------------------------- actions des boutons
document.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || !salon) return;
  if (b.dataset.vote !== undefined) {
    const c = J(b.dataset.vote);
    if (!salon.vote_modifiable) dlg(`Êtes-vous sûr de vouloir voter pour ${c.pseudo} ?`, "Attention : ce vote ne pourra pas être modifié.", [["Oui", () => act("voter", { p_salon: salonId, p_cible: c.id }), "main"], ["Non", null, "soft"]], true);
    else act("voter", { p_salon: salonId, p_cible: c.id });
  }
  if (b.id === "revenir") { const m = moi(); act("rejoindre_salon", { p_code: salon.code, p_pseudo: m.pseudo, p_photo: m.photo }); }
  if (b.id === "oublier") dlg("Quitter définitivement ce salon ?", "Cet appareil oubliera ce salon. Vous pourrez revenir plus tard avec le code secret, si les règles le permettent.", [["Quitter", quitterLocal]]);
  if (b.dataset.exp !== undefined) { const p = J(b.dataset.exp); dlg(p.pseudo, "Expulser ce joueur du salon ? Les autres continuent normalement. La partie n'a pas commencé : il pourra revenir avec le code secret.", [["Expulser", () => act("action_joueur", { p_salon: salonId, p_joueur: p.id, p_action: "expulser" })]]); }
  if (b.dataset.mj !== undefined) {
    const p = J(b.dataset.mj), a = x => () => act("action_joueur", { p_salon: salonId, p_joueur: p.id, p_action: x });
    dlg(p.pseudo, "Que voulez-vous faire ? Cette action sera visible par tous.", [
      [p.vivant ? "Marquer éliminé" : "Ressusciter", a(p.vivant ? "eliminer" : "ressusciter"), p.vivant ? "main" : "vert"],
      ["Expulser de la partie", a("expulser")],
      ...(p.vivant && salon.maire_id !== p.id ? [["Désigner maire", a("maire")]] : [])]);
  }
});
$("pret").onclick = () => { const m = moi(); if (m) act("changer_pret", { p_salon: salonId, p_pret: !m.pret }); };
$("copier").onclick = async () => {
  const lien = location.origin + location.pathname + "?code=" + encodeURIComponent(salon.code);
  try { if (navigator.share) { await navigator.share({ title: "Nuit au Village", text: `Rejoins la partie « ${salon.nom} » avec le code ${salon.code}`, url: lien }); $("copOk").textContent = ""; return; } } catch (er) { if (er && er.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(lien); $("copOk").textContent = "Lien copié"; } catch { $("copOk").textContent = lien; }
};
$("lancer").onclick = () => dlg("Lancer la partie ?", "Les entrées seront verrouillées : plus personne ne pourra rejoindre.", [["Lancer", () => act("lancer_partie", { p_salon: salonId })]]);
$("mPh").onclick = () => act("changer_phase", { p_salon: salonId });
$("mTVis").onclick = () => act("changer_reglages", { p_salon: salonId, p_minuteur_visible: !salon.minuteur_visible });
$("mAnon").onclick = () => act("changer_reglages", { p_salon: salonId, p_anonyme: !salon.vote_anonyme });
$("mModif").onclick = () => act("changer_reglages", { p_salon: salonId, p_modifiable: !salon.vote_modifiable });
$("mOuv").onclick = () => act("ouvrir_vote", { p_salon: salonId, p_type: $("mType").value });
$("mClo").onclick = () => dlg("Clôturer le vote ?", "Les joueurs qui n'ont pas encore voté voteront automatiquement pour eux-mêmes.", [["Clôturer", () => act("cloturer_vote", { p_salon: salonId })]]);
$("mGo").onclick = () => {
  const reprise = !salon.minuteur_fin && salon.minuteur_reste > 0;
  const s = wv($("wMin")) * 60 + wv($("wSec"));
  if (!reprise && s <= 0) { $("mTErr").textContent = "Réglez d'abord un temps en faisant tourner les roues."; return; }
  $("mTErr").textContent = ""; act("minuteur", { p_salon: salonId, p_action: "demarrer", p_secondes: reprise ? null : s });
};
$("mStop").onclick = () => act("minuteur", { p_salon: salonId, p_action: "pause" });
$("mRaz").onclick = () => act("minuteur", { p_salon: salonId, p_action: "zero" });
$("mFin").onclick = () => dlg("Terminer la partie ?", "Tous les joueurs verront l'écran de fin.", [["Terminer", () => act("terminer_partie", { p_salon: salonId })]]);
$("mRelance").onclick = () => dlg("Êtes-vous sûr de vouloir relancer la partie ?", "Une nouvelle partie commence tout de suite avec les mêmes joueurs : tout le monde revit, le maire, les votes, le minuteur et l'historique sont remis à zéro.", [["Oui, relancer", () => act("nouvelle_partie", { p_salon: salonId, p_attente: false }), "main"], ["Non", null, "soft"]], true);
$("rejouer").onclick = () => dlg("Êtes-vous sûr de vouloir relancer la partie ?", "Tout le monde retourne en salle d'attente avec les mêmes joueurs. Le maire, les votes et l'historique seront remis à zéro.", [["Oui, rejouer", () => act("nouvelle_partie", { p_salon: salonId, p_attente: true }), "main"], ["Non", null, "soft"]], true);
const quitter = () => dlg("Êtes-vous sûr de vouloir quitter la partie ?", estMJ() ? "Vous êtes le MJ : si vous quittez, la partie s'arrête pour tous les joueurs et le salon est fermé." : "Vous sortirez du salon. Les autres joueurs continuent sans vous.",
  [["Oui, quitter", async () => { await sb.rpc("quitter_salon", { p_salon: salonId }); quitterLocal(); }, "main"], ["Non", null, "soft"]], true);
$("mQuit").onclick = quitter; $("aQuit").onclick = quitter; $("jQuit").onclick = quitter; $("fQuit").onclick = quitter;
$("mBas").onclick = () => { const o = $("mHist"); o.scrollTo({ top: o.scrollHeight, behavior: "smooth" }); };
$("tMJ").onclick = () => { rTab = "mj"; render(); }; $("tJ").onclick = () => { rTab = "joueur"; render(); };
$("lienRegles").onclick = () => { rTab = null; };

// ---------------------------------------------------------------- roues du minuteur
const fill = (el, n) => { el.innerHTML = '<div class="pad"></div>' + Array.from({ length: n }, (_, i) => `<div>${String(i).padStart(2, "0")}</div>`).join("") + '<div class="pad"></div>'; };
fill($("wMin"), 1000); fill($("wSec"), 60);
const wv = el => el.dataset.v !== undefined ? +el.dataset.v : Math.round(el.scrollTop / 44);
const wMax = { wMin: 999, wSec: 59 };
const wSet = (id, v) => { const el = $(id); v = Math.max(0, Math.min(wMax[id], v)); el.dataset.v = v; el.scrollTo({ top: v * 44, behavior: "smooth" }); el.querySelectorAll("div").forEach((d, i) => d.classList.toggle("sel", i - 1 === v)); };
["wMin", "wSec"].forEach(id => {
  const el = $(id); let lock = 0, t = null;
  el.addEventListener("keydown", e => { const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0; if (d) { e.preventDefault(); wSet(id, wv(el) + d); } });
  el.addEventListener("wheel", e => { e.preventDefault(); const n = Date.now(); if (n - lock < 90) return; lock = n; wSet(id, wv(el) + Math.sign(e.deltaY)); }, { passive: false });
  el.addEventListener("click", e => { const d = e.target.closest(".wheel div:not(.pad)"); if (d) wSet(id, [...el.children].indexOf(d) - 1); });
  el.addEventListener("scroll", () => { clearTimeout(t); t = setTimeout(() => { const v = Math.round(el.scrollTop / 44); if (+el.dataset.v !== v) wSet(id, v); }, 120); });
});
document.addEventListener("click", e => { const b = e.target.closest(".wb"); if (b) wSet(b.dataset.w, wv($(b.dataset.w)) + +b.dataset.d); });
wSet("wMin", 1); wSet("wSec", 0);

// ---------------------------------------------------------------- créer / rejoindre
$("fCreer").onsubmit = async e => {
  e.preventDefault();
  try { await assurerSession(); } catch (x) { return info("Création impossible", x.message); }
  const { data, error } = await sb.rpc("creer_salon", { p_nom: $("cNom").value, p_pseudo: $("cPseudo").value });
  if (error) return info("Création impossible", error.message);
  await entrerSalon(data[0].salon_id); location.hash = "attente";
};

let photo = null, flux = null;
const setPhoto = u => { photo = u; const pv = $("rPrev"); pv.textContent = ""; pv.style.background = `center/cover url(${u})`; $("rErr").textContent = ""; };
const carre = (src, w, h, miroir) => { const s = Math.min(w, h), c = document.createElement("canvas"); c.width = c.height = 320; const x = c.getContext("2d"); if (miroir) { x.translate(320, 0); x.scale(-1, 1); } x.drawImage(src, (w - s) / 2, (h - s) / 2, s, s, 0, 0, 320, 320); return c.toDataURL("image/jpeg", .82); };
const stopCam = () => { flux && flux.getTracks().forEach(t => t.stop()); flux = null; $("camBox").style.display = "none"; };
$("rCam").onclick = async () => {
  try { flux = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false }); $("camV").srcObject = flux; $("camBox").style.display = "block"; }
  catch { $("rErr").textContent = "La caméra n'a pas pu s'ouvrir (accès refusé ou bloqué). Vous pouvez choisir une image juste en dessous."; $("camAlt").open = true; }
};
$("camShot").onclick = () => { const v = $("camV"); if (!v.videoWidth) return; setPhoto(carre(v, v.videoWidth, v.videoHeight, true)); stopCam(); };
$("camStop").onclick = stopCam;
$("rPhoto").onchange = () => {
  const f = $("rPhoto").files[0]; if (!f) return;
  const img = new Image(); img.onload = () => { setPhoto(carre(img, img.naturalWidth, img.naturalHeight, false)); URL.revokeObjectURL(img.src); };
  img.onerror = () => { $("rErr").textContent = "Cette image ne peut pas être lue. Essayez une photo JPEG ou PNG."; };
  img.src = URL.createObjectURL(f);
};
$("fRej").onsubmit = async e => {
  e.preventDefault();
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    try { await assurerSession(); } catch (x) { $("rErr").textContent = x.message; return; }
    let chemin = "";
    if (photo) {
      const blob = await (await fetch(photo)).blob();
      chemin = `${uid}/photo-${Date.now()}.jpg`;
      const up = await sb.storage.from("photos").upload(chemin, blob, { contentType: "image/jpeg" });
      if (up.error) { console.warn(up.error); $("rErr").textContent = "La photo n'a pas pu être envoyée. Rechargez la page puis réessayez."; return; }
    }
    const { data, error } = await sb.rpc("rejoindre_salon", { p_code: $("rCode").value, p_pseudo: $("rPseudo").value, p_photo: chemin });
    if (error) { $("rErr").textContent = error.message; return; }
    stopCam();
    const r = await sb.from("joueurs").select("salon_id").eq("id", data).single();
    await entrerSalon(r.data.salon_id); location.hash = "attente";
  } finally { if (btn) btn.disabled = false; }
};

// ---------------------------------------------------------------- démarrage
// Vérifie que l'appareil a toujours son identité invitée (elle peut expirer ou se perdre quand
// le téléphone reste longtemps en veille) ; sinon il en reprend une avant d'envoyer quoi que ce soit.
async function assurerSession() {
  let { data: { session } } = await sb.auth.getSession();
  if (session && session.expires_at * 1000 < Date.now() + 60000) session = (await sb.auth.refreshSession()).data.session;
  if (!session) {
    const r = await sb.auth.signInAnonymously();
    if (r.error) throw new Error("Connexion impossible. Vérifiez votre connexion Internet puis réessayez.");
    session = r.data.session;
  }
  uid = session.user.id;
  return session;
}

async function demarrer() {
  sb.auth.onAuthStateChange((_e, s) => { if (s) uid = s.user.id; });
  try { await assurerSession(); }
  catch (e) { $("charge").textContent = "Impossible de se connecter. Vérifiez votre connexion Internet puis rechargez la page."; return; }
  const code = new URLSearchParams(location.search).get("code");
  if (code) { $("rCode").value = code.toUpperCase(); history.replaceState(null, "", location.pathname + "#rejoindre"); }
  if (salonId) { ecouter(); await charger(); } else render();
  // Lien d'invitation vers une AUTRE partie alors que l'appareil est encore dans un salon :
  // on propose de quitter l'ancien pour rejoindre le nouveau (le lien est prioritaire).
  if (code && salon && salon.code.toUpperCase() !== code.trim().toUpperCase()) {
    const ancien = salonId;
    dlg("Rejoindre la nouvelle partie ?", `Vous êtes encore dans le salon « ${salon.nom} ». Pour rejoindre la partie où l'on vous invite, cet appareil doit d'abord le quitter.` + (estMJ() ? " Vous en êtes le MJ : il sera fermé pour tous ses joueurs." : ""),
      [["Quitter et rejoindre", async () => { await sb.rpc("quitter_salon", { p_salon: ancien }); quitterLocal(); $("rCode").value = code.trim().toUpperCase(); location.hash = "rejoindre"; }, "main"], ["Rester dans mon salon", null, "soft"]], true);
  }
  setInterval(() => { if (!document.hidden && salonId) charger(); }, 20000);  // filet de sécurité
  document.addEventListener("visibilitychange", () => { if (!document.hidden && salonId) charger(); });  // retour de veille
  addEventListener("online", () => { if (salonId) charger(); });
}
demarrer();
})();
