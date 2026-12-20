"use strict";
const SVC = "6e400001-c3c3-4c3c-8c3c-000000000c03";
const CH_DATA = "6e400002-c3c3-4c3c-8c3c-000000000c03";
const CH_CMD = "6e400005-c3c3-4c3c-8c3c-000000000c03";
const CH_RESP = "6e400006-c3c3-4c3c-8c3c-000000000c03";
const $ = id => document.getElementById(id);
const native = window.C3Native || null;  // pont Bluetooth de l'app Android
const enc = new TextEncoder(), dec = new TextDecoder();
const LS = window.localStorage;

let D = {};            // dernieres valeurs recues de la voiture
let me = null;         // passager connecte
let owner = false;
let connected = false;
let token = (location.hash.match(/t=([A-Z0-9]{6})/) || [])[1] || "";
if (token) { LS.setItem("qrt", JSON.stringify({ t: token, at: Date.now() })); history.replaceState(null, "", location.pathname); }
else { const q = JSON.parse(LS.getItem("qrt") || "null"); if (q && Date.now() - q.at < 14 * 60000) token = q.t; }

// ---------- utilitaires ----------
const num = k => { const v = D[k]; if (v === undefined || v === "?") return NaN; return parseFloat(v); };
const f = (v, d = 0) => isNaN(v) ? "--" : v.toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = c => (c / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const date = e => e > 0 ? new Date(e * 1000).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function show(...ids) {
  document.querySelectorAll("section").forEach(s => s.classList.toggle("hide", !ids.includes(s.id.slice(2))));
  window.scrollTo(0, 0);
}
function setStatus(txt, ok) { $("status").textContent = txt; $("dot").classList.toggle("g", !!ok); }

// ---------- transport Bluetooth (web ou app Android) ----------
let dev = null, chCmd = null, chResp = null, queue = Promise.resolve(), cbId = 0;
const pending = {};
window.C3 = {  // appele par l'app Android
  onStatus(t, ok) { setStatus(t, ok); if (ok && !connected) onConnected(); if (!ok && connected) onLost(); },
  onData(s) { onData(s); },
  onResp(id, s) { if (pending[id]) { pending[id](s); delete pending[id]; } }
};
function cmd(text) {
  if (native) return new Promise(res => { const id = ++cbId; pending[id] = res; native.cmd(id, text); setTimeout(() => { if (pending[id]) { delete pending[id]; res("ERR|TIMEOUT"); } }, 8000); });
  const run = async () => { await chCmd.writeValue(enc.encode(text)); return dec.decode(await chResp.readValue()); };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p.catch(() => "ERR|BT");
}
async function connect() {
  $("e-connect").textContent = "";
  if (native) { native.connect(); return; }
  if (!navigator.bluetooth) { $("no-bt").classList.remove("hide"); return; }
  try {
    dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }] });
    dev.addEventListener("gattserverdisconnected", () => { onLost(); setTimeout(gattUp, 2500); });
    await gattUp();
  } catch (e) { $("e-connect").textContent = e.name === "NotFoundError" ? "Aucun boîtier choisi." : "Connexion impossible : " + e.message; setStatus("Déconnecté", false); }
}
function welcomeBack() {  // page rechargee : on garde qui tu es, 1 appui pour reprendre
  const saved = JSON.parse(LS.getItem("me") || "null"), own = LS.getItem("mode") === "owner" && LS.getItem("ownpin");
  if (!saved && !own) return;
  document.querySelector("#v-connect h2").textContent = own ? "Rebonjour Winancher 👋" : `Rebonjour ${saved.name} 👋`;
  $("b-connect").textContent = "Reprendre (1 appui)";
}
async function autoReconnect() {
  welcomeBack();
  if (native || !navigator.bluetooth || !navigator.bluetooth.getDevices) return;
  try {
    const list = await navigator.bluetooth.getDevices();
    if (!list.length) return;
    dev = list[0];
    dev.addEventListener("gattserverdisconnected", () => { onLost(); setTimeout(gattUp, 2500); });
    setStatus("Reconnexion…", false);
    $("b-connect").textContent = "Reconnexion en cours…";
    if (dev.watchAdvertisements) {
      const ac = new AbortController();
      dev.addEventListener("advertisementreceived", () => { ac.abort(); gattUp(); }, { once: true });
      try { await dev.watchAdvertisements({ signal: ac.signal }); } catch (e) { gattUp(); }
      setTimeout(() => { if (!connected) gattUp(); }, 4000);
    } else gattUp();
  } catch (e) {}
}
async function gattUp() {
  if (!dev || dev.gatt.connected) return;
  try {
    setStatus("Connexion…", false);
    const srv = await dev.gatt.connect();
    const s = await srv.getPrimaryService(SVC);
    const chData = await s.getCharacteristic(CH_DATA);
    chCmd = await s.getCharacteristic(CH_CMD);
    chResp = await s.getCharacteristic(CH_RESP);
    chData.addEventListener("characteristicvaluechanged", e => onData(dec.decode(e.target.value)));
    await chData.startNotifications();
    setStatus("Connecté", true);
    onConnected();
  } catch (e) { setStatus("Recherche de la voiture…", false); setTimeout(gattUp, 3000); }
}

