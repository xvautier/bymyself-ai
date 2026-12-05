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

## Household capacity protocol

Run this separately from the loopback baseline on the physical Spark with its stock cooling and power supply. Use a dedicated, verified offline network and 2–5 independent member sessions. Use synthetic questions, documents and household or private work roles. Record the exact unit SKU, memory and storage configuration, runtime and model hash, firmware, quantization, context limit, output limit, client/browser versions, and the network evidence. A Spark hardware specification cannot establish a usable household capacity. [Dedicated offline sharing](../security/README.md#dedicated-offline-sharing) · [Preview setup](../../device/README.md)

| Active members | Repeatable workload |
| --- | --- |
| 1 baseline | Run one short conversation with a follow-up, one document lookup on a fixed fixture, and one longer reviewed draft. Save cold and warm times for comparison. |
| 2 | Use two independent contexts, one shorter chat and one longer draft. Start once staggered and once simultaneously. Repeat with first requester reversed and verify that one member's session revocation leaves the other connected. |
| 3 | Add a third session. Run three short bursts against a longer draft, then introduce a staggered follow-up wave. After content access ships, add a family item and verify that both authorized and unshared fixture results follow their ACLs. |
| 5 | Synchronize a five-member burst, then replay a mixed staggered trace. Include a long private draft, two brief follow-ups, and two independent retrieval tasks when document indexes are available. Repeat with resumable background work and child/professional scopes once those features ship. |

1. Capture isolation evidence and run the 1-member baseline before any load increase. Test all browser enrollments by named one-time invitation and give each session a distinct synthetic canary. Preserve the same prompts and expected outcomes for comparisons. Preview tests cover serial inference, busy handling, and ephemeral client context. Exercise persistent documents, roles and queued agents when those features are implemented.
2. Run at least three repetitions per load pattern. Record both cold and warm starts and use a fixed synthetic corpus. Set the household’s acceptance criteria for prompt completion, tail wait, and acceptable noise or heat before collecting results. Record rejected, cancelled, retried and incorrect jobs as outcomes. Distinguish the appliance’s busy response from a request actually admitted to a scheduler.
3. Record per-member admission and queue time, end-to-end latency, completion rate and worst wait. Record time to first token only if instrumented at the model or streaming layer. The preview waits for a full response at the browser. Also capture peak unified-memory use and headroom, disk capacity, throttling, wall energy and sustained temperatures. Record median and sample count. Use percentiles such as p95 only with adequate repeated samples and publish the sample size.
4. Enforce a pass on isolation and correctness before performance is reported. Verify no cross-member canary exposure. Verify cancellation and session revocation, then verify workspace ACLs, restored snapshots and job ownership as those layers ship. For scheduled workloads, repeat a 5-member run with a deliberately long job and background batch. Compare each member’s wait and completion rate with the same trace without background jobs. Investigate starvation, memory pressure and repeated refusals before increasing concurrency. Retain enough disk for updates and recovery under peak load.
5. Keep traces local using synthetic IDs and timing or resource summaries. Fill one result record per configuration, report where the agreed acceptance criteria first fail, and revisit the model, workload limits, or hardware tier. Publish only the measured configuration and its exact tested load.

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
