# Founder performance evaluation

No Spark benchmarks have been run for v0.1.0. Performance claims require measured traces for the exact hardware, image, runtime and model, with the chassis exposed for this revision. Record failed runs as well as successful runs. The aim is to see which recurring tasks the founder can complete reliably, how long they take, and what they cost to run.

| Workload | Method | Completion criteria |
| --- | --- | --- |
| Read local material | Retrieve answers and source locations from a synthetic document set or founder-approved offline folder. Run the bundled two-task fixture first. | Compare all required fields and source identifiers with known answers. Record unanswered fields and unsupported claims. |
| Draft and revise | Give the same brief, source text and editorial limits to each model. Record operator time and how many revisions are needed. | Human review against the supplied facts, constraints and usable final deliverable. |
| Analyze a file | Sum and cross-check a known CSV, reconcile receipts and produce a summary with discrepancies. | Exact calculations and a correct list of exceptions. Archive synthetic fixture hashes. |
| Maintenance and recovery | Cold start, local login, load the model, install a test update with positive and negative signatures, then restore from dedicated media. | Repeatable local health checks and recovery with expected state. Retain update evidence in the local Privacy Passport. |
| Sustained load | Run the same fixed set repeatedly after warming up and also after the process unloads the model. Use the [thermal comparison](../thermal/README.md). | Report throughput with quality, power, and temperature. Track incomplete tasks, freezes, throttling and timeouts. |

## Runnable local baseline

Stage a versioned ARM64 local inference runtime and an independently hash-verified, locally licensed model on approved media. NVIDIA provides a Spark Ollama playbook. Use Ollama as an optional development dependency rather than installing it on the connected network. Use a locally installed model tag, run with the daemon bound only to `127.0.0.1:11434`, and disable Ollama cloud features (`OLLAMA_NO_CLOUD=1`). Confirm the model and dependent GPU libraries are available offline, recorder utilities are on disk, and the machine meets the [commissioning checks](../security/README.md). This exercises the stock Spark local runtime. Bymyself OS integration on Spark requires its own validation.

```sh
ollama list
python3 hardware/benchmarks/run_ollama.py --model founder-fixture --repeat 5
python3 hardware/benchmarks/run_ollama.py --model founder-fixture --repeat 3 --cold
```

Use your reviewed local tag in place of `founder-fixture`. The runner connects directly to loopback and has no remote-host option. Each run prints a JSON report with per-task pass/fail, total wall time, time to first answer token, and runtime token counts where available. Exit `0` means every strict synthetic check passed; exit `1` indicates an incorrect answer, timeout or service error. `--cold` first asks the runtime to unload the test model, then sets `keep_alive` to zero between requests. Record model SHA-256 and build identifiers separately. These small fixtures measure extraction correctness and responsiveness, not real-world assistant quality. [NVIDIA Ollama playbook](https://build.nvidia.com/spark/ollama) · [Ollama local API](https://docs.ollama.com/api/generate) · [Ollama cloud opt-out](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

## Result record

Use one log per configuration and retain raw samples offline. Keep the room and software constant for like-for-like comparison. Report median with sample size, p95 only with enough observations to be meaningful, sample range, and wall-meter Wh per task and elapsed test duration. Use placeholders for unsupported values rather than zero. For throughput, also report completion reliability and quality.

| Field | Run result |
| --- | --- |
| Date, operator, chassis, firmware, model/runtime and fixture hashes | |
| Bench mode, ambient °C, background dBA, meter models and positions | |
| Workload, run count, cold/warm, and successful/attempted | |
| Time to first token, end-to-end seconds, operator review time | |
| Output tokens/second, answer correctness, incomplete results | |
| Average and peak wall W, test Wh, Wh per completed task | |
| GPU/SoC temperature fields, case and exhaust °C, sustained throttle indicators | |
| A-weighted sound at one metre, subjective fan changes, stops or anomalies | |
| Estimated annual kWh and actual energy tariff | |