// ---------- donnees en direct ----------
function onData(s) {
  s.split(",").forEach(kv => { const i = kv.indexOf("="); if (i > 0) D[kv.slice(0, i)] = kv.slice(i + 1); });
  renderDash();
  if (me) renderPax();
  if (owner) renderMe();
}
const lights = $("lights");
for (let i = 0; i < 10; i++) lights.appendChild(document.createElement("i"));
let flashOn = false;
setInterval(() => { flashOn = !flashOn; if (num("r") >= 5800) renderLights(); }, 90);
function renderLights() {
  const r = num("r") || 0;
  [...lights.children].forEach((el, i) => {
    let col = i < 4 ? "#34d058" : i < 7 ? "#ffd60a" : "#e10600";
    let on = r >= 1000 + i * 500;
    if (r >= 5800) { on = flashOn; col = "#2f7bff"; }
    el.style.background = on ? col : "#222228";
    el.style.boxShadow = on ? "0 0 10px " + col : "none";
  });
}
const TILES = [
  ["EAU", "e", 0, "°C", "var(--cyan)"], ["0-100", "z", 1, "s", "#fff"], ["BATTERIE", "b", 1, "V", "var(--green)"],
  ["PÉDALE", "p", 0, "%", "var(--red)"], ["CONSO", "f", 1, "", "var(--yellow)"], ["AIR", "i", 0, "°C", "var(--sky)"],
  ["TRAJET", "k", 1, "km", "#bbb"], ["ESSENCE", "c", 2, "L", "var(--yellow)"], ["V. MAX", "x", 0, "km/h", "#fff"]
];
$("tiles").innerHTML = TILES.map((t, i) => `<div class="t" style="--c:${t[4]}"><span>${t[0]}</span><b id="t${i}">--</b><em id="u${i}">${t[3]}</em></div>`).join("");
const ALERTS = { 1: ["🔥 SURCHAUFFE : arrête-toi dès que possible", "#e10600"], 2: ["🌡️ Eau chaude : ", "#e10600"], 3: ["🔋 Charge faible : alternateur ou batterie", "#ff9800"],
  4: ["❄️ Moteur froid : pas de hauts régimes", "#ff9800"], 5: ["🔋 Batterie faible au démarrage", "#e10600"] };
let lastAlert = 0;
function renderAlert() {
  const a = +(D.al || 0), el = $("alert");
  if (!a || !ALERTS[a]) { el.classList.add("hide"); lastAlert = 0; return; }
  let t = ALERTS[a][0];
  if (a === 2) t += f(num("e")) + " °C";
  el.textContent = t;
  el.style.background = ALERTS[a][1];
  el.classList.remove("hide");
  if (a !== lastAlert && navigator.vibrate) navigator.vibrate(a <= 2 ? [300, 150, 300, 150, 300] : [250, 120, 250]);
  lastAlert = a;
}
function renderDash() {
  renderAlert();
  const v = num("v"), r = num("r");
  $("d-v").textContent = f(v);
  $("d-r").textContent = f(r);
  $("d-r").style.color = r >= 5500 ? "var(--red)" : "";
  $("d-g").textContent = D.g || "-";
  $("d-g").style.color = D.gs === "1" ? "#fff" : "#5a5a62";
  $("d-rb").style.width = Math.min(100, (r || 0) / 65) + "%";
  renderLights();
  TILES.forEach((t, i) => {
    let val = num(t[1]), unit = t[3];
    if (t[1] === "f") { if (v > 5 && !isNaN(val)) { val = val / v * 100; unit = "L/100"; } else unit = "L/h"; }
    $("t" + i).textContent = f(val, t[2]);
    $("u" + i).textContent = unit;
    let col = "";
    if (t[1] === "e" && !isNaN(val)) col = val < 60 ? "var(--cyan)" : val > 108 ? "var(--red)" : "";
    if (t[1] === "b" && !isNaN(val) && (val < 12 || val > 15)) col = "var(--red)";
    $("t" + i).style.color = col;
  });
}

