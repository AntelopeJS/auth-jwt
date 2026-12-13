# Playground

A local AntelopeJS project for trying `@antelopejs/auth-jwt` while you change it. `antelope.config.ts` loads three modules: `auth-jwt` from the parent folder with the secret `dev`, `@antelopejs/api` from npm with one HTTP server on port `5010`, and `playground` from this folder.

## Run it

From the repository root, run the project in watch mode:

```bash
pnpm dev
```

`pnpm dev` runs `ajs project dev -w -p playground`. Set `JWT_SECRET` to replace the `dev` secret. The module accepts `dev` only in development: it logs a warning that production would refuse it, as the [production secrets](../README.md#production-secrets) section of the module README describes.

## What it checks

When it starts, the `playground` module in `src/index.ts` signs a payload with `SignRaw`, validates the token with `ValidateRaw`, and compares the claims with the payload. It then changes the token and checks that `ValidateRaw` refuses it. It logs each result at debug level.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                      | Supported                 | Tested with               |
| ---------------------------- | ------------------------- | ------------------------- |
| `@antelopejs/interface-api`  | `~0.4.0`                  | `0.4.0`                   |
| `@antelopejs/interface-auth` | `0.2.3-next.123.g7b9a01a` | `0.2.3-next.123.g7b9a01a` |
| `@antelopejs/interface-core` | `~0.5.1`                  | `0.5.4`                   |

<!-- antelopejs-docs-compat:end -->
