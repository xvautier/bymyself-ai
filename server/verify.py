#!/usr/bin/env python3
"""Verify a packaged Server release with a temporary localhost instance and synthetic data."""
import argparse
import hashlib
import http.client
import json
from pathlib import Path
import platform
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import time


def verify_home(address, owner, request):
    """Run only against the temporary loopback server started by verify()."""
    empty = request("POST", "/api/contexts", {"name": "No entries", "level": "personal"}, owner, 201)["context"]
    orchard = request("POST", "/api/contexts", {"name": "Orchard", "level": "personal"}, owner, 201)["context"]
    another = request("POST", "/api/contexts", {"name": "Trail Guide", "level": "open"}, owner, 201)["context"]
    project = "/api/contexts/" + orchard["id"]
    other = "/api/contexts/" + another["id"]
    request("POST", other + "/entries", {"text": "The public maple trail reopened."}, owner, 201)
    request("PATCH", other, {"published": True}, owner)
    request("POST", project + "/entries", {"text": "The oldest entry mentions kumquats."}, owner, 201)
    for i in range(46):
        request("POST", project + "/entries", {"text": "Reference " + str(i)}, owner, 201)
    for title, text in (("Release plan", "We decided to ship the mobile app on Friday."),
                        ("Release date", "We moved the mobile release to Monday because offline sync failed on older phones.")):
        request("POST", project + "/entries", {"title": title, "text": text}, owner, 201)
    source = request("POST", project + "/sources", {"name": "Orchard QA", "origin": "Synthetic notes",
                                                   "kind": "jsonl", "authorized": True}, owner, 201)
    for i, text in enumerate(["Offline sync passed on the new phone.", "The older phone still needs a second test."]):
        request("POST", "/api/ingest/" + source["source"]["id"], {"external_id": str(i), "text": text}, source["token"], 201)
    # The randomly generated fixture credential is passed only on stdin, never as an argument.
    check = subprocess.run(["node", "-e", HOME_UI], input=json.dumps({"address": address, "owner": owner,
                           "orchard": orchard["id"], "other": another["id"], "empty": empty["id"]}), text=True,
                           capture_output=True, timeout=100)
    if check.returncode:
        raise RuntimeError("Server Home check failed. " + check.stderr[:900])
    if request("GET", project, token=owner)["context"]["entry_count"] != 51:
        raise RuntimeError("A temporary Home action unexpectedly changed the context.")


HOME_UI = r"""
"use strict";
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {address, owner, orchard, other, empty} = JSON.parse(require("fs").readFileSync(0, "utf8"));
async function main() {
  const browser = await chromium.launch({executablePath:process.env.BYMYSELF_TEST_CHROMIUM});
  try {
    const ctx = await browser.newContext({serviceWorkers:"block", reducedMotion:"reduce"});
    const errors = [], requests = [];
    await ctx.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== address) { errors.push("Unexpected remote request"); return route.abort(); }
      requests.push(request.method() + " " + url.pathname);
      return route.continue();
    });
    const session = await ctx.request.post(address + "/api/login", {data:{token:owner}});
    assert.equal(session.status(), 200);
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => {
      window.testCopies = [];
      Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.testCopies.push(text)}});
    });
    const at = selector => page.locator(selector);
    const text = selector => at(selector).innerText();
    const go = id => page.goto(address + "/#context=" + id);
    const noOverflow = async width => {
      await page.setViewportSize({width,height:850});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), "Overflow at "+width+" px");
    };
    const ask = async question => {
      await at("#ct-question").fill(question);
      await at("#ct-question").press("Enter");
      await at(".ct-prompt").filter({hasText:question}).waitFor();
    };
    await go(empty);
    await at("#context-home").filter({hasText:"No entries in this context yet"}).waitFor();
    assert.equal(await at(".ct-idea").count(),0);
    assert.equal(await at("#ct-question").count(),0);
    assert.match(await text("#home-count"), /0 of 0/);
    await go(orchard);
    await at("#ct-question:enabled").waitFor();
    assert.match(await text("#home-count"), /50 of 51/);
    assert.match(await text("#home-count"), /Older entries excluded/);
    assert.doesNotMatch(await text("#workspace"), /maple trail|kumquats/);
    await at("#home-more").click();
    await at("#home-count").filter({hasText:"51 of 51"}).waitFor();
    await at("#ct-question:enabled").waitFor();
    assert.ok(await at("#home-more").isHidden());
    await noOverflow(390);
    const before = requests.length;
    await ask("Why did we move the release?");
    const claim = at(".ct-claim").filter({hasText:"because offline sync failed"}).first();
    await claim.locator(".ct-cite").first().click();
    assert.equal(await text(".ct-source mark"), "We moved the mobile release to Monday because offline sync failed on older phones.");
    await at(".ct-source .ct-close").click();
    await ask("What still needs testing?");
    assert.match(await text(".ct-stream"), /older phone/i);
    await noOverflow(1050);
    await at(".ct-inspect").filter({hasText:"Review"}).first().waitFor();
    await page.getByRole("button",{name:"Review Orchard QA", exact:true}).click();
    assert.ok(await at(".ct-accept").isDisabled());
    assert.equal(await at(".ct-choice").count(),2);
    await at(".ct-choice input").first().check();
    await at(".ct-accept").click();
    await at(".ct-review-place").click();
    await at("#ct-next-step").fill("Check the older phone.");
    await at(".ct-save-place").click();
    await at(".ct-step").filter({hasText:"Check the older phone."}).waitFor();
    await at(".ct-handoff-open").click();
    assert.ok(await at(".ct-copy").isDisabled());
    await at(".ct-handoff .ct-choice input").first().check();
    await at("#ct-approved").check();
    const preview = await at("#ct-preview").inputValue();
    assert.doesNotMatch(preview,/maple trail|kumquats/);
    await at("#ct-preview").fill(preview + " Check again before launch.");
    assert.ok(!await at("#ct-approved").isChecked());
    assert.ok(await at(".ct-copy").isDisabled());
    assert.deepEqual(await page.evaluate(()=>window.testCopies),[]);
    await at("#ct-approved").check();
    await at(".ct-copy").click();
    assert.deepEqual(await page.evaluate(()=>window.testCopies),[preview + " Check again before launch."]);
    assert.equal(requests.length,before,"Local actions sent data to Server");
    await at(".ct-handoff .ct-close").click();
    await at("#home-refresh").click();
    await at(".ct-step").filter({hasText:"Check the older phone."}).waitFor();
    await at(".ct-handoff-open").click();
    await at(".ct-handoff .ct-choice input").first().check();
    await at("#ct-approved").check();
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
    });
    assert.equal(await at(".ct-dialog").count(),0);
    assert.equal(await at("#context-home").textContent(),"");
    assert.equal(await at("#entry-list").textContent(),"");
    await at("#welcome-action").click();
    await at("#ct-question:enabled").waitFor();
    assert.equal(await at(".ct-step").count(),0);
    await ask("Why did we move the release?");
    await at(".ct-handoff-open").click();
    await at(".ct-handoff .ct-choice input").first().check();
    await at("#ct-approved").check();
    await go(other);
    await at("#context-name").filter({hasText:"Trail Guide"}).waitFor();
    await at("#ct-question:enabled").waitFor();
    assert.doesNotMatch(await text("#workspace"), /Orchard|older phone|kumquats/);
    assert.equal(await at(".ct-dialog").count(),0);
    assert.equal(await at("#ct-approved").count(),0);
    await at("#logout-button").click();
    await at("#login-button").waitFor();
    await at("#ct-question:enabled").waitFor();
    assert.equal(await text("#context-role"),"Public reader");
    assert.match(await text("#home-count"), /1 of 1 entry loaded/);
    assert.equal(await at(".ct-idea").count(),0);
    assert.ok(await at('[data-view="sharing"]').isHidden());
    await ask("What reopened?");
    assert.match(await text(".ct-stream"), /maple trail/);
    await go(orchard);
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    assert.equal(await at(".ct-dialog").count(),0);
    assert.equal(await at("#context-home").textContent(),"");
    assert.equal(await at("#entry-list").textContent(),"");
    // A tab can remain open while credentials or grants change elsewhere.
    // The old document must contain no readable entries, drafts, handles or
    // management data during a pause or the verification round trip.
    const login = async token => {
      const result = await ctx.request.post(address + "/api/login",{data:{token}});
      assert.equal(result.status(),200);
      await page.reload();
      await at("#ct-question:enabled").waitFor();
    };
    const scrubbed = async (account="") => {
      assert.ok(await at("#workspace").isHidden());
      assert.equal(await at("#session-name").textContent(),account);
      for (const id of ["context-name","context-description","entry-list","context-home",
                        "people-list","source-list","grant-list","grant-person","secret-message",
                        "delete-name","confirm-message"]) assert.equal(await at("#"+id).textContent(),"",id);
      assert.equal(await at("#entry-form input").inputValue(),"");
      assert.equal(await at("#entry-form textarea").inputValue(),"");
      assert.equal(await at("#source-form [name=origin]").inputValue(),"");
      assert.equal(await at("#new-token").inputValue(),"");
      assert.equal(await at("dialog[open]").count(),0);
      assert.equal(await at("#export").getAttribute("href"),null);
      assert.doesNotMatch(await page.title(),/Orchard/);
      assert.doesNotMatch(await at("body").textContent(),/Orchard|offline sync failed|private fixture|kumquats/);
    };
    const pause = async () => {
      await page.evaluate(()=>{
        Object.defineProperty(document,"hidden",{configurable:true,value:true});
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await scrubbed();
      assert.equal(await at("#context-list").textContent(),"");
    };
    const resume = () => page.evaluate(()=>{
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const compose = async () => {
      await at('[data-view="entries"]').click();
      if (!await at("#entry-compose").evaluate(el=>el.open)) await at("#entry-compose summary").click();
      await at("#entry-form input").fill("private fixture title");
      await at("#entry-form textarea").fill("private fixture body");
    };
    const heldResponse = async path => {
      await page.evaluate(target=>{
        const request=window.fetch;
        window.fetch=async function(input,options) {
          const response=await request(input,options);
          const match = target.endsWith("?before=") ? String(input).startsWith(target) : String(input)===target;
          if (!match) return response;
          window.fetch=request;
          await new Promise(resolve=>{window.releaseResponse=resolve;});
          return response;
        };
      },path);
    };
    const release = async () => {
      await page.evaluate(()=>{window.releaseResponse(); delete window.releaseResponse;});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    };
    await login(owner);
    await compose();
    await pause();
    await heldResponse("/api/contexts/"+orchard);
    await resume();
    await page.waitForFunction(()=>!!window.releaseResponse);
    await scrubbed();
    assert.equal(await at("#context-list").textContent(),"");
    await release();
    await at("#entries-panel").waitFor();
    assert.equal(await at("#entry-form textarea").inputValue(),"private fixture body");
    assert.equal(await at("#entry-form input").inputValue(),"private fixture title");
    // The same account in a new session cannot inherit the prior draft.
    await pause();
    assert.equal((await ctx.request.post(address+"/api/login",{data:{token:owner}})).status(),200);
    await resume();
    await at("#ct-question:enabled").waitFor();
    assert.equal(await at("#entry-form textarea").inputValue(),"");

    await at('[data-view="sources"]').click();
    await at("#source-list").filter({hasText:"Orchard QA"}).waitFor();
    await at("#source-form [name=origin]").fill("private fixture endpoint");
    await at("#source-form [name=authorized]").check();
    await pause();
    await resume();
    await at("#source-list").filter({hasText:"Orchard QA"}).waitFor();
    assert.ok(!await at("#source-form [name=authorized]").isChecked());
    assert.equal(await at("#source-form [name=origin]").inputValue(),"");
    await at('[data-view="sharing"]').click();
    await at("#grant-list li").first().waitFor();
    await at("#manage-people").click();
    await at("#people-list li").first().waitFor();
    await at("#person-form input").fill("private fixture member");
    await at("#person-form button").click();
    await at("#secret-dialog[open]").waitFor();
    assert.equal((await at("#new-token").inputValue()).length,43);
    await pause();
    await resume();
    await at("#grant-list li").first().waitFor();
    assert.equal(await at("#new-token").inputValue(),"");
    assert.equal(await at("dialog[open]").count(),0);
    await at("#delete-context").click();
    await at("#delete-form input").fill("Orchard");
    await pause();
    await resume();
    await at("#grant-list li").first().waitFor();
    assert.equal(await at("#delete-form input").inputValue(),"");
    assert.equal(await at("#delete-name").textContent(),"");

    await compose();
    const second = await ctx.newPage();
    await second.goto(address+"/#context="+other);
    await second.click("#logout-button");
    await second.locator("#login-button").waitFor();
    await page.bringToFront();
    await pause();
    await resume();
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    assert.equal((await ctx.request.get(address+"/api/contexts/"+orchard)).status(),404);
    assert.doesNotMatch(await text("#context-list"),/Orchard/);
    await scrubbed();
    await second.close();

    // No delayed body may repopulate the workspace after access loss.
    await login(owner);
    await heldResponse("/api/contexts/"+orchard+"/sources");
    await at('[data-view="sources"]').click();
    await page.waitForFunction(()=>!!window.releaseResponse);
    await pause();
    await release();
    await scrubbed();
    await resume();
    await at("#source-list").filter({hasText:"Orchard QA"}).waitFor();
    await heldResponse("/api/users");
    await at("#people-button").click();
    await page.waitForFunction(()=>!!window.releaseResponse);
    await pause();
    await release();
    await scrubbed();
    await resume();
    await at("#source-list").filter({hasText:"Orchard QA"}).waitFor();

    // A token can be created by the server before the browser receives
    // the response. Never show a delayed credential after suspension.
    await at("#people-button").click();
    await at("#people-list li").first().waitFor();
    await heldResponse("/api/users");
    await at("#person-form input").fill("Delayed fixture token");
    await at("#person-form button").click();
    await page.waitForFunction(()=>!!window.releaseResponse);
    await pause();
    await release();
    await scrubbed();
    await resume();
    await at("#source-list").filter({hasText:"Orchard QA"}).waitFor();
    assert.equal(await at("#new-token").inputValue(),"");
    assert.equal(await at("dialog[open]").count(),0);
    await at('[data-view="home"]').click();
    await at("#ct-question:enabled").waitFor();
    await heldResponse("/api/contexts/"+orchard+"?before=");
    await at("#home-more").click();
    await page.waitForFunction(()=>!!window.releaseResponse);
    await go(other);
    await at("#context-name").filter({hasText:"Trail Guide"}).waitFor();
    await release();
    assert.doesNotMatch(await at("#workspace").textContent(),/Orchard|kumquats|offline sync failed/);
    await go(orchard);
    await at("#ct-question:enabled").waitFor();

    // Simulate an administrator changing grants from another client.
    const ownerHeaders = {Authorization:"Bearer "+owner};
    const fresh = await ctx.request.post(address+"/api/users",{headers:ownerHeaders,data:{name:"Temporary writer"}});
    assert.equal(fresh.status(),201);
    const person = await fresh.json();
    const grants = address+"/api/contexts/"+orchard+"/grants";
    const grant = role => ctx.request.post(grants,{headers:ownerHeaders,data:{user_id:person.user.id,role}});
    assert.equal((await grant("contributor")).status(),200);
    await login(person.token);
    await compose();
    await pause();
    assert.equal((await grant("reader")).status(),200);
    await resume();
    await at("#context-role").filter({hasText:"Reader"}).waitFor();
    assert.equal(await at("#entry-form textarea").inputValue(),"");
    assert.ok(await at("#entry-compose").isHidden());
    assert.ok(await at('[data-view="sources"]').isHidden());
    assert.equal((await ctx.request.delete(grants+"/"+person.user.id,{headers:ownerHeaders})).status(),200);
    await at('[data-view="entries"]').click();
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    // This sign-in remains valid. Only the selected context was revoked.
    await scrubbed("Temporary writer");
    // Losing access during pagination must also purge the cached sidebar.
    assert.equal((await grant("reader")).status(),200);
    await page.reload();
    await at("#ct-question:enabled").waitFor();
    assert.equal((await ctx.request.delete(grants+"/"+person.user.id,{headers:ownerHeaders})).status(),200);
    await at("#home-more").click();
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    await scrubbed();
    // A save attempted after a role change fails closed on HTTP 403.
    assert.equal((await grant("contributor")).status(),200);
    await page.reload();
    await at("#ct-question:enabled").waitFor();
    await compose();
    assert.equal((await grant("reader")).status(),200);
    await at("#entry-form button").click();
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    await scrubbed();
    // The real second-tab logout event must clear an already visible,
    // authenticated document even without a visibilitychange event.
    await login(owner);
    await compose();
    const logout = await ctx.newPage();
    await logout.goto(address+"/#context="+other);
    await logout.click("#logout-button");
    await logout.locator("#ct-question").waitFor();
    await at("#welcome-title").filter({hasText:"Context unavailable"}).waitFor();
    await scrubbed();
    await logout.close();
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
"""