// ---------- passager ----------
let tab = "log";
let hasOwner = true;
function setTab(t) {
  tab = t;
  ["log", "reg", "own"].forEach(k => $("tab-" + k).classList.toggle("on", t === k));
  $("reg-hint").classList.toggle("hide", t !== "reg" || !!token);
  $("name-box").classList.toggle("hide", t === "own");
  $("setup-box").classList.toggle("hide", t !== "own" || hasOwner);
  $("own-hint").classList.toggle("hide", t !== "own");
  $("own-hint").textContent = hasOwner ? "Seul le conducteur voit les avis et les sommes dues." : "Première fois : choisis TON code conducteur (4 chiffres, garde-le pour toi). Il protège les avis et les dettes.";
  $("pin-lbl").textContent = t === "own" ? (hasOwner ? "Code conducteur" : "Choisis ton code conducteur") : "Code secret (4 chiffres)";
  $("b-login").textContent = t === "reg" ? "Créer mon compte" : t === "own" ? (hasOwner ? "Entrer" : "Créer mon code conducteur") : "Monter à bord";
  $("e-login").textContent = "";
}
$("tab-log").onclick = () => setTab("log");
$("tab-reg").onclick = () => setTab("reg");
$("tab-own").onclick = async () => { const r = await cmd("HELLO|" + Math.floor(Date.now() / 1000)); if (r.startsWith("OK")) hasOwner = r.split("|")[1] === "1"; setTab("own"); };
const ERR = { BAD: "Prénom ou code incorrect.", EXISTS: "Ce prénom existe déjà : choisis « J'ai un compte ».", FULL: "La voiture a déjà 10 comptes. Demande à Winancher.",
  FORMAT: "Prénom + code à 4 chiffres.", OWNERNAME: "Winancher, c'est le conducteur : utilise l'onglet 🔑 Winancher.", SETUP: "Code de l'écran incorrect (page PASSAGERS, en jaune).", SET: "Le conducteur a déjà son code.", QR: "Scanne le QR code sur l'écran de la voiture (dernière page) pour créer un compte.", LOGIN: "Reconnecte-toi.",
  BT: "Bluetooth perdu, réessaie.", TIMEOUT: "Pas de réponse de la voiture.", OWNER: "Code conducteur requis.", TRIP: "Trajet déjà noté." };
const errMsg = r => ERR[r.split("|")[1]] || "Erreur : " + r;

async function onConnected() {
  connected = true;
  const h = await cmd("HELLO|" + Math.floor(Date.now() / 1000));
  if (h.startsWith("OK")) hasOwner = h.split("|")[1] === "1";
  if (LS.getItem("ownpin") && LS.getItem("mode") === "owner") { if (await ownerLogin(LS.getItem("ownpin"), true)) return; }
  const saved = JSON.parse(LS.getItem("me") || "null");
  if (saved && LS.getItem("mode") !== "owner") {
    const r = await cmd(`LOGIN|${saved.name}|${saved.pin}`);
    if (r.startsWith("OK")) return enterPax(r, saved);
    if (r === "ERR|OWNERNAME") LS.removeItem("me");  // ancien compte passager "Winancher" : on bascule sur le mode conducteur
  }
  if (!me && !owner) { show("login"); setTab(!hasOwner ? "own" : token ? "reg" : "log"); }
}
function onLost() { connected = false; setStatus("Boîtier perdu, recherche…", false); }

