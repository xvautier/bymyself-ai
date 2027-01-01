"""Offline coverage of release transition, static cards and Server metadata. All fixture payloads are fictional."""
import argparse
import copy
import hashlib
import itertools
import json
from pathlib import Path
import runpy
import tempfile
import unittest

prepare = runpy.run_path(str(Path(__file__).with_name("prepare-continuity-site")))
gate = prepare["gate"]
verify = gate["verify"]
repo = gate["REPOSITORY"]
base = gate["CONTINUITY_COMMIT"]
version = gate["CURRENT"]
head = "a" * 40
prefix = f"{repo}/releases/download/v{version}/"
site = Path(__file__).resolve().parents[1] / "site"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def download(path, **fields):
    return dict(status="available", version=version, url=prefix + path.name, sha256=digest(path.read_bytes()), **fields)


def public(tag, directory):
    return dict(tag_name=tag, html_url=repo + "/releases/tag/" + tag, published_at="fixture",
                draft=False, immutable=True, target_commitish=head, assets=[
                    dict(name=path.name, browser_download_url=f"{repo}/releases/download/{tag}/{path.name}",
                         state="uploaded", size=path.stat().st_size, digest="sha256:" + digest(path.read_bytes()))
                    for path in sorted(directory.iterdir())])


def fixture(root, enabled=("macos", "linux")):
    vault = root / "vault-assets"
    server = root / "server-assets"
    vault.mkdir()
    server.mkdir()
    for file in ("bymyself.ai-source.zip", "bymyself.ai-portable.zip", *gate["NAMES"].values()):
        (vault / file).write_bytes(f"Rehearsal only. {file}".encode())
    (server / gate["SERVER_NAME"]).write_bytes(b"Rehearsal only. No executable.")
    (server / "SHA256SUMS.txt").write_text(f"{prepare['sha'](server / gate['SERVER_NAME'])}  {gate['SERVER_NAME']}\n")
    review = dict(repository=repo, version=version, releaseNotes=f"{repo}/releases/tag/v{version}",
                  fromRevision=f"{repo}/tree/{base}", toRevision=f"{repo}/tree/{head}",
                  comparison=f"{repo}/compare/{base}...{head}")
    history = json.loads((site / "releases.json").read_bytes())["reviews"]
    manifest = dict(review=review, reviews={**history, version:review},
                    source=download(vault / "bymyself.ai-source.zip"),
                    portable=download(vault / "bymyself.ai-portable.zip", distribution="browser"), platforms={})
    for key, filename in gate["NAMES"].items():
        item = download(vault / filename)
        if key in ("linux", "windows"):
            item.update(distribution="desktop", architecture="x64",
                        isolation="seccomp" if key == "linux" else "windows-sandbox")
        manifest["platforms"][key] = item if key in enabled else {"status":"unavailable"}
        if key not in enabled:
            (vault / filename).unlink()
    (vault / "release-manifest.json").write_text(json.dumps(manifest))
    prepare["render"](vault, server, head, root / "site")
    release = public(f"v{version}", vault)
    backend = public(gate["SERVER_TAG"], server)
    (root / "public-release.json").write_text(json.dumps(release))
    (root / "public-server.json").write_text(json.dumps(backend))
    return release, backend


class DownloadTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.site = self.root / "site"
        self.app, self.server = fixture(self.root)
        self.manifest = json.loads((self.site / "releases.json").read_bytes())

    def test_any_verified_subset(self):
        for selection in itertools.product((False, True), repeat=3):
            with self.subTest(selection=selection), tempfile.TemporaryDirectory() as private:
                root = Path(private)
                selected = [key for key, active in zip(gate["NAMES"], selection) if active]
                app, server = fixture(root, selected)
                self.assertEqual(verify(root / "site", app, server), f"v{version}")
                self.assertEqual((root / "site/releases.json").read_bytes(),
                                 (root / "vault-assets/release-manifest.json").read_bytes())

    def test_reject_bad_release_metadata(self):
        with self.assertRaisesRegex(ValueError, "Server"):
            verify(self.site, self.app)
        for role in (0, 1):
            for changes in ({"immutable": False}, {"draft": True}, {"target_commitish": "main"},
                            {"published_at":None}, {"assets": []}, {"tag_name": "v0.8.1"}):
                with self.subTest(role=role,changes=changes), self.assertRaises((KeyError, ValueError)):
                    pair = copy.deepcopy([self.app, self.server])
                    pair[role].update(changes)
                    verify(self.site, *pair)
            for index in range(len([self.app,self.server][role]["assets"])):
                pair = copy.deepcopy([self.app,self.server])
                pair[role]["assets"][index]["digest"] = "sha256:" + "b" * 64
                with self.assertRaises(ValueError):
                    verify(self.site, *pair)

    def test_reject_stale_or_unreviewed_html(self):
        path = self.site / "index.html"
        html = path.read_text()
        portable = self.manifest["portable"]
        for description, changed in {
            "swapped URL": html.replace(portable["url"], self.manifest["source"]["url"]),
            "wrong hash": html.replace(portable["sha256"], "f" * 64),
            "wrong deep link": html.replace(f"download-source-{version}", "download-source-0.9.0"),
            "stale release notes": html.replace(f"/tag/v{version}", "/tag/v0.9.0"),
            "missing card": html[:html.rindex("<article")],
            "duplicate card": html + html[html.rindex("<article"):],
            "unavailable download": html.replace('data-platform="portable"', 'data-platform="windows"'),
            "extra link": html + '<a href="https://example.com/extra.zip">ZIP</a>',
            "extra Server": html + '<a href="https://example.com/extra.pyz">PYZ</a>',
            "wrong Server commit": html.replace(head,"b" * 40),
            "old Server": html.replace(gate["SERVER_TAG"],"server-v0.2.0"),
            "old hero": html.replace(f"Download {version} beta","Download 0.9.0 beta"),
        }.items():
            with self.subTest(description=description), self.assertRaises(ValueError):
                path.write_text(changed)
                verify(self.site, self.app, self.server)

    def test_checked_in_downloads_match_the_manifest(self):
        gate["verify_page"]((site / "index.html").read_text(), json.loads((site / "releases.json").read_bytes()))

    def test_reject_unsafe_downloads(self):
        for platform, changes in (("source", {"sha256": "f" * 64}), ("portable", {"distribution": "desktop"}),
                                  ("portable", {"url": "https://example.com/reader.zip"})):
            manifest = copy.deepcopy(self.manifest)
            manifest[platform].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                (self.site / "releases.json").write_text(json.dumps(manifest))
                verify(self.site)
        self.manifest["platforms"]["windows"]["url"] = prefix + "bymyself.ai-Windows-x64.zip"
        with self.assertRaises(ValueError):
            (self.site / "releases.json").write_text(json.dumps(self.manifest))
            verify(self.site)

    def test_reject_changed_source_or_commercial_content(self):
        path = self.site / "trust.html"
        trust = path.read_text()
        path.write_text(trust + "mailto:contact@bymyself.ai")
        with self.assertRaises(ValueError):
            verify(self.site)
        path.write_text(trust)
        (self.site / "source/BYMYSELF.ai-source.zip").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            verify(self.site)

    def test_refuse_unreviewed_transition(self):
        for revision in ("0.8.1", "0.9.0", version):
            manifest = copy.deepcopy(self.manifest)
            manifest["reviews"][revision]["fromRevision"] = repo + "/tree/" + "b" * 40
            if revision == version:
                manifest["review"] = manifest["reviews"][revision]
            (self.site / "releases.json").write_text(json.dumps(manifest))
            with self.assertRaises(ValueError):
                verify(self.site)
        manifest = copy.deepcopy(self.manifest)
        manifest["review"] = manifest["reviews"]["0.8.1"]
        (self.site / "releases.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "exact published 0.8.1"):
            verify(self.site)

    def test_older_release_cannot_use_candidate_assets(self):
        manifest = copy.deepcopy(self.manifest)
        manifest["review"] = manifest["reviews"]["0.9.0"]
        (self.site / "releases.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "exact published 0.9.0"):
            verify(self.site)
        wrong = copy.deepcopy(self.server)
        wrong["tag_name"] = "server-v0.2.0"
        (self.site / "releases.json").write_text(json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, "release"):
            verify(self.site, self.app, wrong)

    def test_reject_wrong_model_or_preload(self):
        setup = self.site / "trust.html"
        original = setup.read_text()
        for changed in (original.replace(gate["MODEL_URL"], "https://example.com/weights"),
                        original.replace(gate["MODEL_SHA"], "a" * 64),
                        original + f'<link rel="prefetch" href="{gate["MODEL_URL"]}">',
                        original.replace('rel="noreferrer"', 'rel="preload"')):
            with self.assertRaises(ValueError):
                setup.write_text(changed)
                verify(self.site, self.app, self.server)
        setup.write_text(original)
        with self.assertRaises(ValueError):
            (self.site / "app.js").write_text('fetch("' + gate["MODEL_URL"] + '")')
            verify(self.site, self.app, self.server)

    def test_prepare_refuses_bad_local_inputs(self):
        vault = self.root / "vault-assets"
        server = self.root / "server-assets"
        target = self.root / "result"
        with self.assertRaises(ValueError):
            prepare["render"](vault,server,"b"*40,target)
        for path in (server / "SHA256SUMS.txt", server / gate["SERVER_NAME"], vault / "bymyself.ai-portable.zip"):
            content = path.read_bytes()
            with self.subTest(name=path.name), self.assertRaises(ValueError):
                path.write_bytes(b"wrong")
                prepare["render"](vault,server,head,target)
            self.assertFalse(target.exists())
            path.write_bytes(content)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--rehearse",type=Path,help="Build an isolated static demo with deliberately unusable mock artifacts")
    selected, extra = args.parse_known_args()
    if selected.rehearse:
        target = selected.rehearse.resolve()
        target.mkdir(mode=0o700)
        releases = fixture(target)
        print("Synthetic rehearsal only",verify(target/"site",*releases),target)
    else:
        unittest.main(argv=[__file__,*extra])
