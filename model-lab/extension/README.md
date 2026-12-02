# Model Lab Bridge (Chrome, Manifest V3)

1. In Chrome, open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `extension` folder.
4. Keep the extension enabled, open Model Lab, paste a RenderHub product URL, and click **Import**.

The extension opens the supplied product page in a background tab, reads download IDs already present in its DOM, calls RenderHub's ordinary `/dl/{id}` endpoint with the browser's existing session, and streams the resulting ZIP to Model Lab in 512 KiB chunks.

Security boundaries:
- It never reads or exports browser cookies.
- It never sends credentials or signed S3 query strings to Model Lab.
- It does not click purchase/add-to-account controls, solve CAPTCHAs, bypass payment, or guess IDs.
- It only accepts RenderHub pages and the known RenderHub S3 download host.
- Model Lab API destinations are limited to localhost, GitHub Codespaces, and onrender.com.
- Current limits: 750 MiB compressed, 1 GiB extracted.
