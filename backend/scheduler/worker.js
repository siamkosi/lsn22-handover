// lsn22-scheduler — Cloudflare Worker (Cron only).
// Fires every :00 and :30, pings the Pages site's /__cron endpoint.
// All send logic lives in the Pages _worker.js (single source of truth).
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(ping(env)); },
  async fetch(req, env) {
    // manual trigger for testing: GET /?key=CRON_SECRET
    const u = new URL(req.url);
    if (u.searchParams.get("key") && u.searchParams.get("key") === env.CRON_SECRET) {
      const r = await ping(env);
      return new Response("pinged: " + r, { status: 200 });
    }
    return new Response("lsn22-scheduler alive", { status: 200 });
  }
};
async function ping(env) {
  const url = (env.PAGES_URL || "https://lsn22-handover.pages.dev") + "/__cron";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-cron-secret": env.CRON_SECRET || "", "content-type": "application/json" },
      body: "{}"
    });
    return res.status + " " + (await res.text()).slice(0, 200);
  } catch (e) { return "error " + e; }
}