$("b-login").onclick = async () => {
  const name = $("i-name").value.trim(), pin = $("i-pin").value.trim();
  $("e-login").textContent = "";
  if (tab === "own") {
    if (!/^\d{4}$/.test(pin)) { $("e-login").textContent = "Code à 4 chiffres."; return; }
    if (!hasOwner) {
      const r = await cmd(`OWNERSET|${pin}|${$("i-setup").value.trim()}`);
      if (r !== "OK") { $("e-login").textContent = errMsg(r); return; }
      hasOwner = true;
    }
    if (!(await ownerLogin(pin, false))) $("e-login").textContent = "Code conducteur incorrect.";
    return;
  }
  if (!name || !/^\d{4}$/.test(pin)) { $("e-login").textContent = ERR.FORMAT; return; }
  if (/[|;,]/.test(name)) { $("e-login").textContent = "Pas de | ; , dans le prénom."; return; }
  if (name.toLowerCase() === "winancher") { $("i-name").value = ""; setTab("own"); $("e-login").textContent = ERR.OWNERNAME; return; }
  const r = await cmd(tab === "reg" ? `REG|${name}|${pin}|${token}` : `LOGIN|${name}|${pin}`);
  if (!r.startsWith("OK")) { $("e-login").textContent = errMsg(r); return; }
  LS.setItem("me", JSON.stringify({ name, pin }));
  LS.setItem("mode", "pax");
  enterPax(r, { name, pin });
};
let lastTrip = null, statusTimer = null;
async function enterPax(r, cred) {
  const a = r.split("|");
  me = { id: +a[1], name: a[2], debt: +a[3], trips: +a[4], price: +a[5], fee: +a[6], cred };
  sessFrom(a);
  $("who").textContent = "Passager : " + me.name;
  $("p-hello").textContent = "Salut " + me.name + " 👋";
  $("nav-p").classList.remove("hide");
  pView("trip");
  renderPax();
  const l = await cmd("LAST");
  lastTrip = l.startsWith("TRIP") ? parseTrip(l.split("|").slice(1)) : null;
  await flushQueued();
  if (lastTrip && LS.getItem("queuedReview") === null && JSON.parse(LS.getItem("pending") || "null")?.trip.idx !== lastTrip.idx && lastTrip.reviewed) LS.removeItem("pending");
  $("p-torate").classList.toggle("hide", !(lastTrip && !lastTrip.reviewed));
  const pend = JSON.parse(LS.getItem("pending") || "null");
  if (pend && lastTrip && pend.trip.idx === lastTrip.idx && !lastTrip.reviewed) showSummary(lastTrip, pend);
  clearInterval(statusTimer);
  statusTimer = setInterval(checkStatus, 3000);
}
function sessFrom(a) {  // etat du trajet envoye par la voiture
  me.on = a[7] === "1";
  me.km0 = +a[8]; me.fuel0 = +a[9];
  me.t0 = Date.now() - (+a[10] || 0) * 1000;
  renderPax();
}
async function checkStatus() {  // trajet termine par la voiture (moteur coupe) ?
  if (!me || !connected) return;
  const r = await cmd("STATUS");
  if (!r.startsWith("OK")) return;
  const a = r.split("|");
  const wasOn = me.on;
  me.debt = +a[3];
  sessFrom(a);
  if (wasOn && !me.on) { const l = await cmd("LAST"); if (l.startsWith("TRIP")) { lastTrip = parseTrip(l.split("|").slice(1)); showSummary(lastTrip); } }  // voiture arretee
}
function renderPax() {
  if (!me) return;
  const km = Math.max(0, num("k") - me.km0), l = Math.max(0, num("c") - me.fuel0), np = +(D.np || 2);
  const price = +(D.fp || me.price), fee = +(D.ff || me.fee);
  ["p-eurlbl", "p-eur", "b-end"].forEach(id => $(id).classList.toggle("hide", !me.on));
  $("p-wait").classList.toggle("hide", !!me.on);
  $("p-km").textContent = f(me.on ? km : 0, 1);
  $("p-l").textContent = f(me.on ? l : 0, 2);
  $("p-min").textContent = me.on ? Math.floor((Date.now() - me.t0) / 60000) : 0;
  $("p-eur").textContent = eur(Math.round((l * price / np + fee) * 100));
  $("p-np").textContent = np + " à bord";
  $("p-debt").textContent = me.debt > 0 ? "Déjà dû à Winancher : " + eur(me.debt) : "";
}
$("b-end").onclick = async () => {
  if (!confirm("Terminer ton trajet maintenant ?")) return;
  const r = await cmd("END");
  me.on = false;
  renderPax();
  if (r.startsWith("TRIP")) showSummary(parseTrip(r.split("|").slice(1)));
  else { alert("Trajet terminé : la voiture n'a pas roulé, rien à payer."); show("sum"); $("s-grid").innerHTML = ""; $("s-eur").textContent = eur(0); $("s-detail").textContent = "0 km"; $("s-pay").textContent = ""; $("s-review").classList.add("hide"); $("s-thanks").classList.add("hide"); }
};
document.querySelectorAll("#nav-p button").forEach(b => b.onclick = () => pView(b.dataset.p));
function pView(v) {
  document.querySelectorAll("#nav-p button").forEach(b => b.classList.toggle("on", b.dataset.p === v));
  if (v === "trip") show("dash", "pax");
  if (v === "hist") { show("p-hist"); loadHist(); }
  if (v === "acc") {
    show("p-acc");
    $("a-name").textContent = me.name;
    $("a-debt").textContent = me.debt > 0 ? eur(me.debt) : "rien 👍";
    $("a-trips").textContent = me.trips;
    $("a-price").textContent = eur(Math.round(+(D.fp || me.price) * 100)) + " / L";
  }
}
async function loadHist() {
  $("h-list").innerHTML = '<p class="muted">Chargement…</p>';
  const r = connected ? await cmd("MYTRIPS") : "ERR|BT";
  if (!r.startsWith("MY")) { $("h-list").innerHTML = '<p class="muted">Connecte-toi à la voiture pour voir tes trajets.</p>'; return; }
  const trips = r.split(";").slice(1).filter(Boolean).map(l => parseTrip(l.split("|")));
  $("h-list").innerHTML = trips.length ? trips.map(t => `<div class="row"><div><b>${date(t.epoch) || "Trajet"}</b>
    <div class="muted">${f(t.km, 1)} km · ${t.min} min · ${f(t.liters, 2)} L</div></div>
    <div style="text-align:right"><b>${eur(t.cents)}</b><br>${t.paid ? '<span style="color:var(--green)">✓ payé</span>' : '<span style="color:var(--yellow)">à payer</span>'}
    ${t.reviewed ? "" : `<br><button class="btn small sec" data-rate="${t.idx}">Noter</button>`}</div></div>`).join("") : '<p class="muted">Pas encore de trajet.</p>';
  $("h-list").querySelectorAll("[data-rate]").forEach(b => b.onclick = () => showSummary(trips.find(t => t.idx === +b.dataset.rate)));
}
$("b-logout").onclick = async () => { await cmd("LOGOUT"); me = null; LS.removeItem("me"); LS.removeItem("pending"); $("nav-p").classList.add("hide"); clearInterval(statusTimer); show("login"); };
$("b-torate").onclick = () => showSummary(lastTrip);
function parseTrip(a) {
  return { idx: +a[0], pax: +a[1], km: a[2] / 10, min: +a[3], liters: +a[4], vmax: +a[5], cents: +a[6], persons: +a[7], paid: a[8] === "1", reviewed: a[9] === "1", epoch: +a[10] };
}
const QS = [["confort", "Confort"], ["securite", "Sécurité"], ["ambiance", "Ambiance / musique"], ["ponctu", "Ponctualité"]];
const QZ = ["Comment as-tu trouvé le confort du trajet ?", "Tu t'es senti(e) en sécurité ?", "Et l'ambiance à bord (musique, discussion) ?", "Le départ et l'arrivée étaient à l'heure ?"];
const LBL = ["", "Très décevant", "Décevant", "Correct", "Bien", "Excellent"];
const CHIPS = ["Merci ! 🙏", "Conduite très douce", "Super musique", "Un peu rapide", "Freinages brusques", "À refaire !"];
let notes = [0, 0, 0, 0], step = 0, sumTrip = null, chipSel = [];
// le resume reste affiche meme si la page est rechargee
function savePending() { if (sumTrip && !sumTrip.reviewed) LS.setItem("pending", JSON.stringify({ trip: sumTrip, notes, step, chipSel, txt: ($("qz-txt") || {}).value || "" })); else LS.removeItem("pending"); }
function showSummary(t, restore) {
  sumTrip = t;
  const vmoy = t.min > 0 ? t.km / (t.min / 60) : NaN;
  $("s-grid").innerHTML = [["DISTANCE", f(t.km, 1), "km"], ["DURÉE", t.min, "min"], ["ESSENCE", f(t.liters, 2), "L"],
    ["V. MOY", f(vmoy), "km/h"], ["V. MAX", t.vmax, "km/h"], ["CONSO", t.km > 0.5 ? f(t.liters / t.km * 100, 1) : "--", "L/100"]]
    .map(x => `<div class="t" style="--c:#bbb"><span>${x[0]}</span><b>${x[1]}</b><em>${x[2]}</em></div>`).join("");
  $("s-eur").textContent = eur(t.cents);
  $("s-detail").textContent = `Essence partagée entre ${t.persons} personnes` + (t.epoch ? " · " + date(t.epoch) : "");
  $("s-pay").textContent = me && me.debt > 0 ? `💶 À payer à Winancher : ${eur(me.debt)} au total` : "💶 À payer à Winancher";
  if (restore) { notes = restore.notes; step = restore.step; chipSel = restore.chipSel || []; } else { notes = [0, 0, 0, 0]; step = 0; chipSel = []; }
  $("s-review").classList.toggle("hide", t.reviewed);
  $("s-thanks").classList.toggle("hide", !t.reviewed);
  show("sum");
  renderQuiz(restore ? restore.txt : "");
  savePending();
}
function renderQuiz(txt) {
  $("e-review").textContent = "";
  $("qz-step").textContent = `Ton avis · ${step + 1}/5`;
  $("qz-prog").style.width = (step / 5 * 100) + "%";
  $("qz-back").style.visibility = step ? "visible" : "hidden";
  if (step < 4) {
    const n = notes[step];
    $("qz-body").innerHTML = `<div class="muted">${QS[step][1]}</div><div class="qz-title">${QZ[step]}</div>
      <div class="qz-stars">${[1, 2, 3, 4, 5].map(k => `<button data-n="${k}" class="${k <= n ? "on" : ""}" aria-label="${k} étoile(s)">★</button>`).join("")}</div>
      <div class="qz-lbl" id="qz-lbl">${n ? LBL[n] : "Touche une étoile"}</div>`;
    $("qz-body").querySelectorAll(".qz-stars button").forEach(b => b.onclick = () => {
      const k = +b.dataset.n;
      notes[step] = k;
      $("qz-body").querySelectorAll(".qz-stars button").forEach(x => x.classList.toggle("on", +x.dataset.n <= k));
      $("qz-lbl").textContent = LBL[k];
      savePending();
      setTimeout(() => { if (notes[step] === k && step < 4) { step++; renderQuiz(); savePending(); } }, 380);
    });
  } else {
    $("qz-body").innerHTML = `<div class="muted">Pour finir</div><div class="qz-title">Un mot pour Winancher ?</div>
      <div class="chips">${CHIPS.map(c => `<button class="${chipSel.includes(c) ? "on" : ""}">${c}</button>`).join("")}</div>
      <input id="qz-txt" maxlength="60" placeholder="Facultatif">
      <button class="btn" id="b-review">Envoyer mon avis</button>`;
    $("qz-txt").value = txt || "";
    $("qz-txt").oninput = savePending;
    $("qz-body").querySelectorAll(".chips button").forEach(b => b.onclick = () => {
      const c = b.textContent, i = chipSel.indexOf(c);
      if (i >= 0) chipSel.splice(i, 1); else chipSel.push(c);
      b.classList.toggle("on", i < 0);
      savePending();
    });
    $("b-review").onclick = sendReview;
  }
}
$("qz-back").onclick = () => { if (step > 0) { step--; renderQuiz(); savePending(); } };
async function sendReview() {
  if (notes.some(n => !n)) { step = notes.findIndex(n => !n); renderQuiz(); return; }
  let txt = chipSel.concat($("qz-txt").value.trim() ? [$("qz-txt").value.trim()] : []).join(" · ");
  txt = txt.replace(/[|;\n\r]/g, " ").slice(0, 60);
  const line = `REVIEW|${sumTrip.idx}|${notes.join("|")}|${txt}`;
  const r = connected ? await cmd(line) : "ERR|BT";
  if (r !== "OK" && r !== "ERR|TRIP") {
    if (r === "ERR|BT" || r === "ERR|TIMEOUT" || r === "ERR|LOGIN") { LS.setItem("queuedReview", line); doneReview("Ton avis sera envoyé dès que tu seras reconnecté à la voiture."); }
    else $("e-review").textContent = errMsg(r);
    return;
  }
  doneReview("Seul Winancher peut le lire.");
}
function doneReview(msg) {
  sumTrip.reviewed = true;
  if (lastTrip && lastTrip.idx === sumTrip.idx) lastTrip.reviewed = true;
  LS.removeItem("pending");
  $("s-review").classList.add("hide");
  $("s-thanks").classList.remove("hide");
  $("s-thanks").querySelector("p").textContent = msg;
  $("p-torate").classList.add("hide");
}
async function flushQueued() {  // avis ecrit hors connexion
  const q = LS.getItem("queuedReview");
  if (!q || !me) return;
  const r = await cmd(q);
  if (r === "OK" || r === "ERR|TRIP") LS.removeItem("queuedReview");
}
$("b-again").onclick = () => { if (!me) return show(connected ? "login" : "connect"); pView("trip"); };

