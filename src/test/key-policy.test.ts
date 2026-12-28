import assert from "node:assert";
import {
  createHmac,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createJWTHandler,
  type JWTHandlerConfig,
  type KeyPolicyOptions,
} from "../jwt";

const HS256_BYTES = 32;
const HS384_BYTES = 48;
const HS512_BYTES = 64;
const REFUSAL_PREFIX = "auth-jwt refuses to start in production: ";
const RFC_REFERENCE = "RFC 7518 §3.2";

function secretOf(length: number): string {
  return "k".repeat(length);
}

function options(
  production: boolean,
  warnings: string[] = [],
): KeyPolicyOptions {
  return { production, warn: (message) => warnings.push(message) };
}

async function refusal(config: JWTHandlerConfig): Promise<string> {
  try {
    await createJWTHandler(config, options(true));
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.ok(error.message.startsWith(REFUSAL_PREFIX), error.message);
    assert.ok(error.message.includes(RFC_REFERENCE), error.message);
    return error.message;
  }
  assert.fail("createJWTHandler accepted an unsafe key in production");
}

describe("createJWTHandler in production", () => {
  const unsetSecrets: [string, JWTHandlerConfig][] = [
    ["no secret", {}],
    ["an empty secret", { secret: "" }],
    ["a sign key path without a verify key path", { signKey: "sign.pem" }],
  ];

  for (const [name, config] of unsetSecrets) {
    it(`refuses ${name} with the setting to provide`, async () => {
      const message = await refusal(config);

      assert.ok(message.includes("`secret` is empty or not set"), message);
      assert.ok(message.includes("JWT_SECRET"), message);
    });
  }

  it("refuses a secret of only whitespace as empty", async () => {
    const message = await refusal({ secret: "   " });

    assert.ok(message.includes("`secret` is empty,"), message);
  });

  for (const secret of [
    "dev",
    "DEV",
    " dev ",
    "your-secret-key",
    "change-me",
  ]) {
    it(`refuses the placeholder ${JSON.stringify(secret)}`, async () => {
      const message = await refusal({ secret });

      assert.ok(message.includes("is a placeholder value"), message);
    });
  }

  it("refuses a secret that is a PEM block jsonwebtoken cannot parse", async () => {
    const message = await refusal({
      secret: `-----BEGIN PUBLIC KEY-----\n${secretOf(HS256_BYTES)}\n-----END PUBLIC KEY-----`,
    });

    assert.ok(message.includes("is a PEM block that is not a valid key"));
  });

  it("refuses an HS256 secret shorter than 32 bytes", async () => {
    const message = await refusal({ secret: secretOf(HS256_BYTES - 1) });

    assert.ok(message.includes(`is ${HS256_BYTES - 1} bytes long`), message);
    assert.ok(message.includes("32 bytes for HS256"), message);
  });

  it("counts the bytes of a secret, not its characters", async () => {
    const warnings: string[] = [];
    await createJWTHandler(
      { secret: "é".repeat(HS256_BYTES / 2) },
      options(true, warnings),
    );

    assert.deepStrictEqual(warnings, []);
  });

  it("requires 64 bytes when it signs with HS512", async () => {
    const message = await refusal({
      secret: secretOf(HS384_BYTES),
      signOptions: { algorithm: "HS512" },
    });

    assert.ok(message.includes("64 bytes for HS512"), message);
  });

  it("requires 48 bytes when it verifies HS384", async () => {
    const message = await refusal({
      secret: secretOf(HS256_BYTES),
      verifyOptions: { algorithms: ["HS256", "HS384"] },
    });

    assert.ok(message.includes("48 bytes for HS384"), message);
  });

  it("never puts the secret in the message", async () => {
    const secret = "unique-short-value-1f3a";

    const message = await refusal({ secret });

    assert.ok(!message.includes(secret));
  });

  it("accepts a random secret of the length its algorithm requires", async () => {
    const warnings: string[] = [];
    const handler = await createJWTHandler(
      {
        secret: randomBytes(HS512_BYTES).toString("base64url"),
        signOptions: { algorithm: "HS512" },
      },
      options(true, warnings),
    );

    const token = await handler.sign({ userId: 1 }, { noTimestamp: true });
    assert.deepStrictEqual(await handler.verify(token), { userId: 1 });
    assert.deepStrictEqual(warnings, []);
  });
});

