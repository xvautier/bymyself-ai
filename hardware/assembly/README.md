# Bymyself One v0.1.0 assembly and service

![Exploded concept assembly with the lid lifted above the shell and the Spark above the printed base, beside a powered bench view with the cover removed and required clearances marked.](assembly.svg)

The printed assembly has two states. **Bench operation** uses the exposed stock Spark, optionally on the qualified low-profile base. **Case fit** uses the rounded shell and its vented lid only while the Spark power adapter is disconnected. Use wired peripherals and the included external power adapter. Before changing configuration, shut down the OS, unplug the adapter, and unplug the peripherals. The Spark can start when power is applied.

## Print the parts

Use the [STLs for revision v0.1.0](../stl/v0.1.0/). All are millimetres and face the build plate in the recommended orientation. The largest footprint is 198 × 198 mm before an optional brim. Use at least a 220 × 220 mm printable area, accounting for any bed exclusions. Print the shroud, lid and base individually. Choose black or charcoal for base and badge and warm ivory for shell and lid to match the product concepts.

| Setting | Starting profile |
| --- | --- |
| Material | PETG for first-fit parts. ASA is an alternative if the printer, ventilation, and operator support it. A specific qualified grade is required for any powered commercial housing. |
| Geometry | 0.4 mm nozzle, 0.20 mm layers, four perimeters, five top and bottom layers, 25% gyroid infill. Confirm a continuous wall around every mounting hole and the edge of the lid. |
| PETG example | 240 °C nozzle, 85 °C bed on a compatible sheet; start with the printer and filament preset. Adjust to the spool and printer. |
| ASA example | 260 °C nozzle, 105 °C bed, enclosed printer and appropriate ventilation; apply a 6–8 mm brim if needed. Follow the spool and printer guidance. |
| Support | Open shroud walls print up from the ring. Lid prints exterior face down. Inspect the screw-pocket ceilings on preview and print a test bridge if needed. Use localized removable support if bridging leaves the pockets unusable. |
| Quantity | One base, one shroud, one lid, one badge, four identical side brackets. |

Check every sliced layer for features lost to line width or failed bridges. Allow time for cooling before removing large flat parts from the bed. [Prusa material guide](https://help.prusa3d.com/filament-material-guide) · [PETG](https://help.prusa3d.com/article/petg_2059) · [ASA](https://www.prusa3d.com/product/prusament-asa-filament/)

Bambu Studio 2.9.1.70 sliced all five supplied meshes on a Bambu Lab A1 0.4 mm profile with generic PETG, textured PEI, 0.20 mm layers, four perimeters, five top and bottom layers, 25% gyroid, and supports off. All five had toolpaths within the build area. Estimated material is 510 g and printing time is about 19 hours 11 minutes for one of each part and four brackets, before failed-print allowance. These are slicer estimates based on slicing one copy of each STL independently. First-article printing and fit are still required.

## First-article fit

1. Measure the unplugged Spark with calipers. Record maximum width, depth and height including feet; mark the rear face, feet, intake and exhaust; verify connector projection using the actual supplied USB-C power plug. Compare to the [source dimensions](../cad/parameters-v0.1.0.json). Keep a photo and the device revision in the local build record. Stop if the module exceeds the modeled envelope, the original feet cannot land flat, or shell contact differs from the plan. Revise the CAD and re-export instead of forcing a fit.
2. Deburr the printed parts. Check that the base is flat, the openings are clear, no parts split or warp, and the fasteners do not protrude from the underside. If the base rocks under load or covers any stock ventilation, set the base aside and run the bare Spark on the flat bench.
3. Insert two M3 × 16 mm screws from the bottom per bracket, with a washer and M3 nut on top. Use the holes on the matching side of the tray. Tighten to hand-snug so the brackets sit flat. If needed use thin removable rubber pads on the bracket faces, up to the measured clearance. Leave a slight fit gap and no clamp pressure on the OEM chassis. Do not drill the chassis or use the brackets as a lifting or transport restraint.
4. Place the unplugged Spark on the base with its rear facing the rear of the shroud, opposite the ribbed face with the applied badge. Check that the OEM feet are entirely on the tray. Lower the ring vertically. Its rear wall must be clear of the Spark, and the bottom rim should sit on the base. The ring has no power feed-through. Confirm the standard plug cannot seat through the fitted shell. The shell has no electrical interlock.
5. Place the lid with the small tabs facing down. Each tab should drop into the ring with light hand pressure. Lift it again to verify removal. Apply the badge with a thin peelable double-sided film centred on the front panel. Keep the film away from the vents. Add four silicone feet to the tray underside near the corners, clear of the recessed fasteners, after confirming stability.
6. Photograph the dry fit and label the shroud **Remove before power**. Before plugging in anything, lift off the lid and ring, remove all four brackets and fasteners, and check the footprint and vendor clearances again.

## First boot and maintenance

1. Place the bare Spark on a level, stable, open bench. Allow 100 mm at the front, 20 mm on both sides, and 400 mm behind the stock Spark. Place the OEM adapter on a separate open surface. Keep the airflow corridors clear of cables and other objects.
2. Connect a wired keyboard and mouse and an HDMI display directly. Use the removable update USB-C port only when preparing or testing approved media. Leave RJ-45 and both QSFP ports disconnected. Connect the original adapter last. Use NVIDIA’s recovery and custom-installation documentation for the target firmware and OS version. Follow the [offline commissioning checks](../security/README.md) before bringing in private files.
3. Record the [bare baseline and printed-base comparison](../thermal/README.md). Any trouble with fit, airflow, unexpected noise or temperature calls for removing the printed base and retesting the bare configuration. The shroud and lid stay off throughout power-on and all load tests.
4. To clean, shut down and unplug. Lift the stock module off the base. Clean dust on the printed parts away from the computer and clean the stock chassis per its vendor documentation. Replace damaged printed parts individually from the same revision. Keep the USB update port directly accessible through the exposed rear hardware during operation.
5. For the first build, treat the Spark as a replaceable module. Follow NVIDIA’s service path for SSD repair or opening the chassis. Make an encrypted offline backup and verify that a spare, matching module can restore locally before retiring a unit. Record hardware changes and repeat firmware/radio verification in the Privacy Passport.

[NVIDIA quick-start and clearance diagram](https://www.nvidia.com/content/dam/en-zz/Solutions/dgx-spark/DGX-Spark-Quick-Start-Guide.pdf#page=6) · [First boot](https://docs.nvidia.com/dgx/dgx-spark/first-boot.html) · [System recovery](https://docs.nvidia.com/dgx/dgx-spark/system-recovery.html) · [Support](https://docs.nvidia.com/dgx/dgx-spark/support.html)
