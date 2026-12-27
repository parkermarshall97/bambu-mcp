import { randomBytes } from "crypto";

const LIFETIME_MS = 10 * 60 * 1000;

interface Pending<T> {
  kind: string;
  plan: T;
  expiresAt: number;
}

/**
 * Two-step approval. The first call describes what would happen and hands out a
 * one-time code; only a second call with that code acts, and only on that plan.
 */
export class Confirmations {
  private readonly pending = new Map<string, Pending<unknown>>();

  constructor(private readonly now: () => number = Date.now) {}

  request<T>(kind: string, plan: T): string {
    for (const [code, entry] of this.pending) {
      if (entry.expiresAt <= this.now()) this.pending.delete(code);
    }
    const code = randomBytes(4).toString("hex");
    this.pending.set(code, { kind, plan, expiresAt: this.now() + LIFETIME_MS });
    return code;
  }

  /** Returns the approved plan and uses up the code. */
  redeem<T>(kind: string, code: string): T {
    const entry = this.pending.get(code);
    this.pending.delete(code);
    if (!entry || entry.kind !== kind || entry.expiresAt <= this.now()) {
      throw new Error(
        "That confirmation code is not valid for this action, was already used, or has expired. Nothing was sent. Start again without a code.",
      );
    }
    return entry.plan as T;
  }
}
