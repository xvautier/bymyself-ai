import CryptoKit
import CVaultArgon2
import Darwin
import Foundation

enum VaultKeyDerivation {
    static func argon2id(_ passphrase: String, salt: Data) throws -> SymmetricKey {
        var password = Data(passphrase.utf8)
        defer { password.resetBytes(in: password.indices) }
        guard let passwordLength = UInt32(exactly: password.count),
              salt.count == Int(BYMYSELF_ARGON2_SALT_BYTES),
              let workspace = malloc(Int(BYMYSELF_ARGON2_WORKSPACE_BYTES)) else {
            throw VaultError.encryption
        }
        // Monocypher clears its work area before returning the key.
        defer { free(workspace) }
        password.append(0) // Provide a valid pointer even for an empty legacy passphrase.
        var rawKey = Data(count: Int(BYMYSELF_ARGON2_OUTPUT_BYTES))
        defer { rawKey.resetBytes(in: rawKey.indices) }
        password.withUnsafeBytes { passwordBytes in
            salt.withUnsafeBytes { saltBytes in
                rawKey.withUnsafeMutableBytes { keyBytes in
                    bymyself_argon2id(
                        keyBytes.bindMemory(to: UInt8.self).baseAddress, workspace,
                        passwordBytes.bindMemory(to: UInt8.self).baseAddress, passwordLength,
                        saltBytes.bindMemory(to: UInt8.self).baseAddress
                    )
                }
            }
        }
        return SymmetricKey(data: rawKey)
    }
}
