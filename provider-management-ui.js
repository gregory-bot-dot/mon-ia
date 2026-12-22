(function () {
  const sidebar = document.getElementById("sidebar");
  const main = document.querySelector(".main");
  if (!sidebar || !main || document.getElementById("providerManager")) return;

  const nav = document.createElement("button");
  nav.className = "link-btn";
  nav.type = "button";
  nav.textContent = "⚙️ Fournisseurs IA";
  nav.addEventListener("click", openProviderManager);
  const sessionList = document.getElementById("sessionList");
  sidebar.insertBefore(nav, sessionList);

  const panel = document.createElement("section");
  panel.id = "providerManager";
  panel.className = "provider-manager";
  panel.hidden = true;
  panel.innerHTML = '<div class="provider-head"><div><h2>Fournisseurs IA</h2><p>Catalogue centralisé AI HUB</p></div><button type="button" class="provider-close">Retour à la discussion</button></div><div id="providerStatus" class="provider-status">Chargement des fournisseurs…</div><div id="providerContent"></div>';
  main.insertBefore(panel, document.getElementById("chat"));

  panel.querySelector(".provider-close").addEventListener("click", closeProviderManager);

  function escapeText(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char];
    });
  }

  async function loadProviders() {
    const status = document.getElementById("providerStatus");
    const content = document.getElementById("providerContent");
    status.textContent = "Chargement des fournisseurs…";
    content.innerHTML = "";
    try {
      const headers = await getAuthHeaders();
      const response = await fetch(PROXY_URL + "/api/v1/providers", {
        method: "GET",
        headers: { "Authorization": headers.Authorization }
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Lecture impossible.");
      const providers = result.providers || [];
      const models = result.models || [];
      const credentials = result.credentials || [];
      status.textContent = providers.length
        ? providers.length + " fournisseur(s) · " + models.length + " modèle(s) · " + credentials.length + " connexion(s)"
        : "Aucun fournisseur enregistré pour le moment.";
      if (!providers.length) {
        content.innerHTML = '<div class="provider-empty">Le catalogue est prêt. La prochaine étape permettra d’ajouter les fournisseurs et leurs modèles.</div>';
        return;
      }
      content.innerHTML = providers.map(function (provider) {
        const related = models.filter(function (model) { return model.provider_id === provider.id; });
        const keys = credentials.filter(function (credential) { return credential.provider_id === provider.id; });
        return '<article class="provider-card"><div class="provider-card-title"><strong>' + escapeText(provider.name) + '</strong><span>' + escapeText(provider.status) + '</span></div><p>' + escapeText(provider.protocol || "Protocole non défini") + (provider.endpoint ? " · " + escapeText(provider.endpoint) : "") + '</p><p>' + related.length + ' modèle(s) · ' + keys.length + ' connexion(s) associée(s)</p></article>';
      }).join("");
    } catch (error) {
      status.textContent = "Impossible de charger le gestionnaire : " + error.message;
    }
  }

  function openProviderManager() {
    document.getElementById("welcome").style.display = "none";
    document.getElementById("chat").style.display = "none";
    document.querySelector(".composer").style.display = "none";
    panel.hidden = false;
    loadProviders();
    if (window.innerWidth < 768) {
      sidebar.classList.remove("open");
      document.getElementById("overlay").classList.remove("active");
    }
  }

  function closeProviderManager() {
    panel.hidden = true;
    document.getElementById("chat").style.display = "";
    document.querySelector(".composer").style.display = "";
    const chat = document.getElementById("chat");
    if (chat.children.length) document.getElementById("welcome").style.display = "none";
    else document.getElementById("welcome").style.display = "";
  }
})();
