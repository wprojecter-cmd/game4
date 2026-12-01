import mongoose from "mongoose";

const deviceActivationSchema = new mongoose.Schema({
  codeHash: { type: String, required: true, unique: true, index: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  consumedAt: { type: Date, default: null },
  consumedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  deviceId: { type: String, default: null }
}, { timestamps: true });

export const DeviceActivation = mongoose.model("DeviceActivation", deviceActivationSchema);

const deviceEntitlementSchema = new mongoose.Schema({
  deviceId: { type: String, required: true, unique: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  secretHash: { type: String, required: true },
  activatedAt: { type: Date, default: Date.now },
  revokedAt: { type: Date, default: null }
}, { timestamps: true });

export const DeviceEntitlement = mongoose.model("DeviceEntitlement", deviceEntitlementSchema);
