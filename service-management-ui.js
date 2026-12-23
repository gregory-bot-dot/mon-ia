// AI HUB — catalogue Services API externes.
(() => {
  "use strict";

  const sidebar = document.getElementById("sidebar");
  const main = document.querySelector(".main");
  if (!sidebar || !main || document.getElementById("externalServicesPanel")) return;

  const API_BASE = "https://feature-services-api-manager-ai-hub-proxy.pasquet-gregory.workers.dev";
  const nav = document.createElement("button");
  nav.type = "button";
  nav.className = "link-btn";
  nav.textContent = "🌐 Services API";
  sidebar.insertBefore(nav, document.getElementById("sessionList"));

  const panel = document.createElement("section");
  panel.id = "externalServicesPanel";
  panel.className = "external-services";
  panel.hidden = true;
  panel.innerHTML = `
    <header class="external-services-head">
      <div>
        <h2>Services API</h2>
        <p>Catalogue d’API gratuites · contrôle manuel avant toute utilisation</p>
      </div>
      <button type="button" class="external-services-back">Retour à la discussion</button>
    </header>
    <div class="external-services-toolbar">
      <button type="button" class="external-services-discover">Découvrir les API gratuites</button>
      <button type="button" class="external-services-refresh">Actualiser</button>
    </div>
    <section class="external-services-card" style="margin:14px 0;padding:14px">
      <h3>Tavily · Recherche Internet</h3>
      <p>Adresse du service</p>
      <input class="tavily-endpoint" type="url" value="https://api.tavily.com/search" readonly aria-label="Adresse API Tavily">
      <p>Clé secrète API</p>
      <p>La clé est chiffrée dans AI HUB et n’est jamais réaffichée.</p>
      <input class="tavily-key-input" type="password" autocomplete="new-password" placeholder="Coller la clé API Tavily" aria-label="Clé secrète API Tavily">
      <div class="external-services-actions">
        <button type="button" class="tavily-save">Enregistrer la clé</button>
        <button type="button" class="tavily-test">Tester la connexion</button>
      </div>
      <p class="tavily-key-status" role="status" aria-live="polite">En attente de vérification.</p>
    </section>
    <input class="external-services-search" type="search" placeholder="Rechercher un service ou une catégorie…" aria-label="Rechercher un service">
    <p class="external-services-status" role="status" aria-live="polite">Prêt.</p>
    <div class="external-services-list"></div>
  `;
  main.insertBefore(panel, document.getElementById("chat"));

  const status = panel.querySelector(".external-services-status");
  const list = panel.querySelector(".external-services-list");
  const discoverButton = panel.querySelector(".external-services-discover");
  const refreshButton = panel.querySelector(".external-services-refresh");
  const searchInput = panel.querySelector(".external-services-search");
  let services = [];
  const tavilyKeyInput = panel.querySelector(".tavily-key-input");
  const tavilySaveButton = panel.querySelector(".tavily-save");
  const tavilyTestButton = panel.querySelector(".tavily-test");
  const tavilyKeyStatus = panel.querySelector(".tavily-key-status");

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  const safeUrl = value => {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  };

  async function request(path, options = {}) {
    if (typeof getAuthHeaders !== "function") {
      throw new Error("Authentification AI HUB indisponible sur cette page.");
    }
    const headers = await getAuthHeaders();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    let response;
    try {
      response = await fetch(API_BASE + path, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) },
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === "AbortError") throw new Error("Le Worker Preview ne répond pas (délai dépassé).");
      throw new Error("Impossible de joindre le Worker Preview. Vérifie sa disponibilité et son autorisation CORS.");
    } finally {
      clearTimeout(timeout);
    }

    const raw = await response.text();
    let data;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      throw new Error("Réponse invalide du Worker Preview (HTTP " + response.status + ").");
    }
    if (!response.ok) {
      throw new Error(data.error || ("Erreur HTTP " + response.status + "."));
    }
    return data;
  }

  function render() {
    const term = searchInput.value.trim().toLocaleLowerCase("fr");
    const visible = services.filter(item =>
      [item.name, item.category, item.description].some(value =>
        String(value || "").toLocaleLowerCase("fr").includes(term)
      )
    );

    if (!visible.length) {
      list.innerHTML = '<p class="external-services-empty">' +
        (services.length ? "Aucun résultat pour cette recherche." : "Aucun service enregistré. Lance une découverte.") +
        "</p>";
      return;
    }

    list.innerHTML = visible.map(item => {
      const docs = safeUrl(item.documentation_url);
      const website = safeUrl(item.website_url);
      const link = docs || website;
      const review = item.review_status || "discovered";
      const label = review === "verified" ? "Vérifiée" : review === "rejected" ? "Écartée" : "À examiner";
      const reviewActions = review === "discovered"
        ? '<div class="external-services-actions">' +
          '<button type="button" data-id="' + escapeHtml(item.id) + '" data-review="verified">Valider</button>' +
          '<button type="button" data-id="' + escapeHtml(item.id) + '" data-review="rejected">Écarter</button>' +
          "</div>"
        : "";
      const accessActions = review === "verified"
        ? '<div class="external-services-actions"><button type="button" data-id="' + escapeHtml(item.id) + '" data-access="' + (Number(item.angus_enabled) === 1 ? "revoke" : "grant") + '">' +
          (Number(item.angus_enabled) === 1 ? "Retirer l’accès ANGUS" : "Autoriser ANGUS") + '</button></div>'
        : "";
      const actions = reviewActions + accessActions;
      return '<article class="external-services-card">' +
        '<div class="external-services-card-head"><h3>' + escapeHtml(item.name) +
        '</h3><span class="external-services-state">' + label + "</span></div>" +
        '<p class="external-services-meta">' + escapeHtml(item.category || "Catégorie non précisée") +
        (item.auth_type ? " · Authentification : " + escapeHtml(item.auth_type) : "") +
        (item.listed_health !== null && item.listed_health !== undefined ? " · Santé : " + escapeHtml(item.listed_health) + "/100" : "") +
        "</p>" +
        '<p>' + escapeHtml(item.description || "Aucune description fournie.") + "</p>" +
        (link ? '<a href="' + escapeHtml(link) + '" target="_blank" rel="noopener noreferrer">Documentation / site officiel</a>' : "") +
        actions +
        "</article>";
    }).join("");

    list.querySelectorAll("button[data-review]").forEach(button => {
      button.addEventListener("click", () => reviewService(button));
    });
    list.querySelectorAll("button[data-access]").forEach(button => {
      button.addEventListener("click", () => setAngusAccess(button));
    });
  }

  async function loadTavilyCredential() {
    try {
      const data = await request("/api/v1/service-credentials/tavily");
      const credential = data.credential;
      tavilyKeyStatus.textContent = credential
        ? "Clé enregistrée · fin " + credential.key_last4 + " · statut : " + credential.status + " · test : " + credential.last_test_status
        : "Aucune clé Tavily enregistrée.";
    } catch (error) {
      tavilyKeyStatus.textContent = error.message;
    }
  }

  async function saveTavilyCredential() {
    const apiKey = tavilyKeyInput.value.trim();
    if (!apiKey) {
      tavilyKeyStatus.textContent = "Saisis d’abord ta clé API Tavily.";
      tavilyKeyStatus.dataset.state = "error";
      return;
    }
    tavilySaveButton.disabled = true;
    tavilyTestButton.disabled = true;
    tavilySaveButton.textContent = "Enregistrement en cours…";
    tavilyKeyStatus.dataset.state = "pending";
    tavilyKeyStatus.textContent = "Envoi sécurisé de la clé vers AI HUB…";
    try {
      const data = await request("/api/v1/service-credentials/tavily", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey })
      });
      tavilyKeyInput.value = "";
      tavilyKeyStatus.dataset.state = "success";
      tavilyKeyStatus.textContent = data.message || "Clé enregistrée et chiffrée dans AI HUB.";
    } catch (error) {
      tavilyKeyStatus.dataset.state = "error";
      tavilyKeyStatus.textContent = "Échec de l’enregistrement : " + error.message;
    } finally {
      tavilySaveButton.disabled = false;
      tavilyTestButton.disabled = false;
      tavilySaveButton.textContent = "Enregistrer la clé";
    }
  }

  async function testTavilyCredential() {
    tavilyTestButton.disabled = true;
    tavilySaveButton.disabled = true;
    tavilyTestButton.textContent = "Test en cours…";
    tavilyKeyStatus.dataset.state = "pending";
    tavilyKeyStatus.textContent = "Vérification de la connexion Tavily…";
    try {
      const data = await request("/api/v1/service-credentials/tavily/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      tavilyKeyStatus.dataset.state = data.success ? "success" : "error";
      tavilyKeyStatus.textContent = data.message || "Test terminé.";
      await loadTavilyCredential();
    } catch (error) {
      tavilyKeyStatus.dataset.state = "error";
      tavilyKeyStatus.textContent = "Échec du test : " + error.message;
    } finally {
      tavilyTestButton.disabled = false;
      tavilySaveButton.disabled = false;
      tavilyTestButton.textContent = "Tester la connexion";
    }
  }

  async function loadServices() {
    setBusy(true);
    status.textContent = "Chargement du catalogue…";
    list.innerHTML = "";
    try {
      const data = await request("/api/v1/services");
      services = Array.isArray(data.services) ? data.services : [];
      status.textContent = services.length + " service(s) dans ton catalogue.";
      render();
    } catch (error) {
      status.textContent = error.message;
      list.innerHTML = '<p class="external-services-empty">Le catalogue n’a pas pu être chargé. Utilise Actualiser après correction de la connexion.</p>';
    } finally {
      setBusy(false);
    }
  }

  async function discoverServices() {
    setBusy(true);
    status.textContent = "Découverte des API gratuites en cours…";
    try {
      const data = await request("/api/v1/services/discover", {
        method: "POST",
        body: JSON.stringify({})
      });
      status.textContent = data.message || (data.added || 0) + " nouveau(x) service(s) ajouté(s).";
      await loadServices();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  async function reviewService(button) {
    button.disabled = true;
    try {
      const id = encodeURIComponent(button.dataset.id);
      await request("/api/v1/services/" + id + "/review", {
        method: "POST",
        body: JSON.stringify({ status: button.dataset.review })
      });
      await loadServices();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  async function setAngusAccess(button) {
    button.disabled = true;
    try {
      const id = encodeURIComponent(button.dataset.id);
      const grant = button.dataset.access === "grant";
      await request("/api/v1/services/" + id + "/angus-access", {
        method: grant ? "POST" : "DELETE"
      });
      status.textContent = grant
        ? "Service autorisé pour ANGUS."
        : "Accès ANGUS retiré.";
      await loadServices();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  function setBusy(busy) {
    discoverButton.disabled = busy;
    refreshButton.disabled = busy;
    discoverButton.textContent = busy ? "Chargement…" : "Découvrir les API gratuites";
  }

  function openPanel() {
    ["welcome", "chat", "providerManager", "projectsView", "githubView"].forEach(id => {
      const element = document.getElementById(id);
      if (element) {
        if (id === "welcome" || id === "chat") element.style.display = "none";
        else element.hidden = true;
      }
    });
    const composer = document.querySelector(".composer");
    if (composer) composer.style.display = "none";
    panel.hidden = false;
    if (window.innerWidth < 768) {
      sidebar.classList.remove("open");
      document.getElementById("overlay")?.classList.remove("active");
    }
    loadServices();
    loadTavilyCredential();
  }

  function closePanel() {
    panel.hidden = true;
    const chat = document.getElementById("chat");
    const welcome = document.getElementById("welcome");
    if (chat) chat.style.display = "";
    if (welcome) welcome.style.display = chat && chat.children.length ? "none" : "";
    const composer = document.querySelector(".composer");
    if (composer) composer.style.display = "";
  }

  nav.addEventListener("click", openPanel);
  panel.querySelector(".external-services-back").addEventListener("click", closePanel);
  discoverButton.addEventListener("click", discoverServices);
  refreshButton.addEventListener("click", loadServices);
  searchInput.addEventListener("input", render);
  tavilySaveButton.addEventListener("click", saveTavilyCredential);
  tavilyTestButton.addEventListener("click", testTavilyCredential);
})();
