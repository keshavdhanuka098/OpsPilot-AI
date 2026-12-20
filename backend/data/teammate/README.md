# Teammate evidence database (read-only)

| File | What it is |
|---|---|
| `teammate_incidents.db` | The delivered `opspilot.db`, byte-identical (see `MANIFEST.sha256`). Renamed only so it can never be mistaken for the application database. |
| `source/create_db.py`, `source/schema.sql` | The teammate's generator and schema, unmodified, kept for provenance. |

* OpsPilot opens `teammate_incidents.db` with SQLite `mode=ro`; it never writes to it, and never merges it into `OPSPILOT_DB`.
* **Do not run `source/create_db.py` in place if you want to keep a pristine copy.** It deletes and recreates `opspilot.db` next to itself
  (that is `source/opspilot.db`, not the bundled file), so the bundled `teammate_incidents.db` is not affected, but any other copy you place beside it would be.
* The data is synthetic (seeded generator). Documentation: `docs/DATASET_INTEGRATION.md`.