// ---------- conducteur ----------
async function ownerLogin(pin, silent) {
  const r = await cmd("OWNER|" + pin);
  if (!r.startsWith("OK")) { if (silent) LS.removeItem("ownpin"); return false; }
  const a = r.split("|");
  owner = true;
  LS.setItem("ownpin", pin);
  LS.setItem("mode", "owner");
  $("i-price").value = a[1];
  $("i-fee").value = a[2];
  $("who").textContent = "Winancher · conducteur";
  $("nav-o").classList.remove("hide");
  oView("dash");
  return true;
}
document.querySelectorAll("#nav-o button").forEach(b => b.onclick = () => oView(b.dataset.v));
function oView(v) {
  document.querySelectorAll("#nav-o button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  show(v);
  if (v === "o-pax") loadPax();
  if (v === "o-trips") { tripPage = 0; $("o-trips").innerHTML = ""; loadTrips(); }
  if (v === "o-rev") { revPage = 0; $("o-rev").innerHTML = ""; revAll = []; loadRev(); }
  if (v === "o-me") renderMe();
}
let paxNames = {};
async function loadPaxNames() {
  const r = await cmd("PAXLIST");
  const list = r.split(";").slice(1).filter(Boolean).map(l => l.split("|"));
  paxNames = {};
  list.forEach(p => paxNames[p[0]] = p[1]);
  return list;
}
async function loadPax() {
  const list = await loadPaxNames();
  const total = list.reduce((s, p) => s + Math.max(0, +p[2]), 0);
  $("o-pax").innerHTML = (list.length ? `<p class="muted">Total qu'on te doit : <b style="color:var(--yellow)">${eur(total)}</b></p>` : `<p class="muted">Aucun passager. Ils scannent le QR code sur l'écran (dernière page).</p>`) +
    list.map(p => `<div class="row"><div><b>${esc(p[1])}</b> ${p[4] === "1" ? '<span style="color:var(--green)">● connecté</span>' : ""} ${p[5] === "1" ? '<span class="muted">· à bord</span>' : ""}
      <div class="muted">${esc(p[3])} trajet(s)</div></div>
      <div style="text-align:right"><b style="color:${+p[2] > 0 ? "var(--yellow)" : "var(--green)"}">${+p[2] > 0 ? eur(+p[2]) : "à jour"}</b><br>
      ${+p[2] > 0 ? `<button class="btn small ok" data-paid="${esc(p[0])}">Tout réglé</button>` : ""}
      <button class="btn small sec" data-pin="${esc(p[0])}">Code</button><button class="btn small sec" data-del="${esc(p[0])}">✕</button></div></div>`).join("");
  $("o-pax").querySelectorAll("[data-paid]").forEach(b => b.onclick = async () => { if (confirm(`${paxNames[b.dataset.paid]} t'a tout payé ?`)) { await cmd("PAIDALL|" + b.dataset.paid); loadPax(); } });
  $("o-pax").querySelectorAll("[data-pin]").forEach(b => b.onclick = async () => { const p = prompt(`Nouveau code (4 chiffres) pour ${paxNames[b.dataset.pin]} :`); if (p && /^\d{4}$/.test(p)) { await cmd(`NEWPIN|${b.dataset.pin}|${p}`); alert("Code changé."); } });
  $("o-pax").querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { if (confirm(`Supprimer le compte de ${paxNames[b.dataset.del]} et ses trajets ?`)) { await cmd("DELPAX|" + b.dataset.del); loadPax(); } });
}
let tripPage = 0;
async function loadTrips() {
  if (tripPage === 0) await loadPaxNames();
  const r = await cmd("TRIPS|" + tripPage);
  const parts = r.split(";"), total = +parts[0].split("|")[1];
  const trips = parts.slice(1).filter(Boolean).map(l => parseTrip(l.split("|")));
  if (!total) $("o-trips").innerHTML = '<p class="muted">Aucun trajet pour l\'instant.</p>';
  $("o-trips").insertAdjacentHTML("beforeend", trips.map(t => `<div class="row"><div><b>${esc(paxNames[t.pax] || "?")}</b> <span class="muted">${date(t.epoch)}</span>
    <div class="muted">${f(t.km, 1)} km · ${t.min} min · ${f(t.liters, 2)} L · ${t.persons} pers. ${t.reviewed ? "· ★ noté" : ""}</div></div>
    <div style="text-align:right"><b>${eur(t.cents)}</b><br>${t.paid ? '<span style="color:var(--green)">✓ payé</span>' : `<button class="btn small ok" data-tp="${t.idx}">Payé</button>`}</div></div>`).join(""));
  $("o-trips").querySelectorAll("[data-tp]").forEach(b => b.onclick = async () => { const r = await cmd("PAID|" + b.dataset.tp); if (r === "OK") { b.outerHTML = '<span style="color:var(--green)">✓ payé</span>'; } });
  $("b-more-trips").classList.toggle("hide", (tripPage + 1) * 6 >= total);
}
$("b-more-trips").onclick = () => { tripPage++; loadTrips(); };
let revPage = 0, revAll = [];
async function loadRev() {
  if (revPage === 0) await loadPaxNames();
  const r = await cmd("REVIEWS|" + revPage);
  const parts = r.split(";"), total = +parts[0].split("|")[1];
  const revs = parts.slice(1).filter(Boolean).map(l => { const a = l.split("|"); return { pax: a[0], q: a.slice(1, 5).map(Number), epoch: +a[5], txt: a.slice(6).join("|") }; });
  revAll = revAll.concat(revs);
  if (revAll.length) {
    const avg = i => revAll.reduce((s, v) => s + v.q[i], 0) / revAll.length;
    $("o-avg").innerHTML = QS.map((q, i) => `<div class="q"><span>${q[1]}</span><b style="color:var(--yellow)">${"★".repeat(Math.round(avg(i)))}<span style="color:#3a3a42">${"★".repeat(5 - Math.round(avg(i)))}</span> ${f(avg(i), 1)}</b></div>`).join("") + `<p class="muted">Moyenne sur ${revAll.length} avis</p>`;
  } else $("o-avg").innerHTML = '<p class="muted">Pas encore d\'avis.</p>';
  $("o-rev").insertAdjacentHTML("beforeend", revs.map(v => `<div class="row" style="display:block"><b>${esc(paxNames[v.pax] || "?")}</b> <span class="muted">${date(v.epoch)}</span>
    <div class="muted">${QS.map((q, i) => q[1].split(" ")[0] + " " + "★".repeat(v.q[i])).join(" · ")}</div>${v.txt ? `<div>« ${esc(v.txt)} »</div>` : ""}</div>`).join(""));
  $("b-more-rev").classList.toggle("hide", (revPage + 1) * 4 >= total);
}
$("b-more-rev").onclick = () => { revPage++; loadRev(); };
function renderMe() {
  if (!owner) return;
  const bv = parseFloat(D.bv);
  if (!isNaN(bv) && bv > 5) {
    const st = bv >= 13.2 ? ["en charge (moteur tourne)", "var(--green)"] : bv >= 12.4 ? ["bonne", "var(--green)"] : bv >= 12.2 ? ["moyenne", "var(--yellow)"] : bv >= 11.9 ? ["faible : le boîtier se réveille moins souvent", "var(--orange)"] : ["très faible : réveil au toucher seulement", "var(--red)"];
    $("m-batt").textContent = f(bv, 1) + " V";
    $("m-batt").style.color = st[1];
    $("m-batt-txt").textContent = "État : " + st[0];
  }
  const g = +(D.sg ?? 255);
  const none = g === 255 || isNaN(g);
  const col = v => v >= 80 ? "var(--green)" : v >= 55 ? "var(--yellow)" : "var(--red)";
  $("m-score").textContent = none ? "--" : g;
  $("m-score").style.color = none ? "" : col(g);
  $("m-what").innerHTML = (D.sc === "1" ? "Trajet en cours" : "Dernier trajet") + "<br>" + (none ? "" : "★".repeat(Math.round(g / 20)));
  $("m-bars").innerHTML = [["Douceur", "sd"], ["Économie", "se"], ["Moteur", "sm"]].map(([l, k]) => { const v = +(D[k] || 0);
    return `<div style="margin:8px 0"><div class="q" style="padding:0"><span>${l}</span><b>${none ? "--" : v}</b></div><div class="bar"><div style="width:${none ? 0 : v}%;background:${col(v)}"></div></div></div>`; }).join("");
  $("m-detail").textContent = none ? "Roule au moins 2 minutes pour avoir une note." :
    `${f(+D.sk, 1)} km · ${Math.round(+D.st / 60)} min · ${+D.sl > 0 ? f(+D.sl, 1) + " L/100" : "-- L/100"} · ${D.na} accél. fortes · ${D.nb} freinages forts`;
}
let logPage = 0;
async function loadLog(more) {
  if (!more) { logPage = 0; $("log-box").textContent = ""; }
  const r = await cmd("LOG|" + logPage);
  if (!r.startsWith("LOG|")) { $("log-box").textContent = errMsg(r); return; }
  let t = r.slice(4);
  if (!t) { $("b-log-more").classList.add("hide"); if (!more) $("log-box").textContent = "Journal vide."; return; }
  const box = $("log-box"), atTop = more;
  box.textContent = t + box.textContent;
  $("log-wrap").classList.remove("hide");
  $("b-log-more").classList.remove("hide");
  if (!atTop) box.scrollTop = box.scrollHeight;
  logPage++;
}
$("b-log").onclick = () => loadLog(false);
$("b-log-more").onclick = () => loadLog(true);
$("b-price").onclick = async () => {
  const p = parseFloat($("i-price").value.replace(",", ".")), fe = parseFloat(($("i-fee").value || "0").replace(",", "."));
  const r = await cmd(`PRICE|${p.toFixed(2)}|${fe.toFixed(2)}`);
  $("e-price").textContent = r === "OK" ? "✓ Enregistré" : errMsg(r);
};
$("b-own-out").onclick = () => { owner = false; LS.removeItem("ownpin"); LS.setItem("mode", "pax"); $("nav-o").classList.add("hide"); $("who").textContent = "La voiture de Winancher"; cmd("LOGOUT"); show("login"); };

// ---------- vraie app : installation + hors ligne ----------
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
let installEvt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; if (!/Android/i.test(navigator.userAgent)) $("b-install").classList.remove("hide"); });
$("b-install").onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("b-install").classList.add("hide"); };

// ---------- demarrage ----------
$("b-connect").onclick = connect;
if (!native && /Android/i.test(navigator.userAgent)) {
  $("get-app").classList.remove("hide");
  $("b-connect").classList.add("sec");
  $("b-connect").textContent = "Continuer dans Chrome";
  $("open-app").href = "intent://open" + (token ? "?t=" + token : "") + "#Intent;scheme=c3sport;package=com.c3gauge;S.browser_fallback_url=" + encodeURIComponent(location.origin + location.pathname + "C3Sport.apk") + ";end";
}
if (!native && !navigator.bluetooth) $("no-bt").classList.remove("hide");
show("connect");
{ const pend = JSON.parse(LS.getItem("pending") || "null"); if (pend && LS.getItem("me")) showSummary(pend.trip, pend); }  // page rechargee : on reprend l'avis en cours
if (native) { $("b-connect").textContent = "Rechercher la voiture"; connect(); }
else autoReconnect();
