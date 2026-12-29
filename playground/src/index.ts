import assert from "node:assert";
import { Logging } from "@antelopejs/interface-core/logging";
import {
  type AuthClaims,
  SignRaw,
  ValidateRaw,
} from "@antelopejs/interface-auth";

function isClaimsObject(
  claims: AuthClaims,
): claims is Exclude<AuthClaims, string> {
  return typeof claims !== "string";
}

export function construct(): void {}

export function destroy(): void {}

export async function start(): Promise<void> {
  const testData = { userId: 123, role: "admin" };
  const token = await SignRaw(testData, { expiresIn: "1h" });
  const claims = await ValidateRaw(token);

  assert.ok(isClaimsObject(claims));
  assert.strictEqual(claims.userId, testData.userId);
  assert.strictEqual(claims.role, testData.role);
  Logging.Info("Auth-JWT playground verified token:", token);

  await assert.rejects(ValidateRaw(`${token}invalid`));
}

export function stop(): void {}