describe("createJWTHandler with key files in production", () => {
  let folder: string;
  let signKey: string;
  let verifyKey: string;
  let emptyKey: string;
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });

  before(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "auth-jwt-keys-"));
    signKey = path.join(folder, "private.pem");
    verifyKey = path.join(folder, "public.pem");
    emptyKey = path.join(folder, "empty.pem");
    await writeFile(
      signKey,
      pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    await writeFile(
      verifyKey,
      pair.publicKey.export({ type: "spki", format: "pem" }),
    );
    await writeFile(emptyKey, "");
  });

  after(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("accepts a PEM key pair", async () => {
    const handler = await createJWTHandler(
      { signKey, verifyKey, signOptions: { algorithm: "RS256" } },
      options(true),
    );

    assert.ok(await handler.sign({ userId: 1 }));
  });

  it("refuses an empty verify key file, which would verify with an empty HMAC secret", async () => {
    const message = await refusal({ signKey, verifyKey: emptyKey });

    assert.ok(
      message.includes("`verifyKey` file holds no PEM or DER key"),
      message,
    );
    assert.ok(message.includes("that secret is empty"), message);
  });

  it("refuses an empty sign key file, which would sign with an empty HMAC secret", async () => {
    const message = await refusal({ signKey: emptyKey, verifyKey });

    assert.ok(
      message.includes("`signKey` file holds no PEM or DER key"),
      message,
    );
    assert.ok(message.includes("that secret is empty"), message);
  });

  it("refuses a key file of only whitespace as empty", async () => {
    const blank = path.join(folder, "blank.pem");
    await writeFile(blank, " \n\t\n");

    const message = await refusal({ signKey, verifyKey: blank });

    assert.ok(message.includes("that secret is empty"), message);
  });

  it("refuses a key file that holds a placeholder", async () => {
    const placeholder = path.join(folder, "placeholder.key");
    await writeFile(placeholder, "your-secret-key\n");

    const message = await refusal({ signKey: placeholder, verifyKey });

    assert.ok(message.includes("is a placeholder value"), message);
  });

  it("refuses a key file shorter than the HMAC algorithm requires", async () => {
    const short = path.join(folder, "short.key");
    await writeFile(short, secretOf(HS256_BYTES - 1));

    const message = await refusal({ signKey: short, verifyKey: short });

    assert.ok(message.includes(`is ${HS256_BYTES - 1} bytes long`), message);
  });

  it("accepts a key file that holds a random HMAC secret", async () => {
    const hmac = path.join(folder, "hmac.key");
    await writeFile(hmac, randomBytes(HS256_BYTES));

    const handler = await createJWTHandler(
      { signKey: hmac, verifyKey: hmac },
      options(true),
    );

    assert.ok(await handler.verify(await handler.sign("payload")));
  });

  it("refuses a public key file that is a PEM block jsonwebtoken cannot parse, whose public text would verify forged tokens", async () => {
    const armored = pair.publicKey
      .export({ type: "spki", format: "pem" })
      .toString()
      .replace(/(\n[^\n]*){2}-----END/, "\n-----END");
    const corrupt = path.join(folder, "corrupt-public.pem");
    await writeFile(corrupt, armored);

    const message = await refusal({ signKey, verifyKey: corrupt });

    assert.ok(message.includes("`verifyKey` file holds no PEM or DER key"));
    assert.ok(message.includes("a PEM block that is not a valid key"));
  });
});

