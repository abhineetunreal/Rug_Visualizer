# Rug Visualizer

Cloud tool for Carpets Bazaar: a customer uploads a room photo, we decompose it into layers
with Nano Banana 3, they place a rug on the floor plane (deterministic, perspective-correct),
bake natural shadows once with AI, then swap any rug instantly — all in the browser.

Runs on **Supabase** (OPM project `jdofcyavarwnqwmexlsj`): Storage for the layers/rugs/placements,
one Edge Function as a secure Gemini proxy. The Gemini key lives only in Supabase, never in the browser.

```
rug-visualizer/
├── web/index.html                 # the tool (static; talks to Supabase)
├── supabase/
│   ├── config.toml
│   ├── functions/nb3/index.ts     # Gemini NB3 proxy: task "decompose" | "relight"
│   └── migrations/0001_init.sql   # storage bucket + policies + metadata tables
└── README.md
```

## Architecture

| Piece | Where | What |
|---|---|---|
| Frontend | `web/index.html` | Upload room → decompose → place rug → generate shadows → swap. Hosted anywhere static. |
| AI calls | Edge Function `nb3` | `decompose` (room → 5 layers + scene JSON) and `relight` (flat composite → relit). Gemini key = Supabase secret. |
| Data | Storage bucket `rug-visualizer` | `rooms/<id>/` holds input, layers, scene.json, rug_placed, corners.json, shadow.png. |
| Metadata | Tables `rugviz_rooms`, `rugviz_placements` | List rooms across devices. |

Image math (warp, shadow extraction via relit÷flat, realism) runs in the **browser** — the edge
function only does the authenticated Gemini call. Swapping rugs after the bake is 100% client-side (free).

---

## Deploy (run from your own machine — this is a one-time setup)

> Your OPM Supabase project was paused (Free plan) as of late Nov. **Unpause it first** in the
> Supabase dashboard, or these steps will fail.

### 0. Prereqs
- Node 18+ and the Supabase CLI: `npm i -g supabase`
- Your Gemini API key (the one with Nano Banana 3 access)
- Login: `supabase login`

### 1. Link the project
```bash
cd rug-visualizer
supabase link --project-ref jdofcyavarwnqwmexlsj
```

### 2. Set the Gemini key as a secret (never goes in the repo)
```bash
supabase secrets set GEMINI_API_KEY=your-gemini-key
```

### 3. Deploy the edge function
```bash
supabase functions deploy nb3 --no-verify-jwt
```

### 4. Create the bucket + tables
```bash
supabase db push
```
(or paste `supabase/migrations/0001_init.sql` into the SQL editor and run it)

### 5. Add your publishable key to the frontend
In the Supabase dashboard → Project Settings → API, copy the **publishable** key
(`sb_publishable_…`) and paste it into `web/index.html`:
```js
const CONFIG = {
  SUPABASE_URL: "https://jdofcyavarwnqwmexlsj.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_…",   // <-- paste here (safe to be public)
  BUCKET: "rug-visualizer",
};
```

### 6. Host the frontend
Any of these:
- **Simplest:** upload `web/index.html` to the `rug-visualizer` Storage bucket (public) and open its URL.
- **Your VPS:** drop `index.html` on carpetsbazaar.com / a subdomain.
- **Vercel/Netlify/GitHub Pages:** point at the `web/` folder.

Open it, upload a room photo → it decomposes, you place a rug, Generate bakes the shadows,
and you can swap rugs. Everything saves to Supabase, so another device opens the same rooms.

---

## Edit from another device
Code is in GitHub (`abhineetunreal/rug-visualizer`). Clone it anywhere, edit, push. Redeploy the
function with `supabase functions deploy nb3` and re-upload `index.html` to wherever it's hosted.

## Security notes (before real customers)
- The DEV RLS policies in `0001_init.sql` allow anon read/write to the bucket and tables. Tighten to
  authenticated users / per-room ownership before this is public.
- The `nb3` function is callable by anyone with the publishable key — it only runs the two fixed
  prompts, but add rate limiting / an origin check before production to control Gemini spend.

## Cost
- Per room: one `decompose` + one `relight` ≈ 2 Nano Banana 3 images (~US$0.26–0.48 total), one-time.
- Every rug swap after that: free (client-side).