def verify(archive, folder, ui=False, previous=None):
    data = folder / "data"
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    address = f"http://127.0.0.1:{port}"

    def request(method, route, body=None, token=None, expected=200):
        headers = {"Authorization": "Bearer " + token} if token else {}
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode()
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            connection.request(method, route, payload, headers)
            response = connection.getresponse()
            content = response.read()
            if response.status != expected:
                raise RuntimeError(f"{method} {route} returned {response.status}, expected {expected}.")
            return json.loads(content) if response.getheader("Content-Type", "").startswith("application/json") else content
        finally:
            connection.close()

    def start(package=archive):
        process = subprocess.Popen([sys.executable, str(package), "--data-dir", str(data), "--port", str(port)],
                                   stdout=subprocess.DEVNULL)
        try:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError("The packaged server exited during startup.")
                try:
                    if request("GET", "/health") == b"ok\n":
                        return process
                except OSError:
                    pass
                time.sleep(0.05)
            raise RuntimeError("Server startup timed out.")
        except BaseException:
            stop(process)
            raise

    def stop(process):
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    version = subprocess.check_output([sys.executable, str(archive), "--version"], text=True).strip()
    if previous:
        previous_hash = hashlib.sha256(previous.read_bytes()).hexdigest()
        previous_version = {
            "22e4e784f0a42d005758e22e65bf589bebee0616230a053d663a319a5d52c7d9":"0.1.0",
            "d11fb97db0adc4cfc6ea7d2296d0fca1e2d9b534f03380d2615fc4e01d368694":"0.2.0",
        }.get(previous_hash)
        if not previous_version:
            raise RuntimeError("Upgrade fixture requires the verified public Server 0.1.0 or 0.2.0 package.")
        process = start(previous)
        try:
            original_owner = (data / "owner-token").read_text().strip()
            project = request("POST", "/api/contexts", {"name": "Old notes", "level": "personal"},
                              original_owner, 201)["context"]
            old_route = "/api/contexts/" + project["id"]
            request("POST", old_route + "/entries", {"text": "We chose to retain the archived plan."}, original_owner, 201)
            old_reader = request("POST", "/api/users", {"name": "Original reader"}, original_owner, 201)
            request("POST", old_route + "/grants", {"user_id": old_reader["user"]["id"], "role": "reader"},
                    original_owner)
        finally:
            stop(process)
    process = start()
    try:
        if previous:
            request("GET", old_route, expected=404)
            for token, author in [(old_reader["token"], 0), (original_owner, 1)]:
                record = request("GET", old_route, token=token)["entries"][0]
                if record["text"] != "We chose to retain the archived plan." or record["authored"] != author:
                    raise RuntimeError("Record or authorship changed during the Server upgrade.")
            request("POST", old_route + "/entries", {"text": "Still read-only"}, old_reader["token"], 403)
        for route in ("/", "/styles.css", "/app.js", "/icon.png", "/continuity.js", "/continuity.css"):
            if not request("GET", route):
                raise RuntimeError("Missing packaged console resource " + route)
        classifier = "/bymyself.ai-portable.html"
        with ZipFile(archive) as package:
            blank = package.read("static" + classifier)
        if (request("GET", classifier) != blank or b'id="classification-model"' not in blank
                or b'id="model-activity"' not in blank or b'const ProjectMatch =' not in blank
                or b'Find related chats' not in blank):
            raise RuntimeError("The packaged offline classifier is missing or differs from its archive.")
        owner = (data / "owner-token").read_text().strip()
        if ui:
            verify_home(address, owner, request)
        context = request("POST", "/api/contexts", {"name": "Fixture", "level": "family"}, owner, 201)["context"]
        route = "/api/contexts/" + context["id"]
        request("GET", route, expected=404)
        user = request("POST", "/api/users", {"name": "Fixture reader"}, owner, 201)
        request("POST", route + "/grants", {"user_id": user["user"]["id"], "role": "reader"}, owner)
        source = request("POST", route + "/sources", {"name": "Fixture updates", "origin": "Local test",
                         "kind": "jsonl", "authorized": True}, owner, 201)
        rows = folder / "events.jsonl"
        rows.write_text('{"external_id":"fixture-1","text":"Library opens at nine."}\n')
        token_file = folder / "source-token"
        token_file.touch(mode=0o600)
        token_file.write_text(source["token"])
        command = [sys.executable, str(archive), "connect", "jsonl", "--server", address,
                   "--source", source["source"]["id"], "--token-file", str(token_file), "--file", str(rows),
                   "--state-dir", str(folder / "cursor"), "--once"]
        for _ in range(2):
            subprocess.run(command, stdout=subprocess.DEVNULL, check=True)
        record = json.loads(request("GET", route + "/export", token=user["token"]))
        if (record.get("bymyself_entry") != 1 or "From Fixture updates\nLocal test\n" not in record["content"]
                or not record["content"].endswith("\n\nLibrary opens at nine.") or record["origin"] != "Local test"):
            raise RuntimeError("Unexpected contents or provenance in the JSON Lines export.")
        request("GET", route + "/export", expected=404)
        if request("GET", classifier, token=user["token"]) != blank or owner.encode() in blank:
            raise RuntimeError("The offline classifier download must remain independent of context and credentials.")
        request("POST", route + "/entries", {"text": "Read-only test"}, user["token"], 403)
        request("PATCH", route + "/level", {"level": "open"}, owner)
        request("GET", route, expected=404)
        request("PATCH", route, {"published": True}, owner)
        request("GET", route + "/export")
        request("PATCH", route, {"published": False}, owner)
        request("GET", route, expected=404)
    finally:
        stop(process)
    process = start()
    try:
        if len(request("GET", route, token=user["token"])["entries"]) != 1:
            raise RuntimeError("The context did not survive restart or duplicate suppression failed.")
    finally:
        stop(process)
    return {"version": version, "artifactSHA256": hashlib.sha256(archive.read_bytes()).hexdigest(),
            "system": platform.system(), "architecture": platform.machine(), "python": platform.python_version(),
            "verified": [*([previous_version + " upgrade, reader grants and author isolation"] if previous else []), "console assets", "continuity resources", *(["isolated context home UI", "session and role isolation across tab changes"] if ui else []),
                         "blank offline classifier", "private context", "named reader", "source registration",
                         "JSONL ingestion and retry", "export provenance", "read-only permissions",
                         "explicit publication", "withdrawal", "restart persistence"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--previous", type=Path, help="Exercise a synthetic upgrade from a verified Server 0.1.0 or 0.2.0 archive")
    parser.add_argument("--ui", action="store_true", help="Also run the isolated Playwright UI check with Node.js")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="bymyself-server-verify-") as directory:
        print(json.dumps(verify(args.archive.resolve(), Path(directory), args.ui, args.previous), indent=2))
