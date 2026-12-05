import { ImplementInterface } from "@antelopejs/interface-core";
import { Logging } from "@antelopejs/interface-core/logging";
import { GetRuntimeInfo } from "@antelopejs/interface-core/runtime";

import {
  createJWTHandler,
  type JWTHandler,
  type JWTHandlerConfig,
} from "./jwt";

const JWTHandlerNotInitializedError = "JWT handler is not initialized";

let auth: JWTHandler | undefined;

export async function construct(config: JWTHandlerConfig): Promise<void> {
  const { dev } = await GetRuntimeInfo();
  auth = await createJWTHandler(config, {
    production: !dev,
    warn: (message) => Logging.Warn(message),
  });
  void ImplementInterface(
    await import("@antelopejs/interface-auth"),
    await import("./implementations/auth"),
  );
}

export function getJWTHandler(): JWTHandler {
  if (!auth) {
    throw new Error(JWTHandlerNotInitializedError);
  }

  return auth;
}

export function destroy(): void {
  auth = undefined;
}

export function start(): void {}

export function stop(): void {}
