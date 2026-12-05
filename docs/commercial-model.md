# Bymyself One commercial model

Commercial model, 5 December 2026. Quinze Softwares Inc. offers Bymyself One for outright purchase or monthly rental. The first customer segment is households that want one shared appliance with private activity per member. Individuals working from home can use the same home-owned appliance for private professional work. The website lists US$10,400 to purchase and US$420 per month to rent before applicable taxes. These prices use the base scenarios below. The company confirms terms and availability before accepting an order.

## What the customer gets

- **Purchase.** One payment buys the appliance and includes two years of signed software and model updates on sealed physical media. Buyers keep the media and can continue using their hardware and legitimately acquired versions indefinitely without recurring fees, activation, or internet access. Extended service, later updates, and upgrades can be optional purchases.
- **Rental.** A recurring payment covers use of a company-owned appliance, the scheduled physical update service, and support during the hire. Model a minimum utilization rate across the fleet through sizing and turnaround, without telemetry or remote shutdown. Pilot return, local export, and documented data-erasure procedures before offering rentals. Publish cancellation, loss, damage, and data-handling terms before a paid pilot.
- **Offline sharing preview.** The appliance owner can invite named members on a dedicated, physically isolated offline network. Each client must connect only to that network. Standalone keeps the appliance disconnected and discovery disabled. Trusted HTTPS setup, compatible offline endpoints, physical isolation checks, and measured household capacity guide rollout. [Offline network qualification](../hardware/security/README.md) · [Household benchmark](../hardware/benchmarks/README.md#household-capacity-protocol)
- **Household roadmap.** Private memory and documents, explicit family shares, child and guest controls, separate professional workspaces, and fair allocation of asynchronous jobs require their own acceptance evidence. The preview supports temporary conversations with one local model request at a time. [Household accounts and workspaces](bymyself-os.md#household-accounts-and-workspaces)
- **Update experience.** Mail a numbered sealed kit, including a printed release summary and verification instructions. The appliance checks its local trust anchor, package integrity, target platform, and approved version before applying an update. Customers keep the kit. The Privacy Passport records the media ID, version, verification result, and recovery state. Personal visits are an optional separately quoted service and excluded from the standard cost model.

## Purchase unit economics

Example model in USD, before tax, duty, foreign exchange, or retail channel fees. The hardware figure uses a retailer snapshot for the NVIDIA DGX Spark Founders Edition 128 GB / 4 TB. NVIDIA's posted February 2026 MSRP adjustment is reference context. Refresh price, supply, warranty and country-specific quotes before procurement. Every remaining figure is an internal assumption. [B&H listing](https://www.bhphotovideo.com/c/product/1927297-REG/nvidia_940_54242_0000_000_dgx_spark_founders_edition.html) · [NVIDIA MSRP announcement](https://forums.developer.nvidia.com/t/2-23-2026-price-change-announcement/361713)

| Cost per order | Base USD | Basis |
| --- | ---: | --- |
| DGX Spark, stock power supply and cooling | 5,299 | Retail scenario, not a supplier agreement |
| Printed enclosure, fasteners and mechanical parts | 155 | Low-volume material, printing and print rejects |
| Assembly, QA and security verification | 225 | 3 hours × $75 fully loaded |
| Offline setup and installation materials | 65 | Trusted installer workflow, labels and passport |
| Protective packaging | 48 | Reusable packaging estimate |
| Outbound shipment | 65 | Tracked domestic shipment estimate |
| Physical updates, two years | 156 | Four kits at $39 including media, sealing, handling and tracked dispatch |
| Update engineering and signing allocation | 185 | Share of packaging, signing ceremony, recovery and validation |
| Warranty and failure reserve | 300 | Parts, labour and return shipping reserve |
| Support allocation | 185 | Offline setup and troubleshooting time |
| Inventory financing and cash reserve | 100 | Working-capital allowance for purchase stock |
| Allocated operating cost | 200 | Fulfillment, compliance and overhead allowance |
| **Total before payment fees** | **6,983** | Model contribution cost |

A 28% target contribution after assumed payment fees of 3% plus $0.30 yields `(6,983 + 0.30) ÷ (1 − 0.03 − 0.28) = $10,120.72`. Cash acquisition is the basis for the example. Any optional installment product needs an independently costed finance and consumer-terms review. At $10,400 the modeled contribution is approximately $3,105 or 29.9%, before taxes and unallocated company costs. These values are internal inputs for pricing research.

## Rental unit economics

Hold a serviced fleet with a 36-month life in the model. Initial fleet capital is `$5,299 + $155 + $225 + $65 + $48 = $5,792`. Assume 85% paid utilization, a 9% nominal annual cost of capital, and 10% residual value. Reserve $102 per billed month for physical update media and release work ($22), support ($24), shipping and turnaround ($22), warranty and refurbishment ($23), and loss and collection ($11). Pass-through taxes and channel fees are excluded. Target 25% of revenue after those modeled reserves, inclusive of payment cost within the $11 allowance until a provider quote is available.

For asset cost `A`, residual fraction `s`, nominal monthly cost of capital `r`, months `n`, utilization `u`, allowance `v`, and target contribution fraction `m`, use:

```text
recovery = (A - s*A/(1+r)^n) * r/(1-(1+r)^(-n))
monthly rental floor = (recovery/u + v)/(1-m)
```

The base scenario yields a floor of $402.84 per paid month. At $420 the modeled contribution is approximately $118 or 28.1% per paid month. Cash is spent before rental revenue arrives. Model idle and return intervals, replacement stock, major losses, and warranty overlap explicitly in fleet cash forecasts. Add regional delivery and return costs before committing to a service area.

| Scenario | DGX Spark USD | Rental inputs (utilization / annual capital / residual) | Purchase floor | Rental floor per paid month |
| --- | ---: | --- | ---: | ---: |
| Lower hardware cost | 4,699 | 90% / 7% / 15% | $9,251 | $345 |
| Base | 5,299 | 85% / 9% / 10% | $10,121 | $403 |
| Stress | 6,299 | 65% / 12% / 0% | $11,570 | $599 |

Customer electricity is location-specific. Use measured wall power from the prototype and the customer's tariff. An example assumption of 120 W for 4 hours and 30 W for 20 hours each day is 394 kWh per year, or about $59 at $0.15/kWh. These are illustrative duty-cycle inputs and rates. Replace them with benchmark data and the intended market's tariff before estimating customer operating costs.

## Commercial readiness

Secure supplier, print and fulfillment quotes, verify model and software distribution rights, qualify fit and thermal performance, demonstrate the isolation and update/recovery procedure, and perform a real support and warranty exercise. Pilot domestically with a limited cohort and assess utilization, failures, handling time, update cost and return hygiene before expanding distribution. Distribution discussions can start before the paid pilot. Commercial OEM and redistribution rights require an approved licensing framework. [Licensing proposal](licensing-proposal.md) · [Hardware development](../hardware/README.md)
