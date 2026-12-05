# SENTUH · See with your fingers

**Photo in, 3D-printed touch tile out.** SENTUH turns a photo into a tile a blind or low-vision learner can read with their fingers: a raised 3D picture, a Braille title, and an NFC "tap here" ring. Tap a phone on the ring and the tile explains itself out loud in Bahasa Melayu, English, 中文 or தமிழ்.

Built for the **Build for Malaysia AI Hackathon 2026** (Track 01 + Hi3D AI 3D special track).

**Live demo:** https://sentuh-app.onrender.com  ·  Studio: https://sentuh-app.onrender.com/studio  ·  Demo tile tap page: https://sentuh-app.onrender.com/t/bunga1

![A Hi3D hibiscus standing on an 80 × 60 mm SENTUH tile, in sand-coloured filament](docs/screenshots/hibiscus-sand.jpg)

| | | |
| --- | --- | --- |
| ![Top view: hibiscus, Braille title and NFC ring](docs/screenshots/hibiscus-jade-top.jpg) | ![Side view of the jade tile](docs/screenshots/hibiscus-jade-side.jpg) | ![The finished idea: a red hibiscus relief tile with its Braille title](docs/screenshots/hibiscus-relief-concept.jpg) |

## Showcase tile: the Petronas Twin Towers

Every Malaysian child knows the Petronas Twin Towers by name, but a blind student has never been able to *see* them, and no school or university can put a 452-metre building in their hands. A photo or a model in a glass case does not help either. This is exactly the kind of thing SENTUH is for: something too big, too far or too fragile to touch, shrunk onto a palm-sized tile the student is allowed to explore with both hands.

What the fingers find on the tile (90 × 130 mm, prints in about 1 h 8 min, about RM 1.92):

- **Two towers side by side**, straight for most of their height, then **stepping in seven times** to a thin **pinnacle with rings**.
- The **double-deck skybridge** between them on floors 41 and 42, and its **upside-down V** of support legs.
- The **eight-pointed star** floor plan (from Islamic geometric art) as sharp ridges along each tower.
- The Braille title **petronas**, and an NFC ring that tells the story in BM, English, 中文 and தமிழ், with three facts each.

