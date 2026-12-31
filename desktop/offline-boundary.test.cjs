"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { guest, verifyWindows } = require("./offline-boundary.cjs");

const app = guest.runtime + "\\bymyself-runtime.exe";
const env = { BYMYSELF_SANDBOX: "1", BYMYSELF_INPUT_DIRECTORY: guest.input, BYMYSELF_OUTPUT_DIRECTORY: guest.output };
const identity = "WDAGUtilityAccount";
const loopback = { Loopback: [{ internal: true }] };
function ok(executable, args, options) {
  assert.equal(executable, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.deepEqual(args.slice(-3), ["-File", "C:\\Bymyself\\App\\windows-guest.ps1", "-CheckOnly"]);
  assert.ok(!options.shell && options.timeout > 0);
  return { status: 0, stdout: "BYMYSELF_SANDBOX_OK\r\n" };
}

test("Windows launch requires all guest markers and a verified OS boundary", () => {
  assert.equal(verifyWindows(app, env, identity, loopback, ok), true);
  for (const args of [
    [app, {}, identity, loopback], ["D:\\host.exe", env, identity, loopback],
    [app, { ...env, BYMYSELF_INPUT_DIRECTORY: "Z:\\private" }, identity, loopback],
    [app, env, "Owner", loopback], [app, env, identity, { Ethernet: [{ internal: false }] }],
  ]) assert.equal(verifyWindows(...args, () => assert.fail("invalid guest reached subprocess")), false);
});

test("a failed, missing, ambiguous or timed-out Windows checker keeps the vault closed", () => {
  for (const result of [{ status: 1 }, { status: null }, { status: 0, stdout: "" },
    { status: 0, stdout: "OTHER\nBYMYSELF_SANDBOX_OK" }, { status: 0, error: new Error("timeout") }]) {
    assert.equal(verifyWindows(app, env, identity, loopback, () => result), false);
  }
});
