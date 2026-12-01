# My Subscribers — Model Lab

Standalone 3D inspection space with an experimental multi-source public model importer.

## Local development

\`\`\`bash
cd model-lab
npm install
npm run dev
\`\`\`

The dev command starts the Vite UI and the local Node API together. The API listens on port 4174; Vite proxies \`/api\` and imported model assets to it.

## Multi-source import (experimental)

Paste a public model-page URL or a direct file URL into the importer.

- **Sketchfab** keeps its existing dedicated public-viewer importer.
- **RenderHub** has a dedicated page adapter that checks public product-page download links and embedded download metadata. It does not sign in or bypass account prompts.
- Other public pages are inspected for directly linked `.glb`, `.gltf`, or `.zip` assets. The generic parser checks normal HTML attributes, lazy-load/data attributes, absolute URLs, and common JSON/hydration metadata. This may work with Poly Haven, Smithsonian 3D, CGTrader, and other sites when a public downloadable file is exposed in the page.
- Provider-specific page adapters can add extra extraction rules without changing the generic importer. Pages that clearly gate downloads behind a login are reported as requiring an account rather than being treated as broken file links.
- Direct HTTPS links to `.glb`, `.gltf`, and `.zip` files are supported. RenderHub listings can advertise FBX/OBJ as well, but those formats are not converted by the current Model Lab pipeline; choose a GLB/GLTF download or a ZIP containing one.
- ZIP archives are unpacked while preserving relative texture and buffer files. The importer selects a GLB when present, otherwise a GLTF.
- The generic importer does not use provider APIs, account login, paywalls, CAPTCHAs, or access-control bypasses.

A page that loads its model only through an authenticated session, paid download, CAPTCHA, or private client-side workflow may not be importable. The importer does not automate login or bypass access controls. A standalone GLTF with external resources should be supplied as a ZIP so its dependencies stay together. Public availability does not establish reuse rights; check the creator's license separately.

Imported files are saved under `public/models/imported`. This remains an experimental importer, not a hardened public upload service.
## Render

The Model Lab is now a Node web service (not a static site), because imports need a server-side process and writable storage.

- Root Directory: \`model-lab\`
- Build Command: \`npm install && npm run build\`
- Start Command: \`npm start\`
- Environment variable: \`SKETCHFAB_API_TOKEN\` (secret)

Note: Render's normal service filesystem is ephemeral. Imported models may disappear on redeploy/restart unless persistent storage is configured. For a later durable setup, use a persistent disk or object storage.

## Included assets

- **Ostankino Tower** by **Arslan Timkanov**, Sketchfab, **CC BY 4.0**: https://sketchfab.com/3d-models/ostankino-tower-80ba20d862e24d849eabded16ef2443c
- **Cesium Man**, © 2017 Cesium, **CC BY 4.0**: https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan
