import Darwin
import Foundation
import SwiftUI

@main
enum VaultLauncher {
    @MainActor static func main() {
        if CommandLine.arguments.dropFirst() == ["--verify-offline-boundary"] {
            // Exercise the signed executable's own sandbox before opening any vault.
            let denied = [AF_INET, AF_INET6].allSatisfy { family in
                [SOCK_STREAM, SOCK_DGRAM].allSatisfy { kind in
                    deniedBySandbox(family: family, kind: kind, outbound: true)
                        && deniedBySandbox(family: family, kind: kind, outbound: false)
                }
            }
            print(denied ? "Signed vault sandbox denied IPv4/IPv6 TCP and UDP client and server access."
                         : "The signed vault sandbox did not demonstrate all required network denials.")
            exit(denied ? EXIT_SUCCESS : EXIT_FAILURE)
        }
        if CommandLine.arguments.dropFirst().first == "--verify-project-phases" {
            exit(OfflineProjectCheck.run(CommandLine.arguments.dropFirst(2)))
        }
        BYMYSELFApp.main()
    }

    private static func deniedBySandbox(family: Int32, kind: Int32, outbound: Bool) -> Bool {
        let fd = socket(family, kind, 0)
        guard fd >= 0 else { return errno == EPERM || errno == EACCES }
        defer { close(fd) }
        func check(_ address: UnsafePointer<sockaddr>, _ length: socklen_t) -> Bool {
            let result = outbound ? connect(fd, address, length) : bind(fd, address, length)
            if result < 0 { return errno == EPERM || errno == EACCES }
            if !outbound && kind == SOCK_STREAM && listen(fd, 1) < 0 { return errno == EPERM || errno == EACCES }
            return false
        }
        if family == AF_INET {
            var address = sockaddr_in()
            address.sin_len = UInt8(MemoryLayout.size(ofValue: address))
            address.sin_family = sa_family_t(AF_INET)
            address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
            address.sin_port = outbound ? UInt16(9).bigEndian : 0
            return withUnsafePointer(to: &address) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { check($0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
            }
        }
        var address = sockaddr_in6()
        address.sin6_len = UInt8(MemoryLayout.size(ofValue: address))
        address.sin6_family = sa_family_t(AF_INET6)
        address.sin6_addr = in6addr_loopback
        address.sin6_port = outbound ? UInt16(9).bigEndian : 0
        return withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { check($0, socklen_t(MemoryLayout<sockaddr_in6>.size)) }
        }
    }
}
