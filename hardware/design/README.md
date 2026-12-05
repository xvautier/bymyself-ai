# Industrial design and platform

![Compact Bymyself One studio product concept in an ivory rounded enclosure with a dark base](references/compact-studio.webp)

**Founder-supplied product concept.** Compact and low with rounded corners, an ivory ribbed body, dark plinth, tactile fasteners, and a restrained front detail. The [in-place concept](references/compact-in-place.webp) illustrates scale and setting. The [detail sheet](references/design-sheet.webp) informs service access, removability, and the rear treatment. The [tower concept](references/tower-direction.webp) is archived as a secondary direction. All four are product concepts. Their vent locations, displays, port types, and component shapes are artistic references.

## Selected hardware and fit inputs

| Item | Verified manufacturer value or engineering interpretation |
| --- | --- |
| Platform | NVIDIA DGX Spark Founders Edition, Grace Blackwell GB10, 128 GB unified memory, selected 4 TB NVMe SKU 940-54242-0000-000 |
| Published chassis envelope | 150 × 150 × 50.5 mm; 1.2 kg. CAD uses a box at that published envelope. Exact foot positions, connector bodies, production tolerances, vent apertures, and exterior radii must be measured. |
| External power | Included 240 W NVIDIA USB-C power adapter. GB10 thermal design power is 140 W. These are adapter and chip ratings. Actual idle/load wall power remains unmeasured. |
| Cooling and environment | Integrated NVIDIA thermal management. Horizontal on a flat surface, with clear space of 100 mm front, 20 mm at each side, and 400 mm rear. NVIDIA lists 5–30 °C as the ideal operating range and 10–90% non-condensing humidity. |
| Rear I/O | Power button, four USB-C receptacles (one dedicated to power), HDMI 2.1a, 10 GbE RJ-45, and two ConnectX-7 QSFP network connectors. Wi-Fi 7 and Bluetooth 5.4 are built in. |
| Repair | Module-level replacement preserves the vendor chassis, adapter, and stock cooler. The case parts are individually replaceable. SSD, chassis, and radio work follow vendor service guidance. |

[NVIDIA hardware overview](https://docs.nvidia.com/dgx/dgx-spark/hardware.html) · [NVIDIA quick-start, device clearances](https://www.nvidia.com/content/dam/en-zz/Solutions/dgx-spark/DGX-Spark-Quick-Start-Guide.pdf#page=6) · [NVIDIA authorized channel](https://marketplace.nvidia.com/en-us/enterprise/personal-ai-supercomputers/dgx-spark/)

## Candidate configurations

| Configuration | Role | Evaluation gate |
| --- | --- | --- |
| DGX Spark Founders Edition, 128 GB and 4 TB | Selected v0.1.0. Complete intact chassis, stock adapter, wired peripherals, external vendor recovery media. | Measure the individual unit and confirm the 4 TB SKU, regional warranty, and return terms before ordering. Validate local inference and USB-only recovery. |
| DGX Spark 128 GB and 1 TB | Storage-downsized candidate documented in the vendor hardware guide. | Confirm SKU and regional availability, then remeasure fits and verify firmware/recovery compatibility. Profile library growth and recovery headroom. |
| Alternative GB10 OEM module | Future reference hardware. Potential modules have their own enclosures and service images. | Requalify power supply, manufacturing tolerance, cooling, boot/recovery, and physical radio removal before using any derivative CAD. |

## Enclosure design

- A replaceable 198 × 198 mm low plinth holds the intact Spark on its own feet. Recessed hardware and optional silicone feet keep the tray flat. The lid, shell and side positioning brackets lift or unbolt independently. The printed brackets align the stock chassis and shell during fit checks with no drilling or clamping. Lifting by the cover can drop the module. Carry the Spark and printed components separately.
- A full-width lift-off shell follows the reference top vent pattern and fluted finish. The vent grid is a passive styling and airflow study. It cannot substitute for the exposed stock cooling path or NVIDIA's horizontal clearances. The rear wall has no power pass-through. Remove the lid, shell and brackets before attaching cables. During operation the entire native I/O panel and the original power button remain exposed.
- The rear wall sits nominally 5 mm behind the manufacturer envelope in display mode. That models a close rear wall without guessing individual port cutouts or plug dimensions. Verify the rear fit with an unpowered chassis. The rear wall is not an electrical interlock.
- v0.1.0 uses an applied decorative front badge with no electronics. Decide later whether an honest indicator can be derived from local status without altering the stock computer or requiring a network connection.

## Manufacturing roadmap

1. **Founder bench.** Keep one device intact. Record real dimensions, a local workload and energy baseline, offline boot and recovery, print fit, and recurring tasks the founder actually wants to run. Record all settings, bills and part revisions.
2. **Powered enclosure development.** Obtain vendor guidance on allowable ducting and clearances. Measure local port bodies and airflow, prototype independent front intake and rear exhaust paths, qualify acoustic behavior and electrical and material choices, and secure an authorized radio-disabled service plan. Reassess whether compact styling is achievable with the selected module; the fallback is an open or larger enclosure.
3. **Small pilot.** Freeze drawings and interface datums. Analyze vendor warranty and component end-of-life, qualify tolerances with multiple units and print batches, validate handling and packed shipping, and assemble replaceable spares. Confirm test procedures for the actual selling region and production configuration with a qualified lab.
4. **Manufacturing release.** Establish service parts, RMA and refurbishment, signed-media custody and two-year fulfillment capacity, inventory controls, and quality records. Compare repeatable FDM with molded or machined parts after volume, material, and tooling economics justify the switch. Accept payments only after product and commercial readiness are established.
