const vaultArgon2id = (() => {
  const workspaceBytes = 64 * 1024 * 1024;
  const pageBytes = 64 * 1024;
  let compiledModule;

  return async function derive(password, salt) {
    if (salt.byteLength !== 16) throw new Error("Invalid vault salt.");
    compiledModule ??= WebAssembly.compile(Uint8Array.from(atob("{{ARGON2_WASM}}"), byte => byte.charCodeAt(0)));
    const { exports } = await WebAssembly.instantiate(await compiledModule);
    const { memory, __heap_base: heapBase, bymyself_argon2id: argon2id } = exports;
    const workspace = Math.ceil(heapBase.value / 8) * 8;
    const passwordOffset = workspace + workspaceBytes;
    const saltOffset = passwordOffset + password.byteLength;
    const keyOffset = saltOffset + salt.byteLength;
    const end = keyOffset + 32;
    const pages = Math.ceil((end - memory.buffer.byteLength) / pageBytes);
    if (pages > 0) memory.grow(pages);
    const bytes = new Uint8Array(memory.buffer);
    try {
      bytes.set(password, passwordOffset);
      bytes.set(salt, saltOffset);
      argon2id(keyOffset, workspace, passwordOffset, password.byteLength, saltOffset);
      return bytes.slice(keyOffset, end);
    } finally {
      bytes.fill(0, workspace, end);
    }
  };
})();
