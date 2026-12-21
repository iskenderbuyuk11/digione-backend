import crypto from "node:crypto";
import { equal } from "./security.js";
// Providers share signature and confirmation contracts; external APIs may implement
// createSession/status differently. A transport response alone never settles an order.
export class PaymentProvider {
  constructor(id, secret) {
    this.id = id;
    this.secret = secret;
  }
  sign(payload, timestamp) {
    const secret = this.secret();
    if (!secret) throw new Error("Payment provider secret not configured.");
    return crypto
      .createHmac("sha256", secret)
      .update(String(timestamp) + ".")
      .update(payload)
      .digest("hex");
  }
  verify(payload, timestamp, signature) {
    return !!this.secret() && equal(signature, this.sign(payload, timestamp));
  }
  async createSession() {
    throw new Error("Payment provider does not support hosted sessions.");
  }
  async status() {
    throw new Error("Payment provider does not support status polling.");
  }
}
