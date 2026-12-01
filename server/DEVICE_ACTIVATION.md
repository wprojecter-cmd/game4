# Device activation for Airplane Mode

## Server environment

Add this secret to the Render API service environment (never to the frontend):

- `DEVICE_ACTIVATION_ADMIN_KEY`: generate a random 32-byte value, for example with `openssl rand -hex 32`.

Redeploy the API after adding it.

## Issue a one-time code from Codespaces

In the Codespaces terminal, set the API URL and the same admin key (do not commit either value):

```bash
export API_URL="https://game4-yj0g.onrender.com"
read -s -p "DEVICE_ACTIVATION_ADMIN_KEY: " DEVICE_ACTIVATION_ADMIN_KEY
echo
curl -sS -X POST "$API_URL/api/device-activation/admin/codes" \
  -H "Content-Type: application/json" \
  -H "x-device-admin-key: $DEVICE_ACTIVATION_ADMIN_KEY" \
  -d '{}'
unset DEVICE_ACTIVATION_ADMIN_KEY
```

The API returns a 10-character code that expires in 15 minutes. It is stored in MongoDB as a SHA-256 hash and can be claimed once only.

## Activate

Sign in to the game on the intended browser/device, open Settings, enter the code under **Режим самолётов**, and activate. The game stores a random installation ID and a 256-bit device secret locally; MongoDB stores only the secret hash and binds it to the signed-in user.

The current implementation identifies a browser installation/profile, not a hardware-backed device identity. Clearing site data or moving to another browser profile creates a different installation and requires a newly issued code.
