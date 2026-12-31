"""Platform-independent guards for the Linux launcher and the packaged smoke check.

These tests never install a kernel policy or start Electron. verify-linux.py
exercises those paths on the target Linux machine.
"""
import ctypes
import errno
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import socket
import stat
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile, ZipInfo


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


launcher = module("linux-offline")
qa = module("verify-linux")


class FilterTests(unittest.TestCase):
    def setUp(self):
        self.library = Mock()
        self.library.seccomp_init.return_value = 99
        self.names = [b"socket", b"socketpair", b"io_uring_setup", b"io_uring_enter", b"io_uring_register", b"prctl"]
        self.library.seccomp_syscall_resolve_name.side_effect = self.names.index
        self.library.seccomp_rule_add_array.return_value = 0
        self.library.seccomp_load.return_value = 0

    def install(self, **options):
        with patch.object(launcher.sys, "platform", "linux"), patch.object(
                ctypes, "CDLL", return_value=self.library):
            launcher.install_filter(**options)

    def test_only_unix_is_allowed_and_io_uring_stays_blocked(self):
        self.install()
        self.library.seccomp_load.assert_called_once_with(99)
        self.library.seccomp_release.assert_called_once_with(99)
        rules = {}
        for call in self.library.seccomp_rule_add_array.call_args_list:
            handle, action, name, count, pointer = call.args
            self.assertEqual(handle, 99)
            comparison = pointer._obj if count else None
            rules[self.names[name]] = (action, None if comparison is None else (
                comparison.argument, comparison.operation, comparison.value))
        deny = 0x50000 | errno.EPERM
        self.assertEqual(rules, {
            b"socket": (deny, (0, 1, socket.AF_UNIX)),
            b"socketpair": (deny, (0, 1, socket.AF_UNIX)),
            b"io_uring_setup": (deny, None),
            b"io_uring_enter": (deny, None),
            b"io_uring_register": (deny, None),
            b"prctl": (0x50000 | errno.ENOMSG, (0, 4, launcher.FILTER_PROBE)),
        })

    def test_outer_qa_policy_does_not_forge_the_launcher_marker(self):
        self.install(mark_launcher=False)
        self.assertEqual([self.names[call.args[2]] for call in self.library.seccomp_rule_add_array.call_args_list],
                         [b"socket", b"socketpair", b"io_uring_setup", b"io_uring_enter", b"io_uring_register"])

    def test_load_failure_stops_before_runtime_and_explains_kernel_error(self):
        def fail(_):
            ctypes.set_errno(errno.EINVAL)
            return -errno.ECANCELED

        self.library.seccomp_load.side_effect = fail
        with patch.object(launcher.sys, "platform", "linux"), patch.object(launcher.sys, "argv", ["bymyself"]), \
                patch.object(ctypes, "CDLL", return_value=self.library), patch.object(launcher.os, "execv") as launch:
            with self.assertRaisesRegex(RuntimeError, "seccomp_load.*ECANCELED.*system errno.*x86_64.*closed"):
                launcher.main()
            launch.assert_not_called()
        self.library.seccomp_release.assert_called_once_with(99)

    def test_missing_library_and_unsupported_rule_fail_closed(self):
        with patch.object(launcher.sys, "platform", "linux"), patch.object(ctypes, "CDLL", side_effect=OSError()):
            with self.assertRaisesRegex(RuntimeError, "libseccomp.so.2"):
                launcher.install_filter()
        self.library.seccomp_syscall_resolve_name.side_effect = lambda _: -1
        with self.assertRaisesRegex(RuntimeError, "restrict socket"):
            self.install()
        self.library.seccomp_load.assert_not_called()
        self.library.seccomp_release.assert_called_once_with(99)

    def test_inherited_probe_requires_the_marker_even_if_all_sockets_are_denied(self):
        self.library.prctl.return_value = -1
        with patch.object(launcher.sys, "argv", ["bymyself", "--check-inherited-filter"]), \
                patch.object(ctypes, "CDLL", return_value=self.library), \
                patch.object(launcher, "install_filter") as install, patch.object(socket, "socket") as probe:
            with self.assertRaisesRegex(RuntimeError, "did not inherit"):
                launcher.main()
            install.assert_not_called()
            probe.assert_not_called()

    def test_both_ip_families_and_protocols_must_be_denied_with_eperm(self):
        with patch.object(socket, "socket", side_effect=OSError(errno.EPERM, "denied")) as probe:
            launcher.verify_socket_denial()
            self.assertEqual([c.args for c in probe.call_args_list], [
                (family, kind) for family in (socket.AF_INET, socket.AF_INET6)
                for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM)
            ])
        with patch.object(socket, "socket", side_effect=OSError(errno.EAFNOSUPPORT, "unavailable")):
            with self.assertRaises(OSError):
                launcher.verify_socket_denial()
        with patch.object(socket, "socket") as probe:
            with self.assertRaisesRegex(RuntimeError, "missing"):
                launcher.verify_socket_denial()
            probe.return_value.close.assert_called_once()


