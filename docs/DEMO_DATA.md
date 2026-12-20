> Batch 17 note: the sample data is now a single client, Heirs Energies (Nigeria, Lagos and Rivers State, OML 17), about 273 assets. Earlier counts below are outdated.

# Sample data

CATS can fill itself with realistic, fictional data for demonstrations, training and testing.

- **Windows bundle:** loaded automatically on the first start. Put `DEMO_DATA=false` in `settings.env` to start with only the small basic seed. Delete the `data` folder to start again.
- **Local or server:** set `DEMO_DATA=true` (with `SEED=true` in production) before the first start, or run `npm run build -w server` then `npm run demo-data -w server`.
- It runs once. If the data is already loaded it does nothing, so it never duplicates.
- Never use it on a database that holds real data.

## What is loaded (same every time)
| Area | Amount |
|---|---|
| Assets | 394 added to the 12 basic ones: oil and gas (pressure equipment, Ex equipment, safety-critical elements, lifting, instruments), FMCG (production lines, CCP equipment, cold chain, weighing, ingredient lots), chemicals, licences, devices, equipment. Spread over 14 sites in Nigeria and Ghana, with a Heirs Consumer Goods business unit |
| People | 18 more (27 in all) across all seven roles. Password for everyone: `Cats@2026!` |
| Compliance | About 73% compliant, 9% at risk, 18% non-compliant, with verified, pending, rejected and missing evidence |
| Work | Recurring plans, open and completed work orders, inspection records, some overdue |
| Chemicals | 26 stocked chemicals with receipts and usage, low and empty stock, two deliberate storage conflicts, two disposal requests |
| Other | Spare parts with stock movements, transfer requests, retire and suspend requests, compliance exceptions, alerts (some acknowledged), about 900 backdated audit events |

Names, certificate numbers and tags are made up. Intervals follow common practice and are examples only.
