# Bill of materials and cost basis

## Prototype procurement references

Figures are internal planning estimates in Canadian dollars as of December 5, 2026, unless an alternate currency is shown. Obtain a supplier quote and confirm inventory, shipping, tax, warranty, and return terms before any spend.

| Item | Qty | Specification and reference | Planning cost |
| --- | ---: | --- | ---: |
| DGX Spark 4 TB, Founders Edition | 1 | SKU 940-54242-0000-000, intact chassis. [NVIDIA channel](https://marketplace.nvidia.com/en-us/enterprise/personal-ai-supercomputers/dgx-spark/) · [PC-Canada](https://www.pc-canada.com/item/nvidia-dgx-spark-desktop-ai-computer/940-54242-0000-000) · [Memory Express](https://www.memoryexpress.com/Products/MX00134639) · [B&H US](https://www.bhphotovideo.com/c/product/1927297-REG/nvidia_940_54242_0000_000_dgx_spark_founders_edition.html). PC-Canada displayed CAD 10,747.99 and B&H displayed USD 5,299. Stock and landed price need reconfirmation. | CAD 10,747.99 baseline |
| Original NVIDIA power supply | 1 | Included 240 W external adapter with original cable. [NVIDIA specification](https://docs.nvidia.com/dgx/dgx-spark/hardware.html) | Included |
| Printable parts | 8 | One base, shroud, lid and badge, four identical brackets. Budget one 1 kg spool per colour for trial parts and reprints. [Prusament PETG](https://www.prusa3d.com/en/product/prusament-petg-filament/) · [ASA alternative](https://www.prusa3d.com/product/prusament-asa-filament/) | 70–125 for two spools |
| Socket-head screws | 8 | M3 × 16 mm, ISO 4762, non-countersunk head. [McMaster search](https://www.mcmaster.com/products/screws/socket-head-screws~/metric-high-strength-steel-socket-head-screws/) | 5–12 with nuts and washers |
| Hex nuts and flat washers | 8 each | M3 ISO 4032 nut, M3 narrow flat washer (about 7 mm OD). [Hex nuts](https://www.mcmaster.com/products/hex-nuts/) · [Metric washers](https://www.mcmaster.com/products/washers/metric-general-purpose-washers/) | Included in hardware estimate |
| Rubber feet | 4 | 10–13 mm low-profile self-adhesive silicone/rubber feet; keep original Spark feet. [3M Bumpon](https://www.3m.com/3M/en_US/p/c/tapes/bumpon-protective-products/) | 4–10 |
| Badge adhesive and optional fit pads | 1 set | Thin removable double-sided transfer tape; optional 0.5–1 mm compliant pads trimmed to bracket faces. [3M removable adhesive products](https://www.3m.com/3M/en_US/p/c/tapes/double-sided/) | 4–12 |
| Dedicated USB media | 2+ | Prefer wired USB-C storage and verify capacity against the actual recovery image and model package. Keep vendor recovery media separate from update media. A 128 GB USB drive is a planning size, not an image requirement. [Kingston DataTraveler 80 M](https://www.kingston.com/en/usb-flash-drives/datatraveler-80-m-usb-c-flash-drive) | 30–65 total, larger media priced separately |
| USB keyboard and mouse, HDMI display and cable | 1 each | Reuse existing wired peripherals; use appropriately rated USB-C adapters for USB-A devices. The stock supply occupies one USB-C port. [NVIDIA installation](https://docs.nvidia.com/dgx/dgx-spark/first-boot.html) | 0 if reused |
| Calipers, hex key and small wrench | 1 each | Measure full fit of the original Spark and avoid damage to chassis. Reuse workshop tools. | 0 if reused |
| Wall energy meter, probe thermometer, sound meter | 1 each | Use a local mains-rated meter and known/calibrated probes. Borrow for the first comparison if possible. | 0 if borrowed |
| Tamper-evident seals and archival envelope | As needed | Serial-numbered seal, durable media envelope, and printed matching edition/receipt. Trial material only. Compare tracked sealed-mail rates for commercial rollout. | 5–15 trial allowance |

At the Canadian price baseline, new bench parts and trial consumables are approximately **CAD 10,866–10,987 before tax, shipping, labour and unowned test equipment**. This includes full spools and media. The CAD check gives solid part volumes, whereas slicer volume with infill, brims and failed-print accounting will determine actual filament usage. Pay by documented supplier order only after founder approval.

## Manufacturing and ownership cost inputs

For an internal small-run estimate, a provisional two-colour print may consume 0.35–0.55 kg at CAD 35–63 per kg, roughly CAD 12–35 material. Assume 12–24 printer hours at CAD 0.50 per hour for electricity and machine wear, approximately CAD 6–12. Add CAD 13–34 fasteners, feet and adhesive, and 1–2 assembly hours at CAD 40–70 per hour. This yields **about CAD 71–221** per printed mechanical set for materials, printer and assembly, before reprints, finishing, test overhead and Spark procurement. Validate actual quantities from the slicer and paid labour invoices. [Commercial model](../../docs/commercial-model.md)

Annual appliance electricity in CAD = `average wall watts × 8.76 × duty fraction × all-in CAD/kWh`. A measured seven-day aggregate in kWh times `365 / 7` times the actual tariff is preferable. Illustrative always-on averages of 60, 100 and 180 W at an assumed CAD 0.16/kWh cost about CAD 84, 140 and 252 annually. Those watts are planning scenarios. Add monitor, idle periods and applicable power tariff separately; do not use the PSU rating as measured consumption. Track storage replacement, shipping, update media and service time separately from power.
