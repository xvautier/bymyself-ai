# Bymyself One hardware

**Revision v0.1.0 · DGX Spark bench prototype and unpowered concept shell.**

Bymyself One is the reference appliance for running personal intelligence offline, starting with households that share one computer. The first build uses a complete NVIDIA DGX Spark and its original power adapter and cooling. Its compact, rounded enclosure is a lift-off industrial design prototype. Run the Spark horizontally in the open with the shroud, vented lid, and positioning brackets removed. The fitted shell is for display and dimensional evaluation with the power adapter disconnected. A powered closed enclosure remains an engineering milestone.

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

## Household hardware and capacity plan

- Use the 128 GB unified-memory reference SKU with 4 TB of NVMe storage as the household bench baseline. Measure available memory, context growth, and per-member disk use with the chosen models, rather than treating the vendor capacity as a concurrency result. Budget system and inference headroom and enough free local storage for a verified restore, rollback and signed update staging. The 240 W stock supply rating is separate from wall power measured under load. [NVIDIA hardware specifications](https://docs.nvidia.com/dgx/dgx-spark/hardware.html) · [Bench BOM](bom/README.md)
- For Standalone, keep the direct display and wired input devices. For optional sharing, build a dedicated wired island. A typical 2–5 member test uses a physically separate switch with at least six access ports for the appliance and five clients, plus spare capacity for commissioning instruments. Equip candidate phones with Ethernet adapters approved for their exact models and verify that their other network interfaces are unavailable throughout use. Local HTTPS needs offline trust provisioning on each client. [Offline security](security/README.md)
- Start with a lightweight local model and serial interactive preview. Use the household benchmark to decide which model and context window fit on this unit. Add measured per-member scheduling and background-job quotas before enabling more concurrent work. If memory pressure, heat, tail latency, or update staging fail the acceptance target, repeat with smaller models or a revised hardware tier. [Household capacity protocol](benchmarks/README.md#household-capacity-protocol)

## Build order

1. Confirm the Founders Edition SKU and read the current NVIDIA quick-start, support, and recovery instructions. Record the device and supply revision when the hardware is in hand.
2. Measure the chassis, feet, vent openings, and original plugs using the [first-article checklist](assembly/README.md#first-article-fit). Print and fit the cradle with the Spark disconnected before committing filament to the full shell.
3. Establish the bare Spark baseline with a wired keyboard, mouse, and HDMI monitor. Test the USB-only image before importing private data. Run the low-profile base comparison only after checking fit and verifying all vendor clearances.
4. Record observations in the [benchmarks](benchmarks/README.md) and [thermal checklist](thermal/README.md). Keep the fit shell unpowered. Changes to housing, firmware or peripheral configuration require repeating the applicable checks.
5. After the standalone baseline, qualify a dedicated offline network and run the 2–5 member household protocol using synthetic accounts and data. Keep the preview local and publish capability or capacity claims after acceptance on the physical reference unit. [Isolation and commissioning](security/README.md) · [Preview setup](../device/README.md)

The planned commercial options are outright purchase and rental. A purchase includes two years of signed software and model updates on sealed, customer-retained physical media. Purchased hardware and legitimately acquired software versions continue to work without mandatory recurring fees or online activation. The [commercial model](../docs/commercial-model.md) covers pricing assumptions and the path to paid offerings.
