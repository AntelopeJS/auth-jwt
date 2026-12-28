import assert from "node:assert";
import { createHmac } from "node:crypto";
import { HTTPResult } from "@antelopejs/interface-api";
import type { VerifyOptions } from "jsonwebtoken";
import { JWTHandler } from "../jwt";

const SECRET = "test-secret-key-for-jwt";
const FORBIDDEN_STATUS = 403;

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function signRaw(payload: string): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const signingInput = `${header}.${base64Url(payload)}`;
  const signature = createHmac("sha256", SECRET)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function assertForbidden(message?: string): (error: HTTPResult) => boolean {
  return (error) => {
    assert.strictEqual(error.getStatus(), FORBIDDEN_STATUS);
    if (message !== undefined) {
      assert.strictEqual(error.getBody(), message);
    }
    return true;
  };
}

describe("JWTHandler.verify payloads", () => {
  const handler = new JWTHandler({ secret: SECRET });

  it("resolves the claims object of a token it signed", async () => {
    const token = await handler.sign(
      { userId: 123, role: "admin" },
      { noTimestamp: true },
    );

    assert.deepStrictEqual(await handler.verify(token), {
      userId: 123,
      role: "admin",
    });
  });

  it("keeps the configured maxAge when a call passes it as undefined", async () => {
    const aged = new JWTHandler({
      secret: SECRET,
      verifyOptions: { maxAge: 10 },
    });
    const token = await aged.sign({ iat: Math.floor(Date.now() / 1000) - 60 });
    const call = Object.assign<VerifyOptions, object>(
      {},
      { maxAge: undefined },
    );

    await assert.rejects(
      aged.verify(token, call),
      assertForbidden("Forbidden (maxAge exceeded)"),
    );
  });

  it("resolves a signed text that looks like JSON as that text", async () => {
    const texts = ['{"role":"admin"}', "[1,2]", "null", '"abc"', '{"exp":1}'];

    for (const text of texts) {
      assert.strictEqual(await handler.verify(await handler.sign(text)), text);
      const bytes = await handler.sign(Buffer.from(text));
      assert.strictEqual(await handler.verify(bytes), text);
    }
  });

  it("does not check the audience against the content of a signed text", async () => {
    const token = await handler.sign('{"aud":"admin"}');

    await assert.rejects(
      handler.verify(token, { audience: "admin" }),
      assertForbidden("Forbidden (a text payload holds no claims)"),
    );
  });

  it("reads the claims of a token whose header has no typ", async () => {
    const input = `${base64Url('{"alg":"HS256"}')}.${base64Url('{"userId":1}')}`;
    const signature = createHmac("sha256", SECRET)
      .update(input)
      .digest("base64url");

    assert.deepStrictEqual(await handler.verify(`${input}.${signature}`), {
      userId: 1,
    });
  });

  it("applies a maxAge of 0, NaN or an empty string as a limit", async () => {
    const token = await handler.sign({
      iat: Math.floor(Date.now() / 1000) - 60,
    });

    for (const maxAge of [0, Number.NaN, ""]) {
      const configured = new JWTHandler({
        secret: SECRET,
        verifyOptions: { maxAge },
      });

      await assert.rejects(
        handler.verify(token, { maxAge }),
        assertForbidden(),
      );
      await assert.rejects(configured.verify(token), assertForbidden());
    }
  });

  it("resolves a string payload as the string", async () => {
    const token = await handler.sign("plain-data");

    assert.strictEqual(await handler.verify(token), "plain-data");
  });

  it("answers 403 for a validly signed JSON array payload", async () => {
    const token = signRaw(JSON.stringify([1, 2]));

    await assert.rejects(
      handler.verify(token),
      assertForbidden("Forbidden (the payload is not a JSON object)"),
    );
  });

  it("answers 403 for a validly signed JSON null payload", async () => {
    const token = signRaw("null");

    await assert.rejects(
      handler.verify(token),
      assertForbidden("Forbidden (the payload is not a JSON object)"),
    );
  });

  it("answers 403 for a validly signed payload that is not JSON", async () => {
    const token = signRaw("not-json");

    await assert.rejects(handler.verify(token), assertForbidden());
  });

  it("signs a payload whose time claims are undefined", async () => {
    const token = await handler.sign(
      { userId: 1, exp: undefined, iat: undefined, nbf: undefined },
      { noTimestamp: true },
    );

    assert.deepStrictEqual(await handler.verify(token), { userId: 1 });
  });

  it("rejects an empty payload, whose token would not verify", async () => {
    for (const payload of ["", Buffer.alloc(0)]) {
      await assert.rejects(handler.sign(payload), /the payload is empty/);
    }
  });

  it("answers 403 for a token signed with another secret", async () => {
    const token = await new JWTHandler({ secret: "other-secret" }).sign({
      userId: 1,
    });

    await assert.rejects(handler.verify(token), assertForbidden());
  });
});
