# Vault Argon2id dependency

`Monocypher/` contains the unmodified `monocypher.c`, `monocypher.h`, and `LICENCE.md` from [Monocypher 4.0.3](https://github.com/LoupVaillant/Monocypher/releases/tag/4.0.3), commit `ab2b16dd619ad5f6979a4fbe69cfa324a6fcc35f`. The upstream release archive SHA-256 is `8cc9bc341a66249016db9bd70e9142d8d0aef9945973744b1ac05dbc55d8ee66`. The dependency is dual-licensed under CC0-1.0 or BSD-2-Clause.

`argon2id.c` is shared by the native app and the offline browser reader. It uses [RFC 9106's memory-constrained profile](https://www.rfc-editor.org/rfc/rfc9106#section-4) with 64 MiB, three passes, four lanes, a 16-byte salt, and a 32-byte output. Monocypher wipes the work area after deriving the key.

The shipped module was built with [WASI SDK 34](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-34), which is needed only to regenerate it. From the repository root, rebuild to a new file and compare the bytes.

```bash
scripts/build-vault-kdf /path/to/wasi-sdk-34.0/bin/clang /tmp/rebuilt-vault-kdf.wasm
cmp Sources/BYMYSELFCore/Resources/VaultKDF.wasm /tmp/rebuilt-vault-kdf.wasm
```

The module exposes `memory`, `__heap_base`, and `bymyself_argon2id`. It has no imported functions or runtime dependencies.
