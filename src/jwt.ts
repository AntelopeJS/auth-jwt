import {
  createPrivateKey,
  createPublicKey,
  createSecretKey,
  type KeyObject,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { HTTPResult } from "@antelopejs/interface-api";
import type {
  AuthClaims,
  AuthPayload,
  JsonObject,
} from "@antelopejs/interface-auth";
import {
  decode,
  type SignOptions,
  sign,
  type VerifyOptions,
  verify,
} from "jsonwebtoken";

import {
  describeUnsafeKey,
  findUnsafeKey,
  type HeldKey,
  missingSecret,
  PublishedDefaultSecret,
  type UnsafeKey,
} from "./key-policy";

const ForbiddenStatusCode = 403;
const UnauthorizedStatusCode = 401;
const UnauthorizedMessage = "Unauthorized";
const ForbiddenMessagePrefix = "Forbidden";
const EmptyPayloadMessage = "Unable to sign JWT: the payload is empty";
const UnreadableVerifyKeyMessage =
  "auth-jwt refuses to start: its `signKey` file holds a private key, but its `verifyKey` file holds no PEM or DER public key. Point `verifyKey` at the matching public key.";
const PublishedDefaultMessage = `Invalid JWT config: \`${PublishedDefaultSecret}\` is published, so it counts as no secret. Set \`secret\` to a value of your own.`;
const TextHasNoClaimsMessage = `${ForbiddenMessagePrefix} (a text payload holds no claims)`;
const NotJsonObjectMessage = `${ForbiddenMessagePrefix} (the payload is not a JSON object)`;

export interface JWTHandlerConfig {
  secret?: string;
  signKey?: string;
  verifyKey?: string;
  signOptions?: SignOptions;
  verifyOptions?: VerifyOptions;
}

/**
 * What jsonwebtoken decodes from a token is the signed string, or the parsed
 * claims set. RFC 7519 defines the claims set as a JSON object, so a payload
 * that parses to an array or a scalar is refused.
 */
function isAuthClaims(payload: unknown): payload is AuthClaims {
  return (
    typeof payload === "string" ||
    (typeof payload === "object" && payload !== null && !Array.isArray(payload))
  );
}

/** The `cty` header of a token that signs text, which holds no claims. */
const TextContentType = "text/plain";

/**
 * jsonwebtoken parses a signed text that looks like JSON into claims. The
 * header marks text, so that `verify` returns it as it was signed.
 */
function markText(data: AuthPayload, options: SignOptions): SignOptions {
  if (!Buffer.isBuffer(data) && Object(data) === data) {
    return options;
  }
  return {
    ...options,
    header: {
      alg: options.algorithm ?? "HS256",
      ...options.header,
      cty: TextContentType,
    },
  };
}

function isMarkedText(token: string): boolean {
  try {
    return decode(token, { complete: true })?.header.cty === TextContentType;
  } catch {
    return false;
  }
}

/** Whether verification reads a claim, which a text does not have. */
function needsClaims(options: VerifyOptions): boolean {
  return [
    options.audience,
    options.issuer,
    options.subject,
    options.jwtid,
    options.nonce,
    options.maxAge,
  ].some((value) => value !== undefined);
}

/**
 * jsonwebtoken reads `payload.nbf` on a JSON null payload and throws instead of
 * calling back, so such a token is refused before it reaches `verify`. A token
 * that does not decode is left to `verify`, which reports it as a 403.
 */
function hasNullPayload(token: string): boolean {
  try {
    return decode(token, { complete: true })?.payload === null;
  } catch {
    return false;
  }
}

function isPlainObject(data: AuthPayload): data is JsonObject {
  return (
    data instanceof Object && Object.getPrototypeOf(data) === Object.prototype
  );
}

/**
 * The interface accepts a claim set to `undefined`, which the serialized token
 * drops. jsonwebtoken refuses such an `exp`, `iat` or `nbf`, so it is left out
 * before signing.
 */
function withoutUnsetClaims(data: AuthPayload): AuthPayload {
  if (!isPlainObject(data) || !Object.values(data).includes(undefined)) {
    return data;
  }
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  );
}