We designed this model ourselves in code (`scripts/make-petronas.mjs`): a half relief with a flat back so it prints without supports, with the pinnacles and the bridge drawn thicker than real so a fingertip can find them. Try it: [tap page](https://sentuh-app.onrender.com/t/menara), or open "Petronas Twin Towers" from the Library in the [Studio](https://sentuh-app.onrender.com/studio).


## Important for judges: Hi3D credits

Our **Hi3D API balance is 0 credits**, so the "Make it with Hi3D" buttons in step 3 cannot run on the demo. The full Hi3D API integration is in the code (`lib/hi3d.js`: token, image-to-relief, image-to-3D, polling, download) and works as soon as the API account has credits.

To get the real Hi3D result anyway, step 3 hands the job to the **Hi3D website** and brings the model back:

1. Press **Relief on Hi3D** or **3D figure on Hi3D**. The right Hi3D panel opens in a new tab ([relief](https://www.hi3d.ai/workspace?panel=relief) or [generate 3D](https://www.hi3d.ai/workspace?panel=generate-3d)).
2. SENTUH shows the step 1 photos ready to drag onto the Hi3D tab (or **Save photos** for Hi3D's Upload button), and lists the few Hi3D settings that matter for touch.
3. Generate and download in Hi3D. In Chrome or Edge, choose the Downloads folder once: SENTUH watches it, imports the model the moment the download finishes, and moves on to **step 4**. In other browsers (Brave, Firefox, Safari), drop the file on the card or press **Upload 3D model**.

**One-click version: the SENTUH helper.** A web page cannot fill in another website or pick up a download, so we wrote a tiny browser extension ([`extension/`](extension), install page at [`/helper`](https://sentuh-app.onrender.com/helper)) for Chrome, Edge, Opera GX and Brave. With it, Hi3D opens with the photo already in its upload box, and the moment you press Hi3D's Download button the model comes straight back to SENTUH and step 4 opens. No dragging, no file picking.

A web page is not allowed to fill in another website's form or press its buttons, so the paste and the Generate click stay with the user. Everything around them is automatic.

Big Hi3D files are read and simplified on your own device first (a 5-million-triangle, 115 MB file becomes about 300k triangles and 15 MB). **Standing / Lying down** under the model list switches the pose.

## Screenshots

| | |
| --- | --- |
| ![Landing page](docs/screenshots/landing.jpg) | ![Step 2: the AI writes the words in 4 languages](docs/screenshots/studio-words.jpg) |
| ![Step 3: Hi3D, upload from the Hi3D website, or quick relief](docs/screenshots/studio-shape.jpg) | ![Step 5: filament, time and cost, NFC pause layer, 3MF download](docs/screenshots/studio-print.jpg) |

<img src="docs/screenshots/tap-phone.jpg" alt="The tap page a phone opens from the NFC tag" width="300">

## Team

- Ayah Yahya Osman Edries
- Albara Nasr Mohamed Ahmed
- Htet Myet Aung
- Awab Nasr Mohamed Ahmed
- Thuri Moht Moht Aye

## Deploy (free, stays online with the laptop off)

The repo is ready for [Render](https://render.com) (free web service, no card needed):

1. Sign in to Render with GitHub and choose **New → Blueprint**, then pick this repository. It reads `render.yaml`.
2. Paste the keys when Render asks: `HI3D_ACCESS_KEY`, `HI3D_SECRET_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`. They stay in Render's settings, never in the repo.
3. Render gives you `https://sentuh-xxxx.onrender.com`. NFC tags and QR codes use that address automatically.

Pick a US or EU region (the blueprint uses Oregon): Google's Gemini API refuses requests from Render's Singapore region, which silences the voices and the spoken questions.

Free services sleep after 15 minutes without visitors and take about a minute to wake, so open the link once before a demo. Saved tiles live on the server's disk, which a free service resets when it restarts; the demo tile in `seed/` is put back every time.

## Run it

Double-click **`start.bat`**. It installs packages on the first run, then opens the Studio in your browser.

Or from a terminal in this folder:

```
npm install
npm start
```

- Studio (laptop): http://localhost:3000/studio
- Landing page: http://localhost:3000
- Phones on the same Wi-Fi: the server prints the address, for example `http://192.168.x.x:3000`

**HTTPS for phones (needed for spoken Ask):** with the server running, double-click **`tunnel.bat`**. It opens a free Cloudflare tunnel, prints an `https://….trycloudflare.com` address, and writes it into `.env` as `PUBLIC_URL`, so new NFC tags and QR codes use it. Keep its window open. The address changes every time the tunnel starts, so if you see "Cannot reach the SENTUH server", run `tunnel.bat` again (and rewrite any tags that hold the old address). Do big jobs such as uploading a 3D model on the laptop itself at `http://localhost:3000/studio`.

Check everything still builds valid print files at any time:

```
node scripts/selftest.mjs
```

## Keys (`.env`, server only, never sent to the browser)

| Key | What for |
| --- | --- |
| `HI3D_ACCESS_KEY`, `HI3D_SECRET_KEY` | Hi3D image-to-3D and image-to-relief |
| `GEMINI_API_KEY` | AI designer (vision), Ask answers, natural voices in 4 languages |
| `OPENROUTER_API_KEY` | Backup AI when Gemini is busy or out of quota (free models, about 50 requests a day) |
| Ollama (no key) | Found automatically when Ollama runs on this laptop. Last backup, works offline. `AI_PREFER=local` tries it first |
| `PUBLIC_URL` | Optional. The address written on NFC tags, e.g. a tunnel URL. Empty = this laptop's Wi-Fi IP |

`.env` is in `.gitignore`. `.env.example` shows every option.

**AI backups:** every AI request tries Gemini, then OpenRouter, then Claude or OpenAI if their keys are set, then the local Ollama model. The Studio's AI chip shows the order when you hover it, and the server prints it at start. Spoken Ask needs Gemini (it listens to audio); if Gemini is down the tap page shows a typed box, which uses the backups. Natural voices also need Gemini; otherwise phones use their own voice.

**Hi3D credits:** the API uses its own balance on platform.hi3d.ai, separate from the hi3d.ai web plan. The Studio shows the API balance in the top bar. If it is 0, make the model on the Hi3D website with your web credits, download it (STL, GLB, OBJ, FBX, 3MF or the ZIP), and press **Upload 3D model** at the top of step 3 (or drop the file anywhere on that step). The instant **Quick relief** also works with no credits.

**Several photos:** step 1 takes any number of photos of the subject. The AI designer reads all of them; the main photo (tap a thumbnail to change it) shapes the relief, goes to Hi3D and is the tile's cover. All photos are saved with the tile.

## The flow (Studio)

1. **Photo**: drop, paste, or take a photo. Two samples (bunga raya, penyu) work offline.
2. **Words**: the AI designer writes the subject, Braille title, a 30-second touch tour and 3 facts in BM, EN, 中文, தமிழ். The teacher edits, listens, can record their own voice, and approves.
3. **Shape**: Hi3D relief (10 credits, best for touch), Hi3D 3D figure (30 credits), quick local relief (free, offline), or upload an STL/GLB/OBJ.
4. **Tile**: any size (30 to 400 mm), model height, Braille dot height, NFC ring, base thickness, orientation corner.
5. **Print & tap**: filament, time and cost, the pause layer for sealing the NFC tag, 3MF/STL download, Braille test strip, tap link, QR code, NFC writing and natural voices.

## Printing (tested target: Bambu Lab A1 mini, works with any FDM printer)

1. Download the **3MF**. It opens centred on the plate in Bambu Studio, Orca, PrusaSlicer or Cura. STL is there too.
2. PLA, 0.20 mm layers, 2 walls, 15% infill. Supports off for reliefs, tree supports for 3D figures.
3. If "Seal the tag inside" is on, the Studio tells you the exact layer to pause at (default tile: **pause before layer 12, Z 2.40 mm**). Drop a 25 mm NTAG213 sticker in the pocket and resume.
4. After the first slice, type the slicer's grams and time into **Calibrate**. Every later estimate on that printer matches your slicer.
5. Print the **Braille test strip** once (dot heights 0.2 / 0.35 / 0.5 / 0.65 mm, rows marked by 1 to 4 bars) and pick the height that reads best.

**Other printer?** Choose it in step 5, or pick "Other printer" and type the bed size. Tiles bigger than the bed are flagged.

## Making the tag talk

Save the tile (step 5) to get its link, e.g. `http://192.168.1.20:3000/t/ab12cd`.

- **Android Chrome over HTTPS**: "Write NFC tag" writes it directly.
- **Any phone**: install **NFC Tools**, Write, Add a record, URL, paste the link, hold the phone on the sticker.
- Phones without NFC can scan the QR code.

The phone must reach the laptop: same Wi-Fi, or set `PUBLIC_URL` to a tunnel (for example `cloudflared tunnel --url http://localhost:3000`), which also gives HTTPS for the microphone and Web NFC.

## "Counting", made accurate

- **Braille cells**: every title is converted to Grade 1 Braille and counted cell by cell (number and capital signs included) against the strip width using Marburg Medium spacing (2.5 mm dot, 6.0 mm cell, 10 mm line). The Studio shows used/capacity and warns before anything is cut off.
- **Filament, time and cost**: measured from the real mesh (signed volume and surface area of every part), split into solid shells and infill, then calibrated once against your slicer.
- **Taps**: every tap and listen is counted per tile and language (Library shows it).

## Files

```
server.js            Express server, Hi3D + AI proxy, tile storage
lib/hi3d.js          Hi3D Open API client (token, relief, image-to-3D, query, download)
lib/ai.js            AI chain (Gemini, OpenRouter, Ollama...), Ask, Gemini natural voices
public/index.html    Landing page
public/studio.html   Studio
public/tap.html      Page the NFC tag opens
public/js/tile3d.js  Tile geometry, STL/3MF export, print estimate
public/js/braille.js Braille conversion and cell counting
public/js/relief.js  Offline photo-to-relief generator
public/js/pins.js    Interactive pin-field background
data/                Saved tiles, photos, models, audio, print files (git-ignored)
seed/                Showcase tile (Petronas Twin Towers) copied into data/ on first start
render.yaml          Render blueprint (free web service)
scripts/selftest.mjs Builds and checks the print files
scripts/make-petronas.mjs Builds the showcase Petronas relief
scripts/tunnel.mjs   Free HTTPS tunnel for phones (tunnel.bat)
```
