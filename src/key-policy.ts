import type { KeyObject } from "node:crypto";
import type { SignOptions, VerifyOptions } from "jsonwebtoken";

const HmacKeyBytes = { HS256: 32, HS384: 48, HS512: 64 } as const;

type HmacAlgorithm = keyof typeof HmacKeyBytes;

const HmacAlgorithms: ReadonlySet<unknown> = new Set(Object.keys(HmacKeyBytes));

const DefaultHmacAlgorithm: HmacAlgorithm = "HS256";

/**
 * The secret `ajs project modules add` wrote into projects from the module's
 * `defaultConfig`. Anyone can sign with it, so it counts as not set.
 */
export const PublishedDefaultSecret = "your-secret-key";

/** The secrets the README and the playground publish, or published. */
const PlaceholderSecrets: ReadonlySet<string> = new Set([
  "change-me",
  "dev",
  PublishedDefaultSecret,
]);

/**
 * What opens a PEM block. A key file or secret that holds one but did not
 * parse as a key is read as an HMAC secret, and a public key's text is public.
 */
const PemArmor = "-----begin";

/** The config setting a key comes from. */
type KeySetting = "secret" | "signKey" | "verifyKey";

/** A key the module would sign or verify with that anyone could forge with. */
export interface UnsafeKey {
  setting: KeySetting;
  problem: string;
  algorithm: HmacAlgorithm;
  minimumBytes: number;
}

/** A key the module holds, with the setting it comes from. */
export interface HeldKey {
  setting: KeySetting;
  key: KeyObject;
}

function isHmacAlgorithm(value: unknown): value is HmacAlgorithm {
  return HmacAlgorithms.has(value);
}

/**
 * RFC 7518 §3.2 requires an HMAC key at least as long as the hash output. The
 * strongest HMAC algorithm the config signs or verifies with sets the length;
 * jsonwebtoken signs a secret with HS256 when no algorithm is set.
 */
function strongestHmacAlgorithm(
  signOptions: SignOptions,
  verifyOptions: VerifyOptions,
): HmacAlgorithm {
  const named = [signOptions.algorithm, ...(verifyOptions.algorithms ?? [])];
  return named
    .filter(isHmacAlgorithm)
    .reduce<HmacAlgorithm>(
      (strongest, algorithm) =>
        HmacKeyBytes[algorithm] > HmacKeyBytes[strongest]
          ? algorithm
          : strongest,
      DefaultHmacAlgorithm,
    );
}

function secretProblem(
  key: KeyObject,
  minimumBytes: number,
): string | undefined {
  const material = key.export();
  const text = material.toString("utf8").trim().toLowerCase();
  if (text === "") {
    return "is empty";
  }
  if (PlaceholderSecrets.has(text)) {
    return "is a placeholder value from the examples";
  }
  if (text.includes(PemArmor)) {
    return "is a PEM block that is not a valid key";
  }
  if (material.length < minimumBytes) {
    return `is ${material.length} bytes long`;
  }
  return undefined;
}

/**
 * The first HMAC key that is empty, a published placeholder, or shorter than
 * its algorithm requires. Asymmetric keys are left out.
 */
export function findUnsafeKey(
  keys: readonly HeldKey[],
  signOptions: SignOptions,
  verifyOptions: VerifyOptions,
): UnsafeKey | undefined {
  const algorithm = strongestHmacAlgorithm(signOptions, verifyOptions);
  const minimumBytes = HmacKeyBytes[algorithm];
  for (const { setting, key } of keys) {
    if (key.type !== "secret") {
      continue;
    }
    const problem = secretProblem(key, minimumBytes);
    if (problem !== undefined) {
      return { setting, problem, algorithm, minimumBytes };
    }
  }
  return undefined;
}

/** The unsafe key of a config that sets neither a usable secret nor a key pair. */
export function missingSecret(
  secret: string | undefined,
  signOptions: SignOptions,
  verifyOptions: VerifyOptions,
): UnsafeKey {
  const algorithm = strongestHmacAlgorithm(signOptions, verifyOptions);
  return {
    setting: "secret",
    problem: `${
      secret === PublishedDefaultSecret
        ? "is a placeholder value from the examples"
        : "is empty or not set"
    }, and signKey and verifyKey are not both set`,
    algorithm,
    minimumBytes: HmacKeyBytes[algorithm],
  };
}

/**
 * What is wrong with the key and how to fix it, without its value. The
 * production refusal and the development warning both use it.
 */
export function describeUnsafeKey(unsafe: UnsafeKey): string {
  const { setting, problem, algorithm, minimumBytes } = unsafe;
  const subject =
    setting === "secret"
      ? `its \`secret\` ${problem}`
      : `its \`${setting}\` file holds no PEM or DER key, so it is read as an HMAC secret, and that secret ${problem}`;
  return (
    `${subject}, so anyone could forge its tokens. ` +
    `Set \`secret\` in the auth-jwt module config, for example from JWT_SECRET through envOverrides, ` +
    `to a random value of at least ${minimumBytes} bytes, such as the output of \`openssl rand -base64 48\`, ` +
    "or point `signKey` and `verifyKey` at a PEM key pair. " +
    `RFC 7518 §3.2 requires an HMAC key at least as long as the hash output: ${minimumBytes} bytes for ${algorithm}.`
  );
}
