# Bymyself One hardware

**Revision v0.1.0 · DGX Spark bench prototype and unpowered concept shell.**

Bymyself One is the reference appliance for owning and operating personal intelligence offline. The first build uses a complete NVIDIA DGX Spark and its original power adapter and cooling. Its compact, rounded enclosure is a lift-off industrial design prototype. Run the Spark horizontally in the open with the shroud, vented lid, and positioning brackets removed. The fitted shell is for display and dimensional evaluation with the power adapter disconnected. A powered closed enclosure remains an engineering milestone.

| Start here | Contents |
| --- | --- |
| [Platform and enclosure design](design/README.md) | Verified specifications, design references, candidate configurations, and manufacturing roadmap |
| [CAD](cad/README.md) | Parametric FreeCAD source, native assembly, verification, and revisioning |
| [STL](stl/v0.1.0/) and [STEP](step/v0.1.0/) | Individual print files and dimensioned solids, plus the full assembly STEP |
| [Assembly and maintenance](assembly/README.md) | Illustrated build, printing, service access, and first power-on |
| [Thermal and acoustic qualification](thermal/README.md) | Vendor clearances, validation sequence, and test gates |
| [Offline security and physical updates](security/README.md) | Networking boundaries, USB-only provisioning, signed media, and Privacy Passport |
| [Benchmarks](benchmarks/README.md) | Founder workloads, repeatable protocol, and result template |
| [Bill of materials and costs](bom/README.md) | Purchasing references, tooling, and manufacturing and operating estimates |

## Build order

1. Confirm the Founders Edition SKU and read the current NVIDIA quick-start, support, and recovery instructions. Record the device and supply revision when the hardware is in hand.
2. Measure the chassis, feet, vent openings, and original plugs using the [first-article checklist](assembly/README.md#first-article-fit). Print and fit the cradle with the Spark disconnected before committing filament to the full shell.
3. Establish the bare Spark baseline with a wired keyboard, mouse, and HDMI monitor. Test the USB-only image before importing private data. Run the low-profile base comparison only after checking fit and verifying all vendor clearances.
4. Record observations in the [benchmarks](benchmarks/README.md) and [thermal checklist](thermal/README.md). Keep the fit shell unpowered. Changes to housing, firmware or peripheral configuration require repeating the applicable checks.

The planned commercial options are outright purchase and rental. A purchase includes two years of signed software and model updates on sealed, customer-retained physical media. Purchased hardware and legitimately acquired software versions continue to work without mandatory recurring fees or online activation. The [commercial model](../docs/commercial-model.md) covers pricing assumptions and the path to paid offerings.
