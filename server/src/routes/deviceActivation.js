import { Router } from "express";
import crypto from "node:crypto";
import { requireAuth } from "../middleware/auth.js";
import { DeviceActivation, DeviceEntitlement } from "../models/DeviceActivation.js";

const router = Router();
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const validDeviceId = (value) => typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value);
const validDeviceSecret = (value) => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};
function makeCode() {
  let code = "";
  for (let i = 0; i < 10; i += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}
function credentials(req) {
  return { deviceId: req.get("x-device-id"), deviceSecret: req.get("x-device-secret") };
}

// Generate a one-time code from Codespace/CLI. The admin secret must exist only in server env.
router.post("/admin/codes", async (req, res) => {
  const configuredKey = process.env.DEVICE_ACTIVATION_ADMIN_KEY;
  if (!configuredKey || !safeEqual(req.get("x-device-admin-key"), configuredKey)) {
    return res.status(403).json({ message: "Недостаточно прав для выпуска кода." });
  }
  try {
    const code = makeCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    await DeviceActivation.create({ codeHash: hash(code), expiresAt });
    return res.status(201).json({ code, expiresAt, oneTime: true });
  } catch (error) {
    console.error("Device activation code creation failed:", error);
    return res.status(500).json({ message: "Не удалось создать код активации." });
  }
});

router.get("/status", requireAuth, async (req, res) => {
  const { deviceId, deviceSecret } = credentials(req);
  if (!validDeviceId(deviceId) || !validDeviceSecret(deviceSecret)) {
    return res.status(400).json({ enabled: false, message: "Не удалось определить установку игры." });
  }
  const entitlement = await DeviceEntitlement.findOne({ deviceId, userId: req.userId, revokedAt: null }).select("+secretHash");
  const enabled = Boolean(entitlement && safeEqual(entitlement.secretHash, hash(deviceSecret)));
  return res.json({ enabled, deviceId: enabled ? deviceId : null });
});

router.post("/claim", requireAuth, async (req, res) => {
  const { code, deviceId, deviceSecret } = req.body || {};
  if (typeof code !== "string" || !/^[A-HJ-NP-Z2-9]{10}$/i.test(code.trim()) ||
      !validDeviceId(deviceId) || !validDeviceSecret(deviceSecret)) {
    return res.status(400).json({ message: "Проверь код и данные устройства." });
  }
  try {
    const existing = await DeviceEntitlement.findOne({ deviceId, revokedAt: null });
    if (existing) {
      if (existing.userId.toString() === req.userId && safeEqual(existing.secretHash, hash(deviceSecret))) {
        return res.json({ enabled: true, alreadyActivated: true });
      }
      return res.status(409).json({ message: "Это устройство уже привязано к другому аккаунту." });
    }
    const activation = await DeviceActivation.findOneAndUpdate(
      { codeHash: hash(code.trim().toUpperCase()), consumedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { consumedAt: new Date(), consumedBy: req.userId, deviceId } },
      { new: true }
    );
    if (!activation) return res.status(400).json({ message: "Код недействителен, уже использован или истёк." });
    await DeviceEntitlement.create({ deviceId, userId: req.userId, secretHash: hash(deviceSecret) });
    return res.json({ enabled: true, activatedAt: new Date() });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: "Код или устройство уже использованы." });
    console.error("Device activation claim failed:", error);
    return res.status(500).json({ message: "Не удалось активировать устройство." });
  }
});

export default router;
