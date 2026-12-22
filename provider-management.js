// Gestionnaire central des fournisseurs AI HUB — lecture sécurisée.
function reply(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...cors
    }
  });
}

export async function handleProviderManagement(request, env, auth, cors) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/v1/providers") return null;

  if (request.method !== "GET") {
    return reply({ error: "Méthode non autorisée." }, 405, cors);
  }

  const userId = auth && auth.user && auth.user.localId;
  if (!userId) {
    return reply({ error: "Session utilisateur invalide." }, 401, cors);
  }
  if (!env.DB) {
    return reply({ error: "Base fournisseurs indisponible." }, 503, cors);
  }

  try {
    const [providers, models, credentials] = await Promise.all([
      env.DB.prepare(
        "SELECT id, name, status, endpoint, protocol FROM ai_providers ORDER BY name"
      ).all(),
      env.DB.prepare(
        "SELECT id, provider_id, model_id, name, capabilities_json, supports_generation, supports_vision, supports_tools, cost_tier, status FROM ai_provider_models ORDER BY name"
      ).all(),
      env.DB.prepare(
        "SELECT id, provider_id, display_name, key_last4, status, last_tested_at, last_test_status FROM ai_provider_credentials WHERE owner_user_id = ? ORDER BY created_at DESC"
      ).bind(userId).all()
    ]);

    return reply({
      providers: providers.results || [],
      models: models.results || [],
      credentials: credentials.results || []
    }, 200, cors);
  } catch (error) {
    return reply({
      error: "Impossible de lire le gestionnaire de fournisseurs.",
      code: "PROVIDER_STORAGE_READ_FAILED"
    }, 500, cors);
  }
}
