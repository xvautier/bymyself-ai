# Thermal and acoustic evaluation

The first use case is the intact NVIDIA cooler, with the stock chassis exposed in its specified horizontal orientation. The external 240 W adapter stays on an open surface. The 140 W GB10 thermal design rating and 240 W power-supply rating describe design capacity. Actual wall power, surface temperatures, workload temperature and acoustic results must be measured. NVIDIA lists 5–30 °C as ideal and 10–90% non-condensing humidity. Keep 100 mm clear in front, 20 mm on each side and 400 mm behind. Inspect the device for its specific airflow openings before locating sensors or clips. [NVIDIA environmental and power specifications](https://docs.nvidia.com/dgx/dgx-spark/hardware.html) · [NVIDIA clearances](https://www.nvidia.com/content/dam/en-zz/Solutions/dgx-spark/DGX-Spark-Quick-Start-Guide.pdf#page=6)

The vented print is an unpowered passive concept. Slots and thermal headroom require measured qualification even if the opening area seems large. The v0.1.0 assembly carries no claims about acoustic isolation, compliance, safe surface temperature, or safe operation under the shell.

## Bench test sequence

1. Use a wall energy meter rated for the local mains outlet and adapter, a calibrated ambient temperature probe, a second probe for exhaust, and preferably a sound-level meter. Put the microphone on a stand one metre from the front at device height. Keep probes and cables out of the vents. Record room temperature, room noise, geometry, firmware, the runtime/model/hash and exact workload in the [result log](../benchmarks/README.md#result-record).
2. Start with bare hardware on a flat bench. Confirm normal boot, clear vents and unobstructed cables. Record 15 minutes idle, run a short known local task and inspect logs before sustained load. Then capture at least 45 minutes of representative sustained work. Keep the last 10 minutes of measurements for comparison and extend the test if temperatures are still drifting. Allow the unit to cool to the same idle baseline between configurations.
3. After the dry fit and the bare baseline, compare the base alone with the stock Spark resting on its own feet. The shroud, lid and side brackets remain removed. Use the same ambient conditions, power meter, noise position and workload. Collect at least three repeat runs if the short runs agree. Inspect the tray for deformation and the Spark for thermal limit events.
4. Stop immediately for odour, deformation, unexpected fan behaviour, apparent inlet blockage, thermal alarms, throttling or any unexpected shutdown. After a normal controlled shutdown, unplug if safe and return to the bare module. Do not repeat under load until the cause is understood. Stop a comparison even without an alert if the ambient range cannot be held or the unit is behaving outside its vendor baseline.
5. For early comparison only, investigate a temperature increase of 3 °C or more at comparable ambient, a sound level increase of 3 dBA or more above baseline, a sustained slowdown over 5%, or repeated clock throttling. These are engineering review triggers. Final acceptance limits require vendor guidance, measured duty cycles and the applicable qualified lab process.

Example read-only sampling commands for DGX OS. Expect the supportable GPU fields and Linux thermal zone outputs to vary with firmware. Mark unsupported fields; use the wall meter for electrical consumption.

```sh
nvidia-smi -q -d TEMPERATURE,POWER,PERFORMANCE
nvidia-smi --query-gpu=timestamp,temperature.gpu,utilization.gpu,clocks.gr --format=csv -l 5
for zone in /sys/class/thermal/thermal_zone*; do
  test -r "$zone/type" && test -r "$zone/temp" || continue
  paste "$zone/type" "$zone/temp"
done
```

Run the continuous sampler in its own terminal and stop with `Ctrl-C`. Record sound with an A-weighted meter and consistent interval, and record ambient noise separately. Smartphone readings can help compare two configurations informally. External measurements apply to the whole appliance and adapter, whereas chip counters cover a smaller scope. [NVIDIA DGX Spark known issues](https://docs.nvidia.com/dgx/dgx-spark/known-issues.html) · [NVIDIA SMI documentation](https://docs.nvidia.com/deploy/nvidia-smi/)

## Powered enclosure development gate

Obtain NVIDIA/OEM guidance before using any close-fitting shroud on powered hardware. Reconcile the industrial design with measured front intake and rear exhaust, projected connector travel, non-obstructing replaceable grilles, and any required channel separation. Bench-test an open mockup first. Review flame behavior of the actual production materials, touch temperatures, support and fastener durability, safe access to ports, external power supply strain relief and clearances, creepage for any added circuit, ESD/EMC, transport, dust and maintenance. If additional fans are needed, specify a removable controlled module that cannot impinge on the stock airflow path during failure. No enclosure fan or electrical modification is included in v0.1.0.