class ArchiveTests(unittest.TestCase):
    def archive(self, extra=None):
        stream = io.BytesIO()
        with ZipFile(stream, "w") as package:
            items = [
                ("bymyself", (qa.HERE / "linux-offline.py").read_bytes(), stat.S_IFREG | 0o755),
                ("bymyself-runtime", b"fixture, never executed", stat.S_IFREG | 0o755),
                ("resources/app/package.json", (qa.HERE / "package.json").read_bytes(), stat.S_IFREG | 0o644),
            ]
            for name, content, mode in items + ([extra] if extra else []):
                info = ZipInfo("bymyself.ai/" + name)
                info.create_system = 3
                info.external_attr = mode << 16
                package.writestr(info, content)
        stream.seek(0)
        return stream, hashlib.sha256(stream.getvalue()).hexdigest()

    def test_archive_and_installed_bytes_are_both_checked(self):
        with TemporaryDirectory() as folder:
            app = Path(folder) / "bymyself.ai"
            stream, sha = self.archive()
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                qa.verify_package(stream, "0" * 64, app, False)
            self.assertFalse(app.exists())
            stream.seek(0)
            version = qa.verify_package(stream, sha, app, False)
            self.assertEqual(version, json.loads((qa.HERE / "package.json").read_text())["version"])
            stream.seek(0)
            self.assertEqual(qa.verify_package(stream, sha, app, True), version)
            (app / "bymyself-runtime").write_bytes(b"changed")
            stream.seek(0)
            with self.assertRaisesRegex(ValueError, "bytes differ"):
                qa.verify_package(stream, sha, app, True)

    def test_zip_traversal_and_links_stop_extraction(self):
        for extra in [("../escape", b"escape", stat.S_IFREG | 0o644), ("link", b"file", stat.S_IFLNK | 0o777)]:
            with TemporaryDirectory() as folder:
                stream, sha = self.archive(extra)
                with self.assertRaisesRegex(ValueError, "Unexpected entry"):
                    qa.verify_package(stream, sha, Path(folder) / "bymyself.ai", False)
                self.assertFalse((Path(folder) / "escape").exists())

    def test_receipt_requires_all_phases_and_the_pinned_runtime(self):
        data = {key: True for key in qa.REQUIRED}
        data.update(platform="linux", arch="x64", runtimeVersions={"electron": "pinned"},
                    processedRecords=121, liveResultsBeforeCompletion=1, inputTokens=9,
                    projectPhasesVerified=[1, 2, 3, 4, 5])
        self.assertEqual(qa.checked_report(data, "release", "pinned")["packageVersion"], "release")
        for key in qa.REQUIRED:
            with self.assertRaisesRegex(ValueError, key):
                qa.checked_report({**data, key: False}, "release", "pinned")
        for bad in ({"arch": "arm64"}, {"processedRecords": 120}, {"liveResultsBeforeCompletion": 121},
                    {"runtimeVersions": {"electron": "other"}}, {"projectPhasesVerified": [1, 2, 3, 5]},
                    {"projectPhasesVerified": [True, 2, 3, 4, 5]}):
            with self.assertRaises(ValueError):
                qa.checked_report({**data, **bad}, "release", "pinned")

    def test_smoke_orchestration_binds_the_archive_and_model_and_stops_on_direct_success(self):
        with TemporaryDirectory() as folder:
            stream, sha = self.archive()
            archive = Path(folder) / "reviewed.zip"
            archive.write_bytes(stream.getvalue())
            # Suppress all platform calls. Only the stage uses real files.
            model = Mock()
            model.is_symlink.return_value = False
            model.stat.return_value.st_size = 940 * 1024**2
            header = b"GGUF\x03\x00\x00\x00"
            model.open.side_effect = lambda _: io.BytesIO(header)
            args = SimpleNamespace(model=model, archive=archive, sha256=sha, app=None,
                                   output=Path(folder) / "smoke.json")
            policy = {"install_filter": Mock(), "verify_socket_denial": Mock()}
            dependency = lambda path: {"ELECTRON_VERSION": "pinned"} if path.endswith("package.py") else policy
            direct_exit = 1

            def simulate(command, cwd, env, timeout):
                self.assertNotIn("--no-sandbox", command)
                self.assertEqual(env["HOME"], str(cwd))
                if command[-1] == "--verify-offline-filter":
                    return 0, "Offline filter verified in the launcher and its child."
                self.assertIn("-nolisten tcp", command[3])
                if command[-2].name == "bymyself-runtime":
                    self.assertNotIn("BYMYSELF_TEST_NARRATIVE_MODEL", env)
                    return direct_exit, "requires the offline launcher"
                self.assertEqual(command[-2].name, "bymyself")
                self.assertEqual(env["BYMYSELF_TEST_NARRATIVE_MODEL"], str(model))
                data = {key: True for key in qa.REQUIRED}
                data.update(platform="linux", arch="x64", runtimeVersions={"electron": "pinned"},
                            processedRecords=121, liveResultsBeforeCompletion=1, inputTokens=9,
                            projectPhasesVerified=[1, 2, 3, 4, 5])
                Path(env["BYMYSELF_SMOKE_LOG"]).write_text(json.dumps(data))
                return 0, ""

            with patch.object(qa.sys, "platform", "linux"), patch.object(qa.os, "geteuid", return_value=1000), \
                    patch.object(qa.os, "uname", return_value=SimpleNamespace(machine="x86_64")), \
                    patch.object(qa.os, "access", return_value=True), patch.object(qa.runpy, "run_path", dependency), \
                    patch.object(qa, "execute", side_effect=simulate) as execute:
                result = qa.verify(args)
                self.assertEqual(result["archiveSHA256"], sha)
                self.assertEqual(result["modelSHA256"], hashlib.sha256(header).hexdigest())
                self.assertIs(result["directLaunchRejected"], True)
                policy["install_filter"].assert_called_once_with(mark_launcher=False)
                policy["verify_socket_denial"].assert_called_once()
                execute.reset_mock()
                direct_exit = 0
                with self.assertRaisesRegex(RuntimeError, "Direct launch"):
                    qa.verify(args)
                self.assertEqual(execute.call_count, 2)
                self.assertFalse(args.output.exists())


if __name__ == "__main__":
    unittest.main()
