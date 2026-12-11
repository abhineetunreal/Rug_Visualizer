// Supabase Edge Function: nb3
// Secure proxy to Google's Nano Banana 3 (gemini-nano-banana-3).
// The Gemini API key lives ONLY here (as a Supabase secret) — never in the browser.
//
// Two tasks, prompts built server-side so the function can't be used for arbitrary gen:
//   task "decompose": input image = a room photo  -> returns 5 layer images + scene JSON
//   task "relight":   input image = flat composite -> returns 1 relit image
//
// Request  (POST, JSON): { task: "decompose"|"relight", image: <base64>, lighting?: {...} }
// Response (JSON):       { images: [<base64>...], text: "<raw text>", scene?: {...} }

const MODEL = "gemini-nano-banana-3";
const STORE = "https://carpetsbazaar.com";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DECOMPOSE_PROMPT = `Decompose this room photograph into separate layers for a rug-replacement tool.
The goal: remove the EXISTING rug and let us drop in a NEW rug on the bare floor, with
all standing furniture appearing on top of the new rug.

I need the following layers, each as a separate RGBA PNG image with real alpha transparency.
Preserve the exact input resolution and aspect ratio — do NOT crop or pad to square.

LAYER 1 — BACKGROUND
Walls, ceiling, windows, doors, wall art, baseboards, wall-mounted or floor cabinets against
the wall — everything that is NOT the floor and NOT free-standing furniture. Full canvas,
transparent elsewhere.

LAYER 2 — FLOOR
The bare floor surface ONLY. Remove the existing rug AND any furniture, and inpaint/fill
the floor texture underneath so it reads as a clean empty floor. Full canvas, transparent
except the floor surface.

LAYER 3 — FURNITURE
ONLY free-standing objects that rest ON the floor and would sit ON TOP of a rug: sofas,
chairs, tables, ottomans, plants, lamps. These occlude a rug.
CRITICAL: do NOT include any rug, mat, carpet or other flat floor covering in this layer.
Clean alpha edges. Full canvas, transparent elsewhere.

LAYER 4 — EXISTING FLOOR COVERING
The existing rug / mat / carpet ONLY, isolated as its own cutout. We will DISCARD this —
it exists so it stays out of every other layer. If there is no existing rug, return a fully
transparent image. Full canvas, transparent except the existing rug.

LAYER 5 — DEPTH MAP
A grayscale depth map of the original scene. Near = white, far = black. No transparency.

Also return TEXT with this JSON:
{
  "vanishing_points": [{"x":0.0,"y":0.0}],
  "floor_plane": {"y_horizon":0.0,"left_edge_angle_deg":0,"right_edge_angle_deg":0},
  "lighting": {"primary_direction":"top-left","color_temperature_k":3800,"avg_floor_rgb":[0,0,0],"brightness":0.0},
  "furniture_items": [{"label":"sofa","bbox_normalized":[0,0,0,0]}],
  "existing_rug": {"present": true, "bbox_normalized":[0,0,0,0]}
}

Return the 5 image layers FIRST (order: background, floor, furniture, existing_floor_covering, depth), then the JSON text.`;

function relightPrompt(lightDir: string, temp: number): string {
  return `This is a room with a rug placed flat on the floor. The rug is already in the correct
position and perspective — DO NOT move, resize, rotate, or repaint it.

Your ONLY job is to make the rug sit realistically on the floor by adding lighting and shadows:
1. Add soft CONTACT SHADOWS along the edges of the rug where it meets the floor.
2. Cast the shadows of nearby furniture (sofa, table) ACROSS the rug where they would naturally fall.
3. Match the room's lighting on the rug — light comes from the ${lightDir}, color temperature ~${temp}K.
4. Keep EVERYTHING ELSE pixel-identical — walls, furniture, floor, and the rug's own pattern/colors
   must not change. Only ADD shadow and light on and around the rug.
Return the full relit image at the same resolution.`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const { task, image, lighting, url } = await req.json().catch(() => ({}));

    // ---------- WooCommerce catalogue (public Store API, no keys) ----------
    if (task === "catalog") {
      const r = await fetch(`${STORE}/wp-json/wc/store/v1/products?per_page=100&catalog_visibility=visible`,
        { headers: { "User-Agent": "rug-visualizer/1.0", "Accept": "application/json" } });
      if (!r.ok) return json({ error: "catalog fetch failed", status: r.status }, 502);
      const items = await r.json();
      const rugs = (Array.isArray(items) ? items : []).map((p: any) => ({
        id: p.id, name: p.name, sku: p.sku ?? "", permalink: p.permalink,
        price: p.prices?.price ?? null, currency: p.prices?.currency_code ?? "",
        minor: p.prices?.currency_minor_unit ?? 2,
        images: (p.images || []).map((im: any) => ({ src: im.src, thumb: im.thumbnail || im.src })),
      }));
      return json({ rugs });
    }

    // ---------- Image proxy: fetch a CB image CORS-clean for canvas ----------
    if (task === "rugimg") {
      if (!url || typeof url !== "string") return json({ error: "no url" }, 400);
      if (!/^https:\/\/([a-z0-9-]+\.)*carpetsbazaar\.com\//i.test(url)) return json({ error: "url not allowed" }, 400);
      const r = await fetch(url, { headers: { "User-Agent": "rug-visualizer/1.0" } });
      if (!r.ok) return json({ error: "image fetch failed", status: r.status }, 502);
      const ct = r.headers.get("content-type") || "image/jpeg";
      const bytes = new Uint8Array(await r.arrayBuffer());
      let bin = ""; const CH = 0x8000;
      for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
      return json({ image: btoa(bin), contentType: ct });
    }

    // ---------- AI tasks (need Gemini key + an image) ----------
    const key = Deno.env.get("GEMINI_API_KEY");
    if (!key) return json({ error: "GEMINI_API_KEY secret not set on this project" }, 500);
    if (!image) return json({ error: "no image provided" }, 400);

    let prompt: string;
    if (task === "decompose") prompt = DECOMPOSE_PROMPT;
    else if (task === "relight") prompt = relightPrompt(lighting?.primary_direction || "top-left", lighting?.color_temperature_k || 3800);
    else return json({ error: "unknown task (use catalog|rugimg|decompose|relight)" }, 400);

    const body = {
      contents: [{ parts: [
        { text: prompt },
        { inlineData: { mimeType: "image/jpeg", data: stripDataUrl(image) } },
      ]}],
      generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
    };

    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    );
    const data = await resp.json();
    if (!resp.ok) return json({ error: "gemini error", detail: data }, 502);

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const images: string[] = [];
    let text = "";
    for (const p of parts) {
      if (p.inlineData?.data) images.push(p.inlineData.data);
      else if (p.text) text += p.text;
    }

    let scene: unknown = undefined;
    if (task === "decompose") {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) { try { scene = JSON.parse(m[0]); } catch { /* leave raw text */ } }
    }
    return json({ images, text, scene });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

function stripDataUrl(b64: string): string {
  const i = b64.indexOf(",");
  return b64.startsWith("data:") && i >= 0 ? b64.slice(i + 1) : b64;
}
function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status, headers: { ...CORS, "Content-Type": "application/json" },
  });
}
