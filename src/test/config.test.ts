import assert from "node:assert";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { JWTHandler, type JWTHandlerConfig } from "../jwt";

const INVALID_CONFIG = /^Error: Invalid JWT config$/;

describe("JWTHandler config", () => {
  const rejected: [string, JWTHandlerConfig][] = [
    ["an empty secret", { secret: "" }],
    ["an empty sign key path", { signKey: "", verifyKey: "verify.pem" }],
    ["an empty verify key path", { signKey: "sign.pem", verifyKey: "" }],
  ];

  for (const [name, config] of rejected) {
    it(`throws Invalid JWT config for ${name}`, () => {
      assert.throws(() => new JWTHandler(config), INVALID_CONFIG);
    });
  }

  it("uses the key pair when the secret is empty", async () => {
    const handler = new JWTHandler({
      secret: "",
      signKey: "missing-sign.pem",
      verifyKey: "missing-verify.pem",
    });

    await assert.rejects(handler.loadKeys(), { code: "ENOENT" });
  });
});

describe("published type declarations", () => {
  it("keep the TSDoc that editors show", async () => {
    const declarations = await readFile(
      path.join(__dirname, "../jwt.d.ts"),
      "utf8",
    );

    assert.match(declarations, /Builds the handler and reads its key files/);
  });
});
