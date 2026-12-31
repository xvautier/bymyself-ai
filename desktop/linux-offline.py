#!/usr/bin/python3 -I
"""Run the Linux vault under an inherited, unprivileged kernel socket filter."""

import ctypes
import errno
import os
from pathlib import Path
import socket
import stat
import sys


# A private, side-effect-free prctl command lets the app distinguish this policy
# from unrelated container policies that might also deny opening common sockets.
FILTER_PROBE = 0x42594D53


class Comparison(ctypes.Structure):
    _fields_ = [("argument", ctypes.c_uint), ("operation", ctypes.c_uint),
                ("value", ctypes.c_uint64), ("second_value", ctypes.c_uint64)]


def install_filter(*, mark_launcher=True):
    if sys.platform != "linux":
        raise RuntimeError("The offline launcher needs a Linux kernel. Use the native app on macOS.")
    try:
        seccomp = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    except OSError as error:
        raise RuntimeError(
            "The Linux offline filter requires libseccomp.so.2 (libseccomp2 on Ubuntu). "
            "Check that the library is available to the system Python interpreter."
        ) from error
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int,
                                                ctypes.c_uint, ctypes.POINTER(Comparison)]
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.restype = None

    allow = 0x7fff0000  # SCMP_ACT_ALLOW
    denied = 0x00050000 | errno.EPERM  # SCMP_ACT_ERRNO
    context = seccomp.seccomp_init(allow)
    if not context:
        raise RuntimeError("Could not initialize the kernel filter.")
    try:
        # Chromium uses Unix sockets for the display, file chooser and private IPC.
        # Block asynchronous socket creation through io_uring as well.
        non_unix = Comparison(0, 1, socket.AF_UNIX, 0)  # SCMP_CMP_NE
        for name, comparison in ((b"socket", non_unix), (b"socketpair", non_unix),
                                 (b"io_uring_setup", None), (b"io_uring_enter", None),
                                 (b"io_uring_register", None)):
            number = seccomp.seccomp_syscall_resolve_name(name)
            if number < 0 or seccomp.seccomp_rule_add_array(
                context, denied, number, int(comparison is not None),
                ctypes.byref(comparison) if comparison is not None else None
            ) != 0:
                raise RuntimeError("Could not restrict " + name.decode() + ".")
        # The QA harness also denies sockets during its negative control, without
        # impersonating this launcher. The launcher itself always sets the marker.
        if mark_launcher:
            probe = Comparison(0, 4, FILTER_PROBE, 0)  # SCMP_CMP_EQ
            prctl = seccomp.seccomp_syscall_resolve_name(b"prctl")
            if prctl < 0 or seccomp.seccomp_rule_add_array(
                context, 0x00050000 | errno.ENOMSG, prctl, 1, ctypes.byref(probe)
            ) != 0:
                raise RuntimeError("Could not register the filter check.")
        ctypes.set_errno(0)
        result = seccomp.seccomp_load(context)
        if result != 0:
            system_error = ctypes.get_errno()
            code = -result if result < 0 else result
            details = f"{errno.errorcode.get(code, 'errno')} ({code}, {os.strerror(code)})"
            if system_error and system_error != code:
                details += f", system errno {system_error} ({os.strerror(system_error)})"
            raise RuntimeError(
                f"The kernel did not load the offline filter. seccomp_load returned {details} "
                f"on {os.uname().machine}. Use an x86_64 Linux host or full-system guest that "
                "allows unprivileged seccomp filters. CPU translation and container policies "
                "can prevent filter installation. The vault stays closed."
            )
    finally:
        seccomp.seccomp_release(context)


def verify_socket_denial():
    # Only create unbound sockets. No test sends data or opens a listening port.
    for family in (socket.AF_INET, socket.AF_INET6):
        for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
            try:
                probe = socket.socket(family, kind)
            except OSError as error:
                if error.errno == errno.EPERM:
                    continue
                raise
            probe.close()
            raise RuntimeError("The required kernel socket restriction is missing.")


def verify_inherited_filter():
    libc = ctypes.CDLL(None, use_errno=True)
    ctypes.set_errno(0)
    if libc.prctl(FILTER_PROBE, 0, 0, 0, 0) != -1 or ctypes.get_errno() != errno.ENOMSG:
        raise RuntimeError("The process did not inherit the vault's kernel filter.")
    verify_socket_denial()


def main():
    if sys.argv[1:] == ["--check-inherited-filter"]:
        verify_inherited_filter()
        return
    install_filter()
    verify_inherited_filter()
    if sys.argv[1:] == ["--verify-offline-filter"]:
        import subprocess
        child = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).resolve()), "--check-inherited-filter"],
            stdin=subprocess.DEVNULL, close_fds=True,
        )
        if child.returncode:
            raise RuntimeError("The offline filter did not survive a child process launch.")
        print("Offline filter verified in the launcher and its child.")
        return
    # Discard inherited socket descriptors before accepting any application data.
    for descriptor in os.listdir("/proc/self/fd"):
        fd = int(descriptor)
        try:
            mode = os.fstat(fd).st_mode
        except OSError as error:
            if error.errno == errno.EBADF:  # The directory enumeration has closed.
                continue
            raise
        if fd > 2:
            os.set_inheritable(fd, False)
        elif stat.S_ISSOCK(mode):
            with socket.socket(fileno=os.dup(fd)) as stream:
                if stream.family != socket.AF_UNIX:
                    raise RuntimeError("Start the vault with local standard input and output.")
    runtime = Path(__file__).resolve().with_name("bymyself-runtime")
    os.execv(runtime, [str(runtime), *sys.argv[1:]])


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError) as error:
        sys.exit(f"bymyself.ai cannot start offline: {error}")
