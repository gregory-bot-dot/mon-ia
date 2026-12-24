// Dedicated static-site Worker for AI HUB preview.
// The AI API remains hosted by the separate ai-hub-proxy Worker.
export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  }
};