describe("createJWTHandler with key files of a key pair", () => {
  let folder: string;
  let signKey: string;
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });

  before(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "auth-jwt-pair-"));
    signKey = path.join(folder, "private.pem");
    await writeFile(
      signKey,
      pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    );
  });

  after(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const unreadPublicKeys: [string, (key: KeyObject) => string][] = [
    [
      "an SSH one-line public key",
      (key) =>
        `ssh-rsa ${key.export({ type: "spki", format: "der" }).toString("base64")} user@host\n`,
    ],
    [
      "a JWK public key",
      (key) => JSON.stringify(key.export({ format: "jwk" })),
    ],
  ];

  for (const [name, encode] of unreadPublicKeys) {
    for (const production of [true, false]) {
      it(`refuses ${name} as verify key, production: ${production}`, async () => {
        const file = path.join(folder, "unread.pub");
        await writeFile(file, encode(pair.publicKey));

        await assert.rejects(
          createJWTHandler({ signKey, verifyKey: file }, options(production)),
          /holds no PEM or DER public key/,
        );
      });
    }
  }

  const derPairs = [
    {
      algorithm: "RS256",
      privateType: "pkcs8",
      publicType: "spki",
      keys: pair,
    },
    {
      algorithm: "RS256",
      privateType: "pkcs1",
      publicType: "pkcs1",
      keys: pair,
    },
    {
      algorithm: "ES256",
      privateType: "sec1",
      publicType: "spki",
      keys: generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
    },
  ] as const;

  for (const { algorithm, privateType, publicType, keys } of derPairs) {
    it(`reads a DER ${privateType} and ${publicType} pair as ${algorithm} keys`, async () => {
      const privateFile = path.join(folder, "private.der");
      const publicFile = path.join(folder, "public.der");
      const publicDer = keys.publicKey.export({
        type: publicType,
        format: "der",
      });
      await writeFile(
        privateFile,
        keys.privateKey.export({ type: privateType, format: "der" }),
      );
      await writeFile(publicFile, publicDer);
      const handler = await createJWTHandler(
        {
          signKey: privateFile,
          verifyKey: publicFile,
          signOptions: { algorithm },
        },
        options(true),
      );
      const signed = await handler.sign({ userId: 1 }, { noTimestamp: true });
      const input = ['{"alg":"HS256"}', '{"admin":true}']
        .map((part) => Buffer.from(part).toString("base64url"))
        .join(".");
      const forged = `${input}.${createHmac("sha256", publicDer).update(input).digest("base64url")}`;

      assert.deepStrictEqual(await handler.verify(signed), { userId: 1 });
      await assert.rejects(handler.verify(forged));
    });
  }
});

describe("createJWTHandler with the published default secret", () => {
  const published = "your-secret-key";

  it("refuses it in development too", async () => {
    await assert.rejects(
      createJWTHandler({ secret: published }, options(false)),
      /`your-secret-key` is published, so it counts as no secret/,
    );
  });

  it("uses the key pair set beside it", async () => {
    await assert.rejects(
      createJWTHandler(
        { secret: published, signKey: "no-sign", verifyKey: "no-verify" },
        options(false),
      ),
      { code: "ENOENT" },
    );
  });

  it("is not written into a new project by the manifest", async () => {
    const manifest = await readFile(
      path.join(__dirname, "../../package.json"),
      "utf8",
    );

    assert.doesNotMatch(manifest, /"secret"/);
  });
});

describe("createJWTHandler in development", () => {
  it("accepts the dev secret and warns once with the production refusal", async () => {
    const warnings: string[] = [];
    const handler = await createJWTHandler(
      { secret: "dev" },
      options(false, warnings),
    );

    const token = await handler.sign("payload");
    assert.strictEqual(await handler.verify(token), "payload");
    assert.strictEqual(warnings.length, 1);
    assert.ok(
      warnings[0]?.startsWith(
        "auth-jwt would refuse to start in production: its `secret` is a placeholder value",
      ),
      warnings[0],
    );
  });

  it("accepts a short secret with a warning", async () => {
    const warnings: string[] = [];
    await createJWTHandler(
      { secret: secretOf(HS256_BYTES - 1) },
      options(false, warnings),
    );

    assert.strictEqual(warnings.length, 1);
  });

  it("still throws Invalid JWT config for an empty secret", async () => {
    await assert.rejects(
      createJWTHandler({ secret: "" }, options(false)),
      /^Error: Invalid JWT config$/,
    );
  });

  it("does not warn about a safe secret", async () => {
    const warnings: string[] = [];
    await createJWTHandler(
      { secret: secretOf(HS256_BYTES) },
      options(false, warnings),
    );

    assert.deepStrictEqual(warnings, []);
  });
});
