# Monthly category key migration

Run from the repository root with Application Default Credentials for the BudgetApp project. The script limits reads to category names, existing keys and snapshot metadata for January 2023 through December 2026. It never reads transactions. Local files in `backups/category-keys/` contain private category names and document identifiers. Keep them out of version control.

1. Run `node scripts/category-keys.cjs preview`. This prints the path to a read-only plan.
2. Review gaps, repeated names and likely renames. Create a local rules file. For example, `{"mappings":[["Old name","New name"]],"separate":{"012023/recordId":"alternate group"}}`. Each explicit override takes precedence over automatic name grouping. Give records the same override to group them.
3. Run `node scripts/category-keys.cjs regroup PLAN.json RULES.json` offline. Review the new plan and resolve any conflicts. Reuse this reviewed file so the proposed IDs stay fixed.
4. After explicit approval, run `node scripts/category-keys.cjs apply REVIEWED.json --confirm-budgetapp-fcb30`. Avoid category edits during the run. The script rechecks scope, current versions and proposed changes, saves a before file, and updates only missing keys with document version checks. Each batch of up to 400 writes is atomic. The entire run is not atomic.
5. The script rereads the same category collections and verifies all expected keys and names. If interrupted, compare a new preview against the before file and the log of confirmed batches. A timeout can leave a committed batch absent from the log. Resolve any discrepancy before retrying. For rollback, only remove keys that were absent before and still match the assigned IDs, after checking for subsequent changes and copies.

Run offline checks with `node --test scripts/category-keys.test.cjs`.
