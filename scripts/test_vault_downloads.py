"""Offline checks for the packaging gate. No live archive, network, or credentials."""

import copy
import hashlib
import itertools
import json
from pathlib import Path
import runpy
import tempfile
import unittest

gate = runpy.run_path(str(Path(__file__).with_name("verify-vault-downloads")))
verify = gate["verify"]
repo = gate["REPOSITORY"]
base = gate["PREVIOUS_COMMIT"]
head = "a" * 40
prefix = f"{repo}/releases/download/v0.8.1/"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def download(name, data, **fields):
    return dict(status="available", version="0.8.1", url=prefix + name, sha256=digest(data), **fields)


class DownloadTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.site = Path(directory.name)
        for name in ("index.html", "trust.html", "app.js"):
            (self.site / name).write_text("sample")
        self.source = self.site / "source/BYMYSELF.ai-source.zip"
        self.source.parent.mkdir()
        self.source.write_bytes(b"test source")
        self.source.with_suffix(".zip.sha256").write_text(f"{digest(b'test source')}  {self.source.name}\n")
        review = dict(repository=repo, version="0.8.1", releaseNotes=f"{repo}/releases/tag/v0.8.1",
                      fromRevision=f"{repo}/tree/{base}", toRevision=f"{repo}/tree/{head}",
                      comparison=f"{repo}/compare/{base}...{head}")
        self.manifest = dict(review=review, reviews={"0.8.1": review},
                             source=download("bymyself.ai-source.zip", b"test source"),
                             portable=download("bymyself.ai-portable.zip", b"reader", distribution="browser"),
                             platforms={platform: {"status": "unavailable"} for platform in gate["NAMES"]})

    def publish_fixture(self):
        data = json.dumps(self.manifest).encode()
        (self.site / "releases.json").write_bytes(data)
        html = f'<a id="notes" href="{self.manifest["review"]["releaseNotes"]}">Release notes</a>'
        for platform in (*gate["NAMES"], "source", "portable"):
            item = self.manifest["platforms"].get(platform) or self.manifest[platform]
            if item["status"] == "available":
                html += (f'<article class="package" data-platform="{platform}" id="download-{platform}-0.8.1">'
                         f'<details><code>{item["sha256"]}</code></details>'
                         f'<a class="download" href="{item["url"]}">ZIP</a></article>')
        (self.site / "index.html").write_text(html)
        files = [self.manifest["source"], self.manifest["portable"], download("release-manifest.json", data)]
        files += [p for p in self.manifest["platforms"].values() if p["status"] == "available"]
        return dict(tag_name="v0.8.1", html_url=self.manifest["review"]["releaseNotes"], published_at="fixture",
                    draft=False, immutable=True, target_commitish=head, assets=[
                        dict(name=item["url"].split("/")[-1], browser_download_url=item["url"], state="uploaded",
                             size=1, digest="sha256:" + item["sha256"]) for item in files])

    def test_any_verified_subset(self):
        for selection in itertools.product((False, True), repeat=3):
            with self.subTest(selection=selection):
                for (platform, name), enabled in zip(gate["NAMES"].items(), selection):
                    item = download(name, name.encode())
                    if platform in ("linux", "windows"):
                        item.update(distribution="desktop", architecture="x64",
                                    isolation="seccomp" if platform == "linux" else "windows-sandbox")
                    self.manifest["platforms"][platform] = item if enabled else {"status": "unavailable"}
                self.assertEqual(verify(self.site, self.publish_fixture()), "v0.8.1")

    def test_reject_bad_release_metadata(self):
        release = self.publish_fixture()
        for changes in ({"immutable": False}, {"draft": True}, {"target_commitish": "main"},
                        {"assets": []}, {"tag_name": "v0.7.1"}):
            with self.subTest(changes=changes), self.assertRaises((KeyError, ValueError)):
                verify(self.site, {**release, **changes})
        for index in range(len(release["assets"])):
            modified = copy.deepcopy(release)
            modified["assets"][index]["digest"] = "sha256:" + "b" * 64
            with self.assertRaises(ValueError):
                verify(self.site, modified)

    def test_reject_stale_or_unreviewed_html(self):
        release = self.publish_fixture()
        path = self.site / "index.html"
        html = path.read_text()
        portable = self.manifest["portable"]
        for description, changed in {
            "swapped URL": html.replace(portable["url"], self.manifest["source"]["url"]),
            "wrong hash": html.replace(portable["sha256"], "f" * 64),
            "wrong deep link": html.replace("download-source-0.8.1", "download-source-0.7.1"),
            "stale release notes": html.replace("/tag/v0.8.1", "/tag/v0.7.1"),
            "missing card": html[:html.rindex("<article")],
            "duplicate card": html + html[html.rindex("<article"):],
            "unavailable download": html.replace('data-platform="portable"', 'data-platform="windows"'),
            "extra link": html + '<a href="https://example.com/extra.zip">ZIP</a>',
        }.items():
            with self.subTest(description=description), self.assertRaises(ValueError):
                path.write_text(changed)
                verify(self.site, release)

    def test_checked_in_downloads_match_the_manifest(self):
        site = Path(__file__).resolve().parents[1] / "site"
        gate["verify_page"]((site / "index.html").read_text(), json.loads((site / "releases.json").read_bytes()))

    def test_reject_unsafe_downloads(self):
        original = copy.deepcopy(self.manifest)
        for platform, changes in (("source", {"sha256": "f" * 64}), ("portable", {"distribution": "desktop"}),
                                  ("portable", {"url": "https://example.com/reader.zip"})):
            self.manifest = copy.deepcopy(original)
            self.manifest[platform].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                verify(self.site, self.publish_fixture())
        self.manifest = original
        self.manifest["platforms"]["windows"]["url"] = prefix + "bymyself.ai-Windows-x64.zip"
        with self.assertRaises(ValueError):
            verify(self.site, self.publish_fixture())

    def test_reject_changed_source_or_commercial_content(self):
        release = self.publish_fixture()
        (self.site / "trust.html").write_text("mailto:contact@bymyself.ai")
        with self.assertRaises(ValueError):
            verify(self.site, release)
        (self.site / "trust.html").write_text("sample")
        self.source.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            verify(self.site, release)


if __name__ == "__main__":
    unittest.main()
