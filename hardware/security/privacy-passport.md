# Privacy Passport · prototype record

Retain this locally with recovery and update media. Use a local reference or truncated serial in any copy given to someone else. Keep credentials, private prompts, document paths and recovery secrets outside the record.

| Field | Observation |
| --- | --- |
| Appliance local identifier and hardware revision | |
| Stock module and chassis/board revision | |
| Case, firmware, Secure Boot trust state, OS and model hashes | |
| Offline image provenance and installer digest | |
| Wired interface state and physical port controls | |
| Wireless hardware status and control or removal evidence | |
| Cold boot, runtime, power loss, firmware update and recovery RF/traffic test evidence | |
| Update date, seal ID, media edition, bundle sequence and digest | |
| Signing key fingerprint, verification result, operator/customer approval | |
| Local boot/health result and recovery generation | |
| Service performed and replacement part revision | |
| Media returned to customer and next expected update disclosure | |

Any failed item stays open until repeated successfully. Record the exact revision at both observations. If the configuration is an intact stock Spark in a lab, record the presence of fitted radios and the status of firmware and physical controls.