interface ResolvedJWTHandlerConfig {
  loadFromDisk: boolean;
  signKey: string;
  verifyKey: string;
  signOptions: SignOptions;
  verifyOptions: VerifyOptions;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function hasSecret(
  config: JWTHandlerConfig,
): config is JWTHandlerConfig & { secret: string } {
  return (
    isNonEmptyString(config.secret) && config.secret !== PublishedDefaultSecret
  );
}

function resolveJWTHandlerConfig(
  config: JWTHandlerConfig,
): ResolvedJWTHandlerConfig {
  if (hasSecret(config)) {
    return {
      loadFromDisk: false,
      signKey: config.secret,
      verifyKey: config.secret,
      signOptions: config.signOptions ?? {},
      verifyOptions: config.verifyOptions ?? {},
    };
  }

  if (isNonEmptyString(config.signKey) && isNonEmptyString(config.verifyKey)) {
    return {
      loadFromDisk: true,
      signKey: config.signKey,
      verifyKey: config.verifyKey,
      signOptions: config.signOptions ?? {},
      verifyOptions: config.verifyOptions ?? {},
    };
  }

  throw new Error(
    config.secret === PublishedDefaultSecret
      ? PublishedDefaultMessage
      : "Invalid JWT config",
  );
}

/**
 * jsonwebtoken skips a `maxAge` of 0, NaN or "", which would lift the limit. 0
 * is passed as a timespan it applies, and the others as one it refuses.
 */
function enforceMaxAge(options: VerifyOptions): VerifyOptions {
  if (options.maxAge === 0) {
    return { ...options, maxAge: "0s" };
  }
  if (options.maxAge === "" || Number.isNaN(options.maxAge)) {
    return { ...options, maxAge: "NaN" };
  }
  return options;
}

/** An option passed as `undefined` keeps the configured value. */
function mergeVerifyOptions(
  baseOptions: VerifyOptions,
  overrideOptions?: VerifyOptions,
): VerifyOptions {
  const setOptions = Object.entries(overrideOptions ?? {}).filter(
    ([, value]) => value !== undefined,
  );
  return enforceMaxAge({ ...baseOptions, ...Object.fromEntries(setOptions) });
}

function firstKey(readers: (() => KeyObject)[]): KeyObject | undefined {
  for (const read of readers) {
    try {
      return read();
    } catch {}
  }
  return undefined;
}

/**
 * PEM or DER key material as a key, anything else as an HMAC secret. Only a key
 * file, read as a `Buffer`, can hold DER. The key is resolved once, which spares
 * each sign and verify the failed parses.
 */
function signingKey(material: string | Buffer): KeyObject {
  const readers = [() => createPrivateKey(material)];
  if (Buffer.isBuffer(material)) {
    for (const type of ["pkcs8", "pkcs1", "sec1"] as const) {
      readers.push(() =>
        createPrivateKey({ key: material, format: "der", type }),
      );
    }
  }
  return firstKey(readers) ?? createSecretKey(Buffer.from(material));
}

function verificationKey(material: string | Buffer): KeyObject {
  const readers = [() => createPublicKey(material)];
  if (Buffer.isBuffer(material)) {
    for (const type of ["spki", "pkcs1"] as const) {
      readers.push(() =>
        createPublicKey({ key: material, format: "der", type }),
      );
    }
  }
  return firstKey(readers) ?? createSecretKey(Buffer.from(material));
}

export class JWTHandler {
  private keyFiles: { signKey: string; verifyKey: string } | undefined;
  private signKey: KeyObject;
  private verifyKey: KeyObject;
  private signOptions: SignOptions;
  private verifyOptions: VerifyOptions;

  constructor(config: JWTHandlerConfig) {
    const resolvedConfig = resolveJWTHandlerConfig(config);
    this.keyFiles = resolvedConfig.loadFromDisk ? resolvedConfig : undefined;
    this.signKey = signingKey(resolvedConfig.signKey);
    this.verifyKey = verificationKey(resolvedConfig.verifyKey);
    this.signOptions = resolvedConfig.signOptions;
    this.verifyOptions = resolvedConfig.verifyOptions;
  }

