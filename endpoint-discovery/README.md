# Endpoint Discovery

Standalone endpoint catalog on port 4180.

- Chrome bridge records endpoint URL, method, status, resource type and field names for a configured host.
- Authorization headers, cookies, passwords, raw request bodies and response bodies are never collected.
- Sensitive query parameter values are redacted.
- Owner login protects the dashboard.
- Test Mode vault encrypts manually entered variables at rest with AES-256-GCM. Revealing a value requires the owner password again.

## Setup

1. Run npm install in this folder.
2. Copy .env.example to .env.
3. Generate SESSION_SECRET and BRIDGE_TOKEN with random hex values. Generate VAULT_KEY as 32 random bytes encoded as 64 hex characters.
4. Set a unique OWNER_PASSWORD. Keep .env and data/ private; never commit them.
5. Load the extension folder in chrome://extensions using Developer mode.
6. Configure the target hostname, private Codespaces URL for port 4180, and BRIDGE_TOKEN in the extension popup.
7. Keep the forwarded Codespaces port visibility set to Private.

Use only sites and accounts you own or are authorized to test. This service does not bypass authentication or execute captured requests.
