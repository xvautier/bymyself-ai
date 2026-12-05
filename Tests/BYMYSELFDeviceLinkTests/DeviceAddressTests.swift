import Testing
@testable import BYMYSELFDeviceLink

@Test(arguments: [
    "https://Bymyself-One.local:443", "https://bymyself-one.local:8443/",
    "https://one.office.example/", "https://192.168.1.48/", "https://[fd00::1]/"
])
func acceptsAdvertisedApplianceOrigin(_ address: String) {
    #expect(DeviceAddress.advertised(address)?.scheme == "https")
}

@Test func normalizesHTTPSOrigin() {
    #expect(DeviceAddress.advertised("https://Bymyself-One.local:443")?.absoluteString
            == "https://bymyself-one.local/")
    #expect(DeviceAddress.manual("  bymyself-one.local:8443  ")?.absoluteString
            == "https://bymyself-one.local:8443/")
    #expect(DeviceAddress.manual("localhost:8443")?.absoluteString == "https://localhost:8443/")
}

@Test(arguments: [
    "one.local", "http://one.local/", "https://one.local:0/", "https://one.local:/", "https://one.local:70000/",
    "https://owner@one.local/", "https://owner:secret@one.local/", "https://one.local/pair",
    "https://one.local/?code=1234", "https://one.local/#setup", "https://one%2elocal/", "https://one.local\\other/",
    "https://localhost/", "https://localhost.localhost/", "https://127.0.0.1:443/", "https://[::1]/",
    "https://8.8.8.8/", "https://2130706433/", "https://127.1/", "https://0x7f000001/",
    "https://0192.168.1.2/", "https://[::ffff:127.0.0.1]/", "https://[fe80::1%25en0]/",
    "https://-one.local/", "https://station..local/", "https://station.local./", "https:// station.local/"
])
func rejectsUntrustedOrAmbiguousAdvertisedOrigins(_ address: String) {
    #expect(DeviceAddress.advertised(address) == nil)
}