  /**
   * The first HMAC key this handler signs or verifies with that anyone could
   * forge with, once {@link JWTHandler.loadKeys} has read the key files.
   */
  unsafeKey(): UnsafeKey | undefined {
    const keys: HeldKey[] = this.keyFiles
      ? [
          { setting: "signKey", key: this.signKey },
          { setting: "verifyKey", key: this.verifyKey },
        ]
      : [{ setting: "secret", key: this.verifyKey }];
    return findUnsafeKey(keys, this.signOptions, this.verifyOptions);
  }

  /**
   * Refuses a private `signKey` with a `verifyKey` that is not a public key.
   * The verify file would be an HMAC secret, and its content is meant to be
   * public.
   */
  assertKeyPair(): void {
    if (this.signKey.type === "private" && this.verifyKey.type !== "public") {
      throw new Error(UnreadableVerifyKeyMessage);
    }
  }

  async loadKeys(): Promise<void> {
    if (!this.keyFiles) {
      return;
    }

    const [loadedSignKey, loadedVerifyKey] = await Promise.all([
      readFile(this.keyFiles.signKey),
      readFile(this.keyFiles.verifyKey),
    ]);
    this.signKey = signingKey(loadedSignKey);
    this.verifyKey = verificationKey(loadedVerifyKey);
  }

  async verify(
    data: string | undefined,
    options?: VerifyOptions,
  ): Promise<AuthClaims> {
    if (!data) {
      throw new HTTPResult(UnauthorizedStatusCode, UnauthorizedMessage);
    }

    if (hasNullPayload(data)) {
      throw new HTTPResult(ForbiddenStatusCode, NotJsonObjectMessage);
    }

    const merged = mergeVerifyOptions(this.verifyOptions, options);
    const isText = isMarkedText(data);
    if (isText && needsClaims(merged)) {
      throw new HTTPResult(ForbiddenStatusCode, TextHasNoClaimsMessage);
    }

    let payload: unknown;
    try {
      payload = verify(
        data,
        this.verifyKey,
        isText
          ? { ...merged, ignoreExpiration: true, ignoreNotBefore: true }
          : merged,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new HTTPResult(
        ForbiddenStatusCode,
        `${ForbiddenMessagePrefix} (${message})`,
      );
    }

    if (isText) {
      const signed = data.split(".")[1] ?? "";
      return Buffer.from(signed, "base64url").toString("utf8");
    }

    if (!isAuthClaims(payload)) {
      throw new HTTPResult(ForbiddenStatusCode, NotJsonObjectMessage);
    }

    return payload;
  }

  async sign(data: AuthPayload, options?: SignOptions): Promise<string> {
    if (data === "" || (Buffer.isBuffer(data) && data.length === 0)) {
      throw new Error(EmptyPayloadMessage);
    }

    return sign(
      withoutUnsetClaims(data),
      this.signKey,
      markText(data, { ...this.signOptions, ...options }),
    );
  }
}

export interface KeyPolicyOptions {
  production: boolean;
  warn: (message: string) => void;
}

/**
 * Builds the handler and reads its key files. In production it refuses an
 * empty or missing secret, a published placeholder such as `"dev"`, and an
 * HMAC key shorter than RFC 7518 §3.2 requires; in development it warns.
 *
 * @throws When the config has no key material, when a private sign key comes
 * with no public verify key, or in production when a key is unsafe
 */
export async function createJWTHandler(
  config: JWTHandlerConfig,
  options: KeyPolicyOptions,
): Promise<JWTHandler> {
  if (
    options.production &&
    !hasSecret(config) &&
    !(isNonEmptyString(config.signKey) && isNonEmptyString(config.verifyKey))
  ) {
    throw new Error(
      productionRefusal(
        missingSecret(
          config.secret,
          config.signOptions ?? {},
          config.verifyOptions ?? {},
        ),
      ),
    );
  }

  const handler = new JWTHandler(config);
  await handler.loadKeys();
  const unsafe = handler.unsafeKey();
  if (unsafe) {
    if (options.production) {
      throw new Error(productionRefusal(unsafe));
    }
    options.warn(
      `auth-jwt would refuse to start in production: ${describeUnsafeKey(unsafe)}`,
    );
  }
  handler.assertKeyPair();
  return handler;
}

function productionRefusal(unsafe: UnsafeKey): string {
  return `auth-jwt refuses to start in production: ${describeUnsafeKey(unsafe)}`;
}
