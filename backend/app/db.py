import inspect
import json
import math
import os
import re
import sqlite3
from datetime import date
from pathlib import Path
from typing import Optional

from .config import DB_PATH

_SCHEMA = (Path(__file__).parent / "schema.sql").read_text()


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def row_to_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    for key in ("conversions", "aliases", "zones"):
        if key in d and isinstance(d[key], str):
            try:
                d[key] = json.loads(d[key])
            except ValueError:
                pass
    return d


def init_db() -> None:
    conn = get_db()
    try:
        conn.executescript(_SCHEMA)
        # Create member_descriptions cache table if not exists
        conn.execute(
            """CREATE TABLE IF NOT EXISTS member_descriptions (
                member_id INTEGER NOT NULL,
                test_type_id INTEGER NOT NULL,
                description TEXT NOT NULL,
                generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (member_id, test_type_id),
                FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
                FOREIGN KEY (test_type_id) REFERENCES test_types(id) ON DELETE CASCADE
            )"""
        )
        # Whole-member AI health analysis (JSON), cached with a hash of the data
        # it was generated from so the UI can flag it as stale when results change.
        conn.execute(
            """CREATE TABLE IF NOT EXISTS member_analyses (
                member_id INTEGER PRIMARY KEY,
                analysis TEXT NOT NULL,
                results_hash TEXT,
                generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
            )"""
        )
        # Migration: add columns that older databases predate.
        mcols = {r["name"] for r in conn.execute("PRAGMA table_info(members)")}
        if "private" not in mcols:
            # Default 0 — an upgrade must never hide someone's results from them.
            conn.execute("ALTER TABLE members ADD COLUMN private INTEGER NOT NULL DEFAULT 0")
            conn.commit()
        if "medical_info" not in mcols:
            conn.execute("ALTER TABLE members ADD COLUMN medical_info TEXT")
            conn.commit()
        if "medications" not in mcols:
            conn.execute("ALTER TABLE members ADD COLUMN medications TEXT")
            conn.commit()

        rcols = {r["name"] for r in conn.execute("PRAGMA table_info(results)")}
        if "qualifier" not in rcols:
            conn.execute("ALTER TABLE results ADD COLUMN qualifier TEXT")
            conn.commit()
        if "value_text" not in rcols:
            _rebuild_results_for_qualitative(conn)

        cols = {r["name"] for r in conn.execute("PRAGMA table_info(test_types)")}

        if "zones" not in cols:
            conn.execute("ALTER TABLE test_types ADD COLUMN zones TEXT")
        if "category_override" not in cols:
            conn.execute("ALTER TABLE test_types ADD COLUMN category_override TEXT")
        dcols = {r["name"] for r in conn.execute("PRAGMA table_info(documents)")}
        if "extraction" not in dcols:
            conn.execute("ALTER TABLE documents ADD COLUMN extraction TEXT")
        if "file_hash" not in dcols:
            conn.execute("ALTER TABLE documents ADD COLUMN file_hash TEXT")
        icols = {r["name"] for r in conn.execute("PRAGMA table_info(document_items)")}
        if "auto_imported" not in icols:
            # Default 0: every row that predates auto-import was decided by a
            # human, which is exactly what 0 means.
            conn.execute("ALTER TABLE document_items ADD COLUMN auto_imported INTEGER NOT NULL DEFAULT 0")
            conn.commit()
        if "raw_taken_at" not in icols:
            conn.execute("ALTER TABLE document_items ADD COLUMN raw_taken_at TEXT")
            conn.commit()
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_member ON documents(member_id)")
        conn.commit()

        # Idempotent catalog sync runs on every startup so newly added SEED_TESTS,
        # aliases, unit conversions, and fallback reference bounds reach existing
        # installations before category/zone normalization and migrations run.
        _sync_seed_catalog(conn)

        # Category/zone sync is authoritative and cheap — it re-applies whenever
        # the reference definitions in code change, so it runs every startup.
        _migrate_categories_and_zones(conn)

        # These are one-time data backfills over every document/result row. Gate
        # them on a stored schema version so they stop full-scanning the table on
        # every boot once they've run.
        SCHEMA_VERSION = 2
        cur = conn.execute("SELECT value FROM settings WHERE key = 'schema_version'").fetchone()
        applied = int(cur["value"]) if cur and str(cur["value"]).isdigit() else 0
        if applied < 1:
            _migrate_document_lifecycle(conn)
            _migrate_clean_filenames(conn)
            _migrate_document_status(conn)
        if applied < 2:
            _reconcile_duplicate_test_types(conn)
            _reconcile_pending_documents(conn, use_ai=True)
        if applied < SCHEMA_VERSION:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('schema_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(SCHEMA_VERSION),),
            )
            conn.commit()
    finally:
        conn.close()


def _migrate_document_lifecycle(conn) -> None:
    # Check if we need to migrate.
    docs = conn.execute("SELECT id, status, extraction FROM documents").fetchall()
    
    from .matching import match_test_type
    from .units import parse_value, to_number
    
    test_types_list = [row_to_dict(r) for r in conn.execute("SELECT * FROM test_types").fetchall()]
    
    for doc in docs:
        doc_id = doc["id"]
        status = doc["status"]
        extraction = doc["extraction"]
        
        # Check if document_items already exist for this document
        existing_items = conn.execute("SELECT COUNT(*) FROM document_items WHERE document_id = ?", (doc_id,)).fetchone()[0]
        if existing_items > 0:
            continue
            
        if status == 'committed':
            # Set to fully_imported
            conn.execute("UPDATE documents SET status = 'fully_imported' WHERE id = ?", (doc_id,))
            # Fetch results for this document
            results = conn.execute("SELECT * FROM results WHERE document_id = ?", (doc_id,)).fetchall()
            for r in results:
                # Get test type name
                tt_row = conn.execute("SELECT name FROM test_types WHERE id = ?", (r["test_type_id"],)).fetchone()
                tt_name = tt_row["name"] if tt_row else "Unknown Test"
                # Backpopulate document_items
                conn.execute(
                    """INSERT INTO document_items (
                        document_id, raw_name, raw_value, raw_value_text, raw_unit, raw_qualifier, raw_flag,
                        raw_ref_low, raw_ref_high, page_number, test_type_id, status, result_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'imported', ?)""",
                    (
                        doc_id,
                        tt_name,
                        r["value"],
                        r["value_text"],
                        r["unit"],
                        r["qualifier"],
                        r["flag"],
                        r["ref_low"],
                        r["ref_high"],
                        r["test_type_id"],
                        r["id"]
                    )
                )
        elif status == 'extracted':
            # Set to needs_review
            conn.execute("UPDATE documents SET status = 'needs_review' WHERE id = ?", (doc_id,))
            if extraction:
                try:
                    data = json.loads(extraction)
                    results = data.get("results", [])
                    
                    for r in results:
                        name = r.get("test_name")
                        value, parsed_qual = parse_value(r.get("value"))
                        qualifier = r.get("qualifier") or parsed_qual
                        if qualifier not in ("<", ">"):
                            qualifier = None
                        unit = (r.get("unit") or "").strip()
                        value_text = (r.get("value_text") or "").strip() or None
                        if (value is None and value_text is None) or not name or not str(name).strip():
                            continue
                            
                        ref_low = to_number(r.get("ref_low"))
                        ref_high = to_number(r.get("ref_high"))
                        tt = match_test_type(
                            name, test_types_list,
                            is_qualitative=(value is None and value_text is not None),
                        )
                        tt_id = tt["id"] if tt else None
                        
                        conn.execute(
                            """INSERT INTO document_items (
                                document_id, raw_name, raw_value, raw_value_text, raw_unit,
                                raw_qualifier, raw_flag, raw_ref_low, raw_ref_high, page_number,
                                test_type_id, status
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_review')""",
                            (
                                doc_id,
                                name,
                                value,
                                value_text,
                                unit,
                                qualifier,
                                r.get("flag"),
                                ref_low,
                                ref_high,
                                r.get("page_number") or 1,
                                tt_id
                            )
                        )
                except Exception as e:
                    print("Failed migrating legacy extraction:", e)
        conn.commit()


def _rebuild_results_for_qualitative(conn) -> None:
    """Relax value/value_canonical to nullable and add value_text.

    SQLite can't drop a NOT NULL constraint in place, so the table is rebuilt.
    Every existing row is numeric, so it copies across unchanged.
    """
    conn.commit()
    conn.execute("PRAGMA foreign_keys=off")
    conn.executescript(
        """
        CREATE TABLE results_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
            test_type_id INTEGER NOT NULL REFERENCES test_types(id) ON DELETE CASCADE,
            document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
            taken_at TEXT NOT NULL,
            value REAL,
            unit TEXT NOT NULL,
            value_canonical REAL,
            value_text TEXT,
            ref_low REAL,
            ref_high REAL,
            ref_low_canonical REAL,
            ref_high_canonical REAL,
            flag TEXT,
            qualifier TEXT,
            note TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO results_new
            (id, member_id, test_type_id, document_id, taken_at, value, unit,
             value_canonical, ref_low, ref_high, ref_low_canonical,
             ref_high_canonical, flag, qualifier, note, created_at)
        SELECT id, member_id, test_type_id, document_id, taken_at, value, unit,
               value_canonical, ref_low, ref_high, ref_low_canonical,
               ref_high_canonical, flag, qualifier, note, created_at
        FROM results;
        DROP TABLE results;
        ALTER TABLE results_new RENAME TO results;
        CREATE INDEX IF NOT EXISTS idx_results_member_test ON results(member_id, test_type_id, taken_at);
        CREATE INDEX IF NOT EXISTS idx_results_document ON results(document_id);
        """
    )
    conn.execute("PRAGMA foreign_keys=on")
    conn.commit()


def _migrate_categories_and_zones(conn) -> None:
    """Assign every test type a keyword-derived category and attach known
    interpretation bands. Idempotent — safe to run on every startup."""
    from .reference import ZONES, categorize

    rows = conn.execute("SELECT id, name, slug, category, zones, category_override FROM test_types").fetchall()
    for r in rows:
        if r["category_override"]:
            cat = r["category_override"]
        else:
            cat = categorize(r["name"])
        if cat != r["category"]:
            conn.execute("UPDATE test_types SET category = ? WHERE id = ?", (cat, r["id"]))
        # Curated bands are authoritative: sync markers that have them, and clear
        # any stale bands from markers that no longer do (they revert to the lab
        # reference range).
        desired = json.dumps(ZONES[r["slug"]]) if r["slug"] in ZONES else None
        if r["zones"] != desired:
            conn.execute("UPDATE test_types SET zones = ? WHERE id = ?", (desired, r["id"]))
    conn.commit()


def _migrate_clean_filenames(conn) -> None:
    """Updates legacy documents to display their clean, organized stored filenames instead of the raw original uploaded names."""
    docs = conn.execute("SELECT id, stored_name, filename FROM documents").fetchall()
    for d in docs:
        if d["stored_name"] and "/" in d["stored_name"]:
            clean_name = d["stored_name"].split("/")[-1]
            if d["filename"] != clean_name:
                conn.execute("UPDATE documents SET filename = ? WHERE id = ?", (clean_name, d["id"]))
    conn.commit()


def _migrate_document_status(conn) -> None:
    """Fixes documents whose status is out of sync with their actual remaining document_items review counts."""
    docs = conn.execute("SELECT id FROM documents").fetchall()
    for d in docs:
        doc_id = d["id"]
        # Check if they have document_items
        has_items = conn.execute("SELECT 1 FROM document_items WHERE document_id = ? LIMIT 1", (doc_id,)).fetchone()
        if not has_items:
            continue
            
        needs_review_count = conn.execute("SELECT COUNT(*) FROM document_items WHERE document_id = ? AND status = 'needs_review'", (doc_id,)).fetchone()[0]
        imported_count = conn.execute("SELECT COUNT(*) FROM document_items WHERE document_id = ? AND status = 'imported'", (doc_id,)).fetchone()[0]
        
        if needs_review_count > 0:
            if imported_count > 0:
                new_status = 'partially_imported'
            else:
                new_status = 'needs_review'
        else:
            if imported_count > 0:
                new_status = 'fully_imported'
            else:
                new_status = 'failed'
                
        # Update documents table if status changed
        current_status = conn.execute("SELECT status FROM documents WHERE id = ?", (doc_id,)).fetchone()["status"]
        if current_status != new_status:
            conn.execute("UPDATE documents SET status = ? WHERE id = ?", (new_status, doc_id))
    conn.commit()


# ---------------------------------------------------------------------------
# Catalog synchronization, duplicate test_type reconciliation, and shared
# deterministic + AI pending-document reconciliation helpers
# ---------------------------------------------------------------------------

_SMEAR_MORPHOLOGY_MAP = {
    "rbc": ("RBC Morphology", "rbc-morphology"),
    "wbc": ("WBC Morphology", "wbc-morphology"),
    "platelets": ("Platelet Morphology", "platelet-morphology"),
    "platelet": ("Platelet Morphology", "platelet-morphology"),
}
_FORBIDDEN_MORPHOLOGY_BARE = {"rbc", "wbc", "platelets", "platelet"}
_BARE_BLOOD_URINE_COLLISIONS = {
    "glucose", "sugar", "protein", "albumin", "bilirubin", "blood",
    "wbc", "rbc", "white blood cells", "red blood cells",
    "white blood cell", "red blood cell", "leukocytes", "leucocytes",
    "leukocyte", "leucocyte",
}

_URINE_ANCHOR_RE = re.compile(
    r"\b("
    r"urine|urinary|urinalysis|specific\s+gravity|sp\.?\s*gr\.?|"
    r"urobilinogen|ketones?|nitrites?|leukocyte\s+esterase|leucocyte\s+esterase|"
    r"pus\s+cells?|epithelial|casts?|hyaline|crystals?|mucus|squamous|microalbumin"
    r")\b",
    re.IGNORECASE,
)
_URINE_UNIT_RE = re.compile(r"\b(hpf|lpf)\b", re.IGNORECASE)
_URINE_COMPAT_NAME_RE = re.compile(
    r"\b("
    r"glucose|sugar|protein|albumin|bilirubin|blood|occult|"
    r"wbc|rbc|white\s+blood\s+cells?|red\s+blood\s+cells?|"
    r"leukocytes?|leucocytes?|erythrocytes?|"
    r"ph|color|colour|appearance|clarity|turbidity|"
    r"bacteria|yeast|fungal|parasites?|trichomonas"
    r")\b",
    re.IGNORECASE,
)
_BLOOD_ONLY_NAME_RE = re.compile(
    r"\b("
    r"hemoglobin|haemoglobin|hematocrit|haematocrit|mcv|mch|mchc|rdw|mpv|pdw|plcr|"
    r"neutrophils?|lymphocytes?|monocytes?|eosinophils?|basophils?|granulocytes?|nucleated|"
    r"cholesterol|triglycerides?|hdl|ldl|vldl|apolipoprotein|lipoprotein|homocysteine|"
    r"tsh|thyroxine|triiodothyronine|ft3|ft4|ferritin|transferrin|tibc|"
    r"folate|folic|vitamin|cobalamin|sodium|potassium|chloride|bicarbonate|carbon\s+dioxide|"
    r"calcium|phosphorus|magnesium|alkaline\s+phosphatase|alt|ast|sgpt|sgot|ggt|"
    r"esr|sedimentation|c-reactive|hs-crp|crp|egfr|egfrnew|bun|urea|uric\s+acid|cystatin"
    r")\b",
    re.IGNORECASE,
)
_BLOOD_SMEAR_TEXT_RE = re.compile(
    r"\b("
    r"normocytic|normochromic|hypochromic|microcytic|macrocytic|"
    r"anisocytosis|poikilocytosis|lymphocytosis|neutrophilia|adequate|smear"
    r")\b",
    re.IGNORECASE,
)
_BLOOD_ONLY_UNIT_TOKENS = (
    "10^3", "10^6", "10³", "10⁶", "103/", "106/", "10e3", "10e6",
    "k/ul", "m/ul", "cumm", "mm3", "/ul", "fl", "pg", "pq",
    "g/dl", "gm/dl", "g/l", "gm/l", "meq/l", "mmol/l", "umol/l", "nmol/l", "pmol/l",
    "u/l", "iu/l", "miu/l", "uiu/ml", "miu/ml", "iu/ml",
    "ng/ml", "ng/dl", "ug/dl", "mcg/dl", "ug/l", "mcg/l",
    "mm/hr", "mm/hour", "mm/h", "ml/min", "ratio", "index",
)

_NAME_HONORIFICS = {
    "mr", "mrs", "ms", "miss", "dr", "master", "smt", "sri",
    "shri", "kum", "baby", "of",
}
_RELATION_RE = re.compile(
    r"\b[wsdc]\s*[/.]?\s*o\b|\b(?:wife|son|daughter|child|care|husband)\s+of\b",
    re.IGNORECASE,
)


def normalize_iso_date(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            return None
    return None


def same_value(a: Optional[float], b: Optional[float]) -> bool:
    if a is None or b is None:
        return a is b
    return abs(a - b) <= 1e-6 * max(1.0, abs(a), abs(b))


def _patient_own_name_tokens(patient_name: str) -> list:
    head = _RELATION_RE.split((patient_name or "").lower(), maxsplit=1)[0]
    return [
        t for t in re.findall(r"[a-z0-9]+", head)
        if len(t) >= 2 and t not in _NAME_HONORIFICS
    ]


def match_patient_name(member_name: str, patient_name: str) -> bool:
    if not patient_name or not patient_name.strip():
        return True
    m = [
        t for t in re.findall(r"[a-z0-9]+", (member_name or "").lower())
        if len(t) >= 2 and t not in _NAME_HONORIFICS
    ]
    p = set(_patient_own_name_tokens(patient_name))
    if not m or not p:
        return True
    given = m[0]
    if given in p:
        return True
    if len(given) >= 4 and any(given in tok for tok in p):
        return True
    return False


def infer_percent_unit(raw_name: Optional[str], raw_unit: Optional[str]) -> str:
    unit = (raw_unit or "").strip()
    if not unit and (raw_name or "").rstrip().endswith("%"):
        return "%"
    return unit


def call_match_test_type(
    name: str,
    test_types: list,
    *,
    is_qualitative: bool = False,
    raw_unit: str = "",
    raw_ref_low: Optional[float] = None,
    raw_ref_high: Optional[float] = None,
    panel_context: Optional[str] = None,
) -> Optional[dict]:
    """Invoke match_test_type with full unit/range/panel kwargs, falling back
    gracefully if running against a legacy 3-argument match_test_type signature."""
    from .matching import match_test_type

    all_kwargs = {
        "is_qualitative": is_qualitative,
        "raw_unit": raw_unit or "",
        "raw_ref_low": raw_ref_low,
        "raw_ref_high": raw_ref_high,
        "panel_context": panel_context,
    }
    try:
        sig = inspect.signature(match_test_type)
        has_var_kw = any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
        )
        if has_var_kw:
            return match_test_type(name, test_types, **all_kwargs)
        supported = {k: v for k, v in all_kwargs.items() if k in sig.parameters}
        return match_test_type(name, test_types, **supported)
    except TypeError:
        return match_test_type(name, test_types, is_qualitative=is_qualitative)


def detect_panel_contexts(rows: list) -> list[Optional[str]]:
    """Detect `'urine'` panel context for rows inside a urinalysis block.

    Each element of `rows` is a dict/Row carrying `name` (or `test_name`/`raw_name`),
    `unit` (or `raw_unit`), `value` (or `raw_value`), `value_text` (or `raw_value_text`),
    and optional `taken_at` (or `raw_taken_at`).
    """
    n = len(rows)
    if n == 0:
        return []

    is_anchor = [False] * n
    is_blood = [False] * n
    can_be_urine = [False] * n
    dates = [None] * n

    for i, r in enumerate(rows):
        rk = r.keys() if hasattr(r, "keys") else ()
        name = str(
            (r["name"] if "name" in rk else None)
            or (r["test_name"] if "test_name" in rk else None)
            or (r["raw_name"] if "raw_name" in rk else None)
            or ""
        ).strip()
        unit = str(
            (r["unit"] if "unit" in rk else None)
            or (r["raw_unit"] if "raw_unit" in rk else None)
            or ""
        ).strip()
        val = r["value"] if "value" in rk else (r["raw_value"] if "raw_value" in rk else None)
        vtext = str(
            (r["value_text"] if "value_text" in rk else None)
            or (r["raw_value_text"] if "raw_value_text" in rk else None)
            or ""
        ).strip()
        raw_dt = (r["taken_at"] if "taken_at" in rk else None) or (
            r["raw_taken_at"] if "raw_taken_at" in rk else None
        )
        dates[i] = normalize_iso_date(raw_dt)

        name_l = name.lower()
        unit_norm = unit.lower().replace("µ", "u").replace("μ", "u").replace(" ", "")

        if _URINE_ANCHOR_RE.search(name_l) or _URINE_UNIT_RE.search(unit):
            is_anchor[i] = True
            can_be_urine[i] = True
            continue

        blood_unit = (
            unit_norm == "%"
            or any(tok in unit_norm for tok in _BLOOD_ONLY_UNIT_TOKENS)
            or (unit_norm == "mg/dl" and val is not None)
        )
        blood_name = bool(_BLOOD_ONLY_NAME_RE.search(name_l))
        blood_smear = bool(vtext and _BLOOD_SMEAR_TEXT_RE.search(vtext))

        if blood_unit or blood_name or blood_smear:
            is_blood[i] = True
            continue

        if _URINE_COMPAT_NAME_RE.search(name_l) or (val is None and bool(vtext)):
            can_be_urine[i] = True

    contexts: list[Optional[str]] = [None] * n
    window = 10
    for i in range(n):
        if is_anchor[i]:
            contexts[i] = "urine"
            continue
        if not can_be_urine[i] or is_blood[i]:
            continue

        found_anchor = False
        # Scan backward within same date, stopping at a definite blood boundary
        for j in range(i - 1, max(-1, i - window - 1), -1):
            if dates[i] and dates[j] and dates[i] != dates[j]:
                break
            if is_blood[j]:
                break
            if is_anchor[j]:
                found_anchor = True
                break
        if not found_anchor:
            # Scan forward within same date, stopping at a definite blood boundary
            for j in range(i + 1, min(n, i + window + 1)):
                if dates[i] and dates[j] and dates[i] != dates[j]:
                    break
                if is_blood[j]:
                    break
                if is_anchor[j]:
                    found_anchor = True
                    break
        if found_anchor:
            contexts[i] = "urine"

    return contexts


def _is_zero_offset_linear_unit(tt: dict) -> bool:
    cu = (tt.get("canonical_unit") or "").strip().lower()
    if not cu:
        return False
    if cu in {"ph", "°c", "°f", "degc", "degf", "c", "f", "specific gravity"}:
        return False
    if tt.get("slug") == "hba1c":
        return False
    convs = tt.get("conversions") or {}
    if isinstance(convs, str):
        try:
            convs = json.loads(convs)
        except ValueError:
            convs = {}
    for spec in convs.values():
        if isinstance(spec, dict) and abs(float(spec.get("offset", 0) or 0.0)) > 1e-9:
            return False
    return True


def _competing_conversion_factors(tt: dict) -> list[float]:
    convs = tt.get("conversions") or {}
    if isinstance(convs, str):
        try:
            convs = json.loads(convs)
        except ValueError:
            convs = {}
    factors = []
    for spec in convs.values():
        if not isinstance(spec, dict):
            continue
        if abs(float(spec.get("offset", 0) or 0.0)) > 1e-9:
            continue
        f = float(spec.get("factor", 1.0) or 1.0)
        if f > 0 and abs(f - 1.0) > 0.05:
            factors.append(f)
    cu_norm = (tt.get("canonical_unit") or "").strip().lower().replace("µ", "u").replace("μ", "u").replace(" ", "")
    thousands = {
        "x10^3/ul", "10^3/ul", "x10³/ul", "10³/ul", "x103/ul", "103/ul",
        "10e3/ul", "k/ul", "k/cumm", "k/mm3",
        "thousands/cumm", "thousand/cumm", "thousand/ul", "thousands/ul",
    }
    absolute = {"cells/cumm", "cell/cumm", "/cumm", "/ul", "cells/ul", "cell/ul"}
    if cu_norm in thousands and not any(abs(f - 0.001) < 1e-6 for f in factors):
        factors.append(0.001)
    elif cu_norm in absolute and not any(abs(f - 1000.0) < 1e-3 for f in factors):
        factors.append(1000.0)
    return factors


def _ref_closely_matches_canonical(
    raw_value: float,
    raw_ref_low: Optional[float],
    raw_ref_high: Optional[float],
    tt: dict,
    m_sex: Optional[str] = None,
    m_age: Optional[int] = None,
) -> bool:
    from .reference import resolve_range

    if raw_ref_low is None and raw_ref_high is None:
        return False

    cat_low, cat_high = tt.get("ref_low"), tt.get("ref_high")
    if cat_low is None and cat_high is None:
        cat_low, cat_high = resolve_range(tt.get("slug"), None, None, m_sex, m_age)
    if cat_low is None and cat_high is None:
        return False

    pos_pairs: list[tuple[float, float]] = []

    if raw_ref_low is not None and cat_low is not None:
        if raw_ref_low == 0 and cat_low == 0:
            pass
        elif raw_ref_low == 0 or cat_low == 0:
            if not (cat_high is not None and cat_high > 0 and abs(raw_ref_low - cat_low) <= 0.25 * cat_high):
                return False
        elif raw_ref_low > 0 and cat_low > 0:
            ratio = max(raw_ref_low, cat_low) / min(raw_ref_low, cat_low)
            limit = 4.0 if max(raw_ref_low, cat_low) <= 1.0 else 1.6
            if ratio > limit:
                return False
            pos_pairs.append((float(raw_ref_low), float(cat_low)))
        else:
            return False

    if raw_ref_high is not None and cat_high is not None:
        if raw_ref_high <= 0 or cat_high <= 0:
            return False
        ratio = max(raw_ref_high, cat_high) / min(raw_ref_high, cat_high)
        limit = 4.0 if max(raw_ref_high, cat_high) <= 1.0 else 1.6
        if ratio > limit:
            return False
        pos_pairs.append((float(raw_ref_high), float(cat_high)))

    if not pos_pairs:
        return False

    dist_canonical = sum(abs(math.log(rb / cb)) for rb, cb in pos_pairs)
    for f in _competing_conversion_factors(tt):
        dist_alt = sum(abs(math.log((rb * f) / cb)) for rb, cb in pos_pairs)
        if dist_alt <= dist_canonical:
            return False

    if raw_value > 0:
        scale_ref = raw_ref_high if (raw_ref_high is not None and raw_ref_high > 0) else raw_ref_low
        if scale_ref and scale_ref > 0:
            if raw_value < 1e-4 * scale_ref or raw_value > 50.0 * scale_ref:
                return False

    return True


def _median(vals: list[float]) -> Optional[float]:
    if not vals:
        return None
    s = sorted(vals)
    mid = len(s) // 2
    if len(s) % 2 == 1:
        return float(s[mid])
    return 0.5 * (float(s[mid - 1]) + float(s[mid]))


def _unanimous_convertible_unit(
    units: list[str],
    tt: dict,
    *,
    require_all_convertible: bool = False,
) -> str:
    """Return the first convertible unit if all convertible units in `units` share
    the exact same linear scale and offset into `tt['canonical_unit']` (within 1e-6).

    When `require_all_convertible=True` (used for historical `results.unit`), any
    non-empty unit that fails `to_canonical` disqualifies unanimity.
    """
    from .units import to_canonical

    cu = (tt.get("canonical_unit") or "").strip()
    if not cu:
        return ""
    convs = tt.get("conversions") or {}
    if isinstance(convs, str):
        try:
            convs = json.loads(convs)
        except ValueError:
            convs = {}

    converted: list[tuple[str, float, float]] = []
    for raw_u in units:
        u = (raw_u or "").strip()
        if not u:
            continue
        c1 = to_canonical(1.0, u, cu, convs)
        c0 = to_canonical(0.0, u, cu, convs)
        if c1 is None or c0 is None:
            if require_all_convertible:
                return ""
            continue
        converted.append((u, c1, c0))

    if not converted:
        return ""

    first_u, ref_c1, ref_c0 = converted[0]
    for _, c1, c0 in converted[1:]:
        if abs(c1 - ref_c1) > 1e-6 or abs(c0 - ref_c0) > 1e-6:
            return ""
    return first_u


def _ref_incompatible_with_unit_scale(
    raw_ref_low: Optional[float],
    raw_ref_high: Optional[float],
    cand_unit: str,
    tt: dict,
    m_sex: Optional[str] = None,
    m_age: Optional[int] = None,
) -> bool:
    """Return True if the row printed positive reference bounds that fit an
    alternate competing conversion factor strictly better than `cand_unit`."""
    from .reference import resolve_range
    from .units import to_canonical

    if raw_ref_low is None and raw_ref_high is None:
        return False

    cu = (tt.get("canonical_unit") or "").strip()
    convs = tt.get("conversions") or {}
    if isinstance(convs, str):
        try:
            convs = json.loads(convs)
        except ValueError:
            convs = {}

    cat_low, cat_high = tt.get("ref_low"), tt.get("ref_high")
    if cat_low is None and cat_high is None:
        cat_low, cat_high = resolve_range(tt.get("slug"), None, None, m_sex, m_age)
    if cat_low is None and cat_high is None:
        return False

    cand_scale = to_canonical(1.0, cand_unit, cu, convs)
    cand_offset = to_canonical(0.0, cand_unit, cu, convs)
    if cand_scale is None or cand_offset is None or abs(cand_offset) > 1e-9 or cand_scale <= 0:
        return False

    raw_pairs: list[tuple[float, float]] = []
    if raw_ref_low is not None and cat_low is not None and raw_ref_low > 0 and cat_low > 0:
        raw_pairs.append((float(raw_ref_low), float(cat_low)))
    if raw_ref_high is not None and cat_high is not None and raw_ref_high > 0 and cat_high > 0:
        raw_pairs.append((float(raw_ref_high), float(cat_high)))
    if not raw_pairs:
        return False

    dist_cand = sum(abs(math.log((rb * cand_scale) / cat_b)) for rb, cat_b in raw_pairs)
    for f in [1.0, *_competing_conversion_factors(tt)]:
        if abs(f - cand_scale) <= 1e-6 or f <= 0:
            continue
        dist_alt = sum(abs(math.log((rb * f) / cat_b)) for rb, cat_b in raw_pairs)
        if dist_alt + 0.15 < dist_cand:
            return True
    return False


def _is_physiologically_consistent(
    raw_value: float,
    val_canonical: float,
    tt: dict,
    hist_canonical_values: list[float],
    m_sex: Optional[str] = None,
    m_age: Optional[int] = None,
) -> bool:
    """Verify that `val_canonical` (inferred from a member's unanimous historical
    unit) falls within physiological bounds and is not a disguised alternate-unit
    reading (e.g. a 2.5x nmol/L <-> ng/mL Vitamin D switch)."""
    from .reference import resolve_range
    from .units import known_units, to_canonical

    if not math.isfinite(val_canonical):
        return False

    eff_low, eff_high = resolve_range(
        tt.get("slug"), tt.get("ref_low"), tt.get("ref_high"), m_sex, m_age
    )
    has_ref = eff_low is not None or eff_high is not None

    if eff_low is not None and eff_high is not None:
        low_bound = 0.15 * eff_low if eff_low > 0 else (eff_low * 5.0 if eff_low < 0 else 0.0)
        high_bound = 5.0 * eff_high if eff_high > 0 else None
        if val_canonical < low_bound:
            return False
        if high_bound is not None and val_canonical > high_bound:
            return False
    elif eff_high is not None and eff_high > 0:
        if val_canonical < 0.0 or val_canonical > 5.0 * eff_high:
            return False
    elif eff_low is not None and eff_low > 0:
        if val_canonical < 0.15 * eff_low or val_canonical > 10.0 * eff_low:
            return False

    pos_hist = [float(v) for v in hist_canonical_values if v is not None and v > 0]
    hist_med = _median(pos_hist)
    competing = _competing_conversion_factors(tt)

    if not has_ref:
        if hist_med is None or val_canonical <= 0:
            return False
        return (0.25 * hist_med) <= val_canonical <= (4.0 * hist_med)

    if competing and hist_med is not None and val_canonical > 0:
        if not ((0.25 * hist_med) <= val_canonical <= (4.0 * hist_med)):
            return False

        def _in_ref(v: float) -> bool:
            if eff_low is not None and v < eff_low:
                return False
            if eff_high is not None and v > eff_high:
                return False
            return True

        if not _in_ref(val_canonical):
            cu = (tt.get("canonical_unit") or "").strip()
            convs = tt.get("conversions") or {}
            if isinstance(convs, str):
                try:
                    convs = json.loads(convs)
                except ValueError:
                    convs = {}
            dist_assumed = abs(math.log(val_canonical / hist_med))
            for alt_u in known_units(cu, convs):
                alt_val = to_canonical(raw_value, alt_u, cu, convs)
                if alt_val is None or alt_val <= 0 or abs(alt_val - val_canonical) <= 1e-6:
                    continue
                if _in_ref(alt_val) and (abs(math.log(alt_val / hist_med)) + 0.25 < dist_assumed):
                    return False

    return True


def infer_missing_unit(
    raw_name: Optional[str],
    raw_value: Optional[float],
    raw_unit: Optional[str],
    raw_ref_low: Optional[float],
    raw_ref_high: Optional[float],
    tt: Optional[dict],
    m_sex: Optional[str] = None,
    m_age: Optional[int] = None,
    *,
    conn=None,
    document_id: Optional[int] = None,
    item_id: Optional[int] = None,
    member_id: Optional[int] = None,
    sibling_units: Optional[list[str]] = None,
) -> str:
    """Safely backfill an empty unit on a matched numeric test_type when unambiguous.

    (0) Trailing `%` in `raw_name` when `tt["canonical_unit"] == "%"`.
    (a1) `raw_value == 0.0` on a zero-offset linear count/concentration unit (so long
         as any reported positive reference bound does not clearly belong to an
         alternate unit scale).
    (a2) `raw_ref_low` or `raw_ref_high` is present and closely matches
         `tt["ref_low"]..tt["ref_high"]` in `tt["canonical_unit"]`.
    (b) Same-document sibling unit inference: other `document_items` in the same
        `document_id` with the same `test_type_id` and non-empty `raw_unit`
        convertible via `to_canonical` all agree on the conversion scale within 1e-6.
    (c) Same-member unanimous historical unit inference: all historical `results.unit`
        values for `(member_id, test_type_id)` convert to `tt["canonical_unit"]` with
        the exact same scale factor and the resulting canonical value is
        physiologically consistent.
    Otherwise returns `""` so `auto_import_items` holds the row for human review.
    """
    from .units import to_canonical

    unit = (raw_unit or "").strip()
    if unit:
        return unit
    if tt is None or raw_value is None:
        return ""
    cu = (tt.get("canonical_unit") or "").strip()
    if not cu:
        return ""

    if (raw_name or "").rstrip().endswith("%") and cu == "%":
        return "%"

    if raw_value == 0.0 and _is_zero_offset_linear_unit(tt):
        has_pos_ref = (raw_ref_low is not None and raw_ref_low > 0) or (
            raw_ref_high is not None and raw_ref_high > 0
        )
        cat_has_pos = (tt.get("ref_low") is not None and tt["ref_low"] > 0) or (
            tt.get("ref_high") is not None and tt["ref_high"] > 0
        )
        if not has_pos_ref or not cat_has_pos:
            return cu
        if _ref_closely_matches_canonical(0.0, raw_ref_low, raw_ref_high, tt, m_sex, m_age):
            return cu
        return ""

    if _ref_closely_matches_canonical(raw_value, raw_ref_low, raw_ref_high, tt, m_sex, m_age):
        return cu

    tt_id = tt.get("id")
    convs = tt.get("conversions") or {}
    if isinstance(convs, str):
        try:
            convs = json.loads(convs)
        except ValueError:
            convs = {}

    # (b) Same-document sibling unit inference
    sib_candidates = sibling_units
    if sib_candidates is None and conn is not None and document_id is not None and tt_id is not None:
        srows = conn.execute(
            """SELECT COALESCE(NULLIF(TRIM(di.raw_unit), ''), TRIM(r.unit)) AS eff_u
                 FROM document_items di
                 LEFT JOIN results r ON r.id = di.result_id
                WHERE di.document_id = ?
                  AND di.test_type_id = ?
                  AND COALESCE(di.error_reason, '') NOT LIKE 'Suggested match:%'
                  AND (? IS NULL OR di.id != ?)
                ORDER BY di.id""",
            (document_id, tt_id, item_id, item_id),
        ).fetchall()
        sib_candidates = [(sr["eff_u"] or "").strip() for sr in srows if (sr["eff_u"] or "").strip()]

    if sib_candidates:
        has_convertible_sib = any(
            to_canonical(1.0, (u or "").strip(), cu, convs) is not None
            for u in sib_candidates
            if (u or "").strip()
        )
        if has_convertible_sib:
            sib_unit = _unanimous_convertible_unit(
                sib_candidates, tt, require_all_convertible=False
            )
            if sib_unit and not _ref_incompatible_with_unit_scale(
                raw_ref_low, raw_ref_high, sib_unit, tt, m_sex, m_age
            ):
                return sib_unit
            return ""

    # (c) Same-member unanimous historical unit inference
    if conn is not None and member_id is not None and tt_id is not None:
        hrows = conn.execute(
            """SELECT unit FROM results
                WHERE member_id = ? AND test_type_id = ? AND TRIM(unit) != ''
                ORDER BY taken_at DESC, id DESC""",
            (member_id, tt_id),
        ).fetchall()
        seen_u = set()
        hist_units = []
        for hr in hrows:
            u_str = (hr["unit"] or "").strip()
            if u_str and u_str not in seen_u:
                seen_u.add(u_str)
                hist_units.append(u_str)

        if hist_units:
            hist_unit = _unanimous_convertible_unit(
                hist_units, tt, require_all_convertible=True
            )
            if hist_unit and not _ref_incompatible_with_unit_scale(
                raw_ref_low, raw_ref_high, hist_unit, tt, m_sex, m_age
            ):
                val_c = to_canonical(raw_value, hist_unit, cu, convs)
                if val_c is not None:
                    vrows = conn.execute(
                        """SELECT value_canonical FROM results
                            WHERE member_id = ? AND test_type_id = ? AND value_canonical IS NOT NULL""",
                        (member_id, tt_id),
                    ).fetchall()
                    hist_vals = [vr["value_canonical"] for vr in vrows]
                    if _is_physiologically_consistent(
                        raw_value, val_c, tt, hist_vals, m_sex, m_age
                    ):
                        return hist_unit

    return ""


def _all_test_types(conn) -> list[dict]:
    rows = conn.execute("SELECT * FROM test_types ORDER BY category, name").fetchall()
    return [row_to_dict(r) for r in rows]


def auto_import_doc_items(conn, doc_id: int) -> dict:
    """Shared implementation of auto_import_items callable from both db.py and main.py."""
    from .reference import age_at, resolve_range
    from .units import compute_flag, to_canonical

    doc = conn.execute(
        "SELECT member_id, report_date, extraction FROM documents WHERE id = ?", (doc_id,)
    ).fetchone()
    out = {"imported": 0, "duplicates": 0, "needs_review": 0}
    if not doc:
        return out

    pending = conn.execute(
        "SELECT * FROM document_items WHERE document_id = ? AND status = 'needs_review'",
        (doc_id,),
    ).fetchall()
    out["needs_review"] = len(pending)

    doc_taken_at = normalize_iso_date(doc["report_date"])
    if not doc["member_id"]:
        return out

    member_id = doc["member_id"]
    types = {t["id"]: t for t in _all_test_types(conn)}
    member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
    m_sex = member["sex"] if member else None

    def hold(item_id, reason):
        conn.execute(
            "UPDATE document_items SET error_reason = ? WHERE id = ?", (reason, item_id)
        )

    if member:
        p_name = ""
        if doc["extraction"]:
            try:
                p_name = json.loads(doc["extraction"]).get("patient_name") or ""
            except Exception:
                p_name = ""
        if not match_patient_name(member["name"] or "", p_name):
            reason = (
                f"Name mismatch: report says '{p_name or 'unknown'}', "
                f"profile is '{member['name']}' — confirm this is theirs or reassign"
            )
            for it in pending:
                hold(it["id"], reason)
            out["name_mismatch"] = True
            return out

    taken_here = {}
    sibling_rows = conn.execute(
        """SELECT di.id, di.test_type_id,
                  COALESCE(NULLIF(TRIM(di.raw_unit), ''), TRIM(r.unit)) AS eff_u
             FROM document_items di
             LEFT JOIN results r ON r.id = di.result_id
            WHERE di.document_id = ?
              AND di.test_type_id IS NOT NULL
              AND COALESCE(di.error_reason, '') NOT LIKE 'Suggested match:%'
            ORDER BY di.id""",
        (doc_id,),
    ).fetchall()
    doc_sibling_units: dict[int, list[tuple[int, str]]] = {}
    for srow in sibling_rows:
        su = (srow["eff_u"] or "").strip()
        if su:
            doc_sibling_units.setdefault(srow["test_type_id"], []).append((srow["id"], su))

    for it in pending:
        # Defense-in-depth: unconfirmed low-confidence AI suggestions carry
        # "Suggested match: ..." and must remain in needs_review until human commit
        # or an explicit deterministic / high-confidence match clears error_reason.
        if (it["error_reason"] or "").startswith("Suggested match:"):
            continue

        item_date = normalize_iso_date(it["raw_taken_at"]) if "raw_taken_at" in it.keys() else None
        item_date = item_date or doc_taken_at
        if not item_date:
            hold(it["id"], "No valid date found — set a date to import")
            continue

        tt = types.get(it["test_type_id"]) if it["test_type_id"] else None
        if not tt:
            hold(it["id"], "New or unrecognised test — confirm what it should be filed under")
            continue

        m_age = age_at(member["dob"], item_date) if member else None

        qualitative = it["raw_value"] is None and it["raw_value_text"] is not None
        canonical, text, qualifier, flag = None, None, None, None
        eff_unit = (it["raw_unit"] or "").strip()

        if qualitative:
            if (tt.get("canonical_unit") or "").strip() and tt.get("category") != "Urine" and not _is_urine_test_type(tt):
                hold(
                    it["id"],
                    f"Qualitative text result cannot auto-import into numeric test ({tt['canonical_unit']}) — confirm test type",
                )
                continue
            text = (it["raw_value_text"] or "").strip()
            flag = it["raw_flag"] if it["raw_flag"] in ("H", "L") else None
        else:
            if it["raw_value"] is None:
                hold(it["id"], "No value reported")
                continue
            if not eff_unit:
                sibs = [
                    u for sid, u in doc_sibling_units.get(tt["id"], []) if sid != it["id"]
                ]
                eff_unit = infer_missing_unit(
                    it["raw_name"],
                    it["raw_value"],
                    eff_unit,
                    it["raw_ref_low"],
                    it["raw_ref_high"],
                    tt,
                    m_sex,
                    m_age,
                    conn=conn,
                    document_id=doc_id,
                    item_id=it["id"],
                    member_id=member_id,
                    sibling_units=sibs,
                )
            canonical = to_canonical(
                it["raw_value"], eff_unit, tt["canonical_unit"], tt["conversions"]
            )
            if canonical is None:
                reason = (
                    f"No unit reported (expected {tt['canonical_unit']}) — set the unit to import"
                    if not eff_unit
                    else f"Unit '{eff_unit}' can't convert to {tt['canonical_unit'] or 'its unit'}"
                )
                hold(it["id"], reason)
                continue
            qualifier = it["raw_qualifier"] if it["raw_qualifier"] in ("<", ">") else None
            rlow_c = (
                to_canonical(it["raw_ref_low"], eff_unit, tt["canonical_unit"], tt["conversions"])
                if it["raw_ref_low"] is not None
                else None
            )
            rhigh_c = (
                to_canonical(it["raw_ref_high"], eff_unit, tt["canonical_unit"], tt["conversions"])
                if it["raw_ref_high"] is not None
                else None
            )
            if rlow_c is not None or rhigh_c is not None:
                eff_low, eff_high = rlow_c, rhigh_c
            else:
                eff_low, eff_high = resolve_range(
                    tt["slug"], tt["ref_low"], tt["ref_high"], m_sex, m_age
                )
            flag = compute_flag(canonical, eff_low, eff_high, qualifier)

        existing = conn.execute(
            """SELECT value_canonical, value_text FROM results
               WHERE member_id = ? AND test_type_id = ? AND taken_at = ?""",
            (member_id, it["test_type_id"], item_date),
        ).fetchall()
        dedup_key = (it["test_type_id"], item_date)
        prior = [(e["value_canonical"], e["value_text"]) for e in existing]
        prior += taken_here.get(dedup_key, [])

        if prior:
            if qualitative:
                same = any((pt or "").strip().lower() == text.lower() for _, pt in prior)
            else:
                same = any(same_value(pv, canonical) for pv, _ in prior)
            if same:
                conn.execute(
                    """UPDATE document_items
                       SET status = 'skipped', raw_unit = ?, error_reason = ?, auto_imported = 1
                       WHERE id = ?""",
                    (eff_unit, "Already on file for this date", it["id"]),
                )
                out["duplicates"] += 1
                out["needs_review"] -= 1
                continue
            hold(it["id"], "A different value for this test is already on file for this date")
            continue

        if not qualitative:
            rlow, rhigh = it["raw_ref_low"], it["raw_ref_high"]
            rlow_c_v, rhigh_c_v = rlow_c, rhigh_c
        else:
            rlow, rhigh, rlow_c_v, rhigh_c_v = None, None, None, None

        cur = conn.execute(
            """INSERT INTO results
               (member_id, test_type_id, document_id, taken_at, value, unit, value_canonical,
                value_text, ref_low, ref_high, ref_low_canonical, ref_high_canonical,
                flag, qualifier, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)""",
            (
                member_id,
                it["test_type_id"],
                doc_id,
                item_date,
                it["raw_value"],
                eff_unit,
                canonical,
                text,
                rlow,
                rhigh,
                rlow_c_v,
                rhigh_c_v,
                flag,
                qualifier,
            ),
        )
        conn.execute(
            """UPDATE document_items
               SET status = 'imported', result_id = ?, raw_unit = ?, error_reason = NULL, auto_imported = 1
               WHERE id = ?""",
            (cur.lastrowid, eff_unit, it["id"]),
        )
        taken_here.setdefault(dedup_key, []).append((canonical, text))
        out["imported"] += 1
        out["needs_review"] -= 1

    if out["imported"] > 0:
        conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (member_id,))
    conn.commit()
    return out


def recompute_document_status(conn, doc_id: int) -> str:
    counts = conn.execute(
        """SELECT
             COUNT(*) AS total,
             SUM(status = 'needs_review') AS needs_review,
             SUM(status = 'imported')     AS imported,
             SUM(status = 'skipped')      AS skipped
           FROM document_items WHERE document_id = ?""",
        (doc_id,),
    ).fetchone()
    needs_review = counts["needs_review"] or 0
    imported = counts["imported"] or 0
    skipped = counts["skipped"] or 0

    if needs_review > 0:
        status = "partially_imported" if imported > 0 else "needs_review"
    elif imported > 0:
        status = "fully_imported"
    elif skipped > 0:
        status = "reviewed"
    else:
        status = "failed"
    conn.execute("UPDATE documents SET status = ? WHERE id = ?", (status, doc_id))
    return status


def _norm_catalog_key(s: str) -> str:
    s = (s or "").lower().replace("%", "pct").replace("#", "abs")
    return re.sub(r"[^a-z0-9]+", "", s)


def _units_1to1(u_existing: str, u_seed: str, seed_convs: dict) -> bool:
    from .units import to_canonical

    ue = (u_existing or "").strip()
    us = (u_seed or "").strip()
    if not ue and not us:
        return True
    if not ue or not us:
        return False
    c1 = to_canonical(1.0, ue, us, seed_convs)
    c0 = to_canonical(0.0, ue, us, seed_convs)
    return c1 is not None and c0 is not None and abs(c1 - 1.0) <= 1e-9 and abs(c0) <= 1e-9


def _is_urine_test_type(tt: dict) -> bool:
    if tt.get("category") == "Urine":
        return True
    name_l = (tt.get("name") or "").lower()
    unit_l = (tt.get("canonical_unit") or "").lower()
    if _URINE_ANCHOR_RE.search(name_l) or re.search(r"\byeast\b", name_l):
        return True
    if _URINE_UNIT_RE.search(unit_l):
        return True
    return False


def _merge_alias_lists(
    existing_aliases: list,
    extra_aliases: list,
    *,
    is_morphology: bool = False,
    is_urine: bool = False,
) -> list[str]:
    seen = set()
    merged = []
    for raw in [*(existing_aliases or []), *(extra_aliases or [])]:
        a = str(raw or "").strip()
        if not a:
            continue
        low = a.lower()
        low_clean = re.sub(r"\s+", " ", low)
        if is_morphology and low_clean in _FORBIDDEN_MORPHOLOGY_BARE:
            continue
        if is_urine and low_clean in _BARE_BLOOD_URINE_COLLISIONS:
            continue
        if low_clean not in seen:
            seen.add(low_clean)
            merged.append(a)
    return merged


def _unique_legacy_slug(conn, base_slug: str, row_id: int) -> str:
    cand = f"{base_slug}-legacy-{row_id}"
    n = 2
    while conn.execute("SELECT 1 FROM test_types WHERE slug = ?", (cand,)).fetchone():
        cand = f"{base_slug}-legacy-{row_id}-{n}"
        n += 1
    return cand


def _sync_seed_catalog(conn) -> dict:
    """Idempotently sync SEED_TESTS into test_types on every startup.

    - Upserts missing SEED_TESTS by slug or exact normalized name (when 1:1 unit-compatible).
    - Merges seed aliases and unit conversions into existing matching test_types.
    - Backfills ref_low / ref_high (and description) when null.
    - Moves aside any slug collision whose canonical_unit has a different scale
      (e.g. legacy qualitative `"RBC"` `""` or `"Platelet Count"` `"Cells/cumm"`),
      inserting the canonical seed row so `_reconcile_duplicate_test_types` can
      safely convert and merge historical rows.
    """
    from .seed_tests import SEED_TESTS

    seed_slugs = {t["slug"] for t in SEED_TESTS}
    inserted = 0
    updated = 0

    for t in SEED_TESTS:
        slug = t["slug"]
        seed_name = t["name"]
        seed_unit = (t.get("canonical_unit") or "").strip()
        seed_convs = t.get("conversions") or {}
        seed_aliases = t.get("aliases") or []
        is_morph = "morphology" in seed_name.lower()
        is_urine = (t.get("category") == "Urine") or bool(_URINE_ANCHOR_RE.search(seed_name.lower()))

        row = conn.execute("SELECT * FROM test_types WHERE slug = ?", (slug,)).fetchone()
        matched = None

        if row is not None:
            ex = row_to_dict(row)
            ex_name_low = (ex["name"] or "").strip().lower()
            ex_unit = (ex["canonical_unit"] or "").strip()
            is_legacy_smear = (
                ex_name_low in _SMEAR_MORPHOLOGY_MAP and ex_unit == "" and seed_unit != ""
            )
            if not is_legacy_smear and _units_1to1(ex_unit, seed_unit, seed_convs):
                matched = ex
            else:
                new_legacy_slug = _unique_legacy_slug(conn, slug, ex["id"])
                conn.execute(
                    "UPDATE test_types SET slug = ? WHERE id = ?",
                    (new_legacy_slug, ex["id"]),
                )
        else:
            target_key = _norm_catalog_key(seed_name)
            all_rows = [row_to_dict(r) for r in conn.execute("SELECT * FROM test_types").fetchall()]
            for cand in all_rows:
                if cand["slug"] in seed_slugs:
                    continue
                if _norm_catalog_key(cand["name"]) != target_key:
                    continue
                if _is_urine_test_type(cand) != is_urine:
                    continue
                if _units_1to1(cand["canonical_unit"], seed_unit, seed_convs):
                    matched = cand
                    break

        if matched is not None:
            ex_convs = matched.get("conversions") if isinstance(matched.get("conversions"), dict) else {}
            merged_convs = {**ex_convs, **seed_convs}
            merged_aliases = _merge_alias_lists(
                matched.get("aliases") if isinstance(matched.get("aliases"), list) else [],
                [matched["name"], seed_name, *seed_aliases],
                is_morphology=is_morph,
                is_urine=is_urine,
            )
            new_low = matched["ref_low"]
            new_high = matched["ref_high"]
            if new_low is None and t.get("ref_low") is not None:
                if new_high is None or t["ref_low"] < new_high:
                    new_low = t["ref_low"]
            if new_high is None and t.get("ref_high") is not None:
                if new_low is None or t["ref_high"] > new_low:
                    new_high = t["ref_high"]

            new_desc = matched.get("description") or t.get("description")
            new_cat = matched.get("category") or t.get("category")
            new_unit = seed_unit if matched.get("canonical_unit") != seed_unit else matched["canonical_unit"]
            new_slug = slug if matched["slug"] != slug else matched["slug"]

            changed = (
                new_slug != matched["slug"]
                or new_unit != matched["canonical_unit"]
                or merged_convs != ex_convs
                or merged_aliases != (matched.get("aliases") or [])
                or new_low != matched["ref_low"]
                or new_high != matched["ref_high"]
                or new_desc != matched.get("description")
                or new_cat != matched.get("category")
            )
            if changed:
                conn.execute(
                    """UPDATE test_types
                          SET slug = ?, category = ?, canonical_unit = ?,
                              conversions = ?, ref_low = ?, ref_high = ?,
                              aliases = ?, description = ?
                        WHERE id = ?""",
                    (
                        new_slug,
                        new_cat,
                        new_unit,
                        json.dumps(merged_convs),
                        new_low,
                        new_high,
                        json.dumps(merged_aliases),
                        new_desc,
                        matched["id"],
                    ),
                )
                updated += 1
        else:
            clean_aliases = _merge_alias_lists(
                [],
                [seed_name, *seed_aliases],
                is_morphology=is_morph,
                is_urine=is_urine,
            )
            conn.execute(
                """INSERT INTO test_types
                   (name, slug, category, canonical_unit, conversions, ref_low, ref_high, aliases, description)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    seed_name,
                    slug,
                    t.get("category"),
                    seed_unit,
                    json.dumps(seed_convs),
                    t.get("ref_low"),
                    t.get("ref_high"),
                    json.dumps(clean_aliases),
                    t.get("description"),
                ),
            )
            inserted += 1

    if inserted or updated:
        conn.commit()
    return {"inserted": inserted, "updated": updated}


def _merge_test_type_pair(
    conn,
    src: dict,
    target: dict,
    *,
    is_morphology: bool = False,
) -> bool:
    """Atomically migrate results & document_items from `src` into `target` and delete `src`.

    Pre-validates 100% of `src`'s results in memory before writing. NEVER migrates
    a numeric row if `to_canonical` returns `None` — leaves `src` completely untouched.
    """
    from .reference import age_at, resolve_range
    from .units import compute_flag, to_canonical

    if src["id"] == target["id"]:
        return False

    src_unit = (src.get("canonical_unit") or "").strip()
    target_unit = (target.get("canonical_unit") or "").strip()
    target_convs = target.get("conversions") if isinstance(target.get("conversions"), dict) else {}
    target_is_urine = _is_urine_test_type(target)

    src_results = conn.execute(
        "SELECT * FROM results WHERE test_type_id = ? ORDER BY id", (src["id"],)
    ).fetchall()

    # If src has 0 results, still require unit compatibility before merging types.
    if not src_results:
        if src_unit and target_unit:
            if to_canonical(1.0, src_unit, target_unit, target_convs) is None:
                return False
        elif src_unit and not target_unit:
            if not target_is_urine:
                return False
        elif not src_unit and target_unit:
            if not target_is_urine:
                return False

    member_cache = {}
    planned_updates = []  # (r_row, is_qual, new_val_c, new_rlow_c, new_rhigh_c, new_flag, eff_unit)

    for r in src_results:
        is_qual = r["value"] is None and r["value_canonical"] is None and r["value_text"] is not None
        if is_qual:
            if target_unit and not target_is_urine:
                return False
            q_flag = r["flag"] if r["flag"] in ("H", "L") else None
            planned_updates.append((r, True, None, None, None, q_flag, ""))
            continue

        # Numeric result row: strictly require valid conversion into target's canonical_unit.
        if not target_unit:
            return False

        row_unit = (r["unit"] or "").strip()
        new_val_c = None
        eff_unit = row_unit or src_unit
        if r["value"] is not None and eff_unit:
            new_val_c = to_canonical(r["value"], eff_unit, target_unit, target_convs)
        if new_val_c is None and r["value_canonical"] is not None and src_unit:
            new_val_c = to_canonical(r["value_canonical"], src_unit, target_unit, target_convs)
            eff_unit = eff_unit or src_unit
        if new_val_c is None:
            # Strictly refuse to migrate if ANY numeric row cannot convert cleanly.
            return False

        new_rlow_c = None
        if r["ref_low"] is not None and eff_unit:
            new_rlow_c = to_canonical(r["ref_low"], eff_unit, target_unit, target_convs)
        elif r["ref_low_canonical"] is not None and src_unit:
            new_rlow_c = to_canonical(r["ref_low_canonical"], src_unit, target_unit, target_convs)

        new_rhigh_c = None
        if r["ref_high"] is not None and eff_unit:
            new_rhigh_c = to_canonical(r["ref_high"], eff_unit, target_unit, target_convs)
        elif r["ref_high_canonical"] is not None and src_unit:
            new_rhigh_c = to_canonical(r["ref_high_canonical"], src_unit, target_unit, target_convs)

        mid = r["member_id"]
        if mid not in member_cache:
            member_cache[mid] = conn.execute(
                "SELECT sex, dob FROM members WHERE id = ?", (mid,)
            ).fetchone()
        mrow = member_cache[mid]
        m_sex = mrow["sex"] if mrow else None
        m_age = age_at(mrow["dob"], r["taken_at"]) if mrow else None

        if new_rlow_c is not None or new_rhigh_c is not None:
            eff_low, eff_high = new_rlow_c, new_rhigh_c
        else:
            eff_low, eff_high = resolve_range(
                target["slug"], target.get("ref_low"), target.get("ref_high"), m_sex, m_age
            )
        new_flag = compute_flag(new_val_c, eff_low, eff_high, r["qualifier"])
        planned_updates.append((r, False, new_val_c, new_rlow_c, new_rhigh_c, new_flag, eff_unit))

    # Execute atomic migration inside a SQLite savepoint
    sp_name = f"merge_tt_{src['id']}_{target['id']}"
    conn.execute(f"SAVEPOINT {sp_name}")
    try:
        affected_members = set()
        for r, is_qual, new_val_c, new_rlow_c, new_rhigh_c, new_flag, eff_unit in planned_updates:
            mid = r["member_id"]
            affected_members.add(mid)
            same_day = conn.execute(
                """SELECT id, value_canonical, value_text FROM results
                   WHERE member_id = ? AND test_type_id = ? AND taken_at = ?""",
                (mid, target["id"], r["taken_at"]),
            ).fetchall()

            survivor_id = None
            if is_qual:
                vtxt = (r["value_text"] or "").strip().lower()
                for sd in same_day:
                    if (sd["value_text"] or "").strip().lower() == vtxt:
                        survivor_id = sd["id"]
                        break
            else:
                for sd in same_day:
                    if sd["value_canonical"] is not None and same_value(sd["value_canonical"], new_val_c):
                        survivor_id = sd["id"]
                        break

            if survivor_id is not None:
                conn.execute(
                    "UPDATE document_items SET result_id = ?, test_type_id = ? WHERE result_id = ?",
                    (survivor_id, target["id"], r["id"]),
                )
                conn.execute("DELETE FROM results WHERE id = ?", (r["id"],))
            else:
                stored_unit = r["unit"] if (r["unit"] or "").strip() else eff_unit
                conn.execute(
                    """UPDATE results
                          SET test_type_id = ?,
                              unit = ?,
                              value_canonical = ?,
                              ref_low_canonical = ?,
                              ref_high_canonical = ?,
                              flag = ?
                        WHERE id = ?""",
                    (
                        target["id"],
                        stored_unit,
                        new_val_c,
                        new_rlow_c,
                        new_rhigh_c,
                        new_flag,
                        r["id"],
                    ),
                )

        conn.execute(
            "UPDATE document_items SET test_type_id = ? WHERE test_type_id = ?",
            (target["id"], src["id"]),
        )

        merged_aliases = _merge_alias_lists(
            target.get("aliases") if isinstance(target.get("aliases"), list) else [],
            [src["name"], *(src.get("aliases") or [])],
            is_morphology=is_morphology or ("morphology" in (target.get("name") or "").lower()),
            is_urine=target_is_urine,
        )
        target["aliases"] = merged_aliases
        conn.execute(
            "UPDATE test_types SET aliases = ? WHERE id = ?",
            (json.dumps(merged_aliases), target["id"]),
        )

        conn.execute(
            "DELETE FROM member_descriptions WHERE test_type_id IN (?, ?)",
            (src["id"], target["id"]),
        )
        if affected_members:
            conn.execute(
                f"DELETE FROM member_analyses WHERE member_id IN ({','.join('?' * len(affected_members))})",
                tuple(affected_members),
            )

        leftover = conn.execute(
            "SELECT COUNT(*) FROM results WHERE test_type_id = ?", (src["id"],)
        ).fetchone()[0]
        if leftover != 0:
            raise RuntimeError(f"Refusing to delete test_type {src['id']} with {leftover} remaining results")

        conn.execute("DELETE FROM test_types WHERE id = ?", (src["id"],))
        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        return True
    except Exception:
        conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        raise


def _reconcile_duplicate_test_types(conn) -> dict:
    """Safely reconcile legacy smear-morphology rows and duplicate test_type clusters."""
    from .seed_tests import SEED_TESTS

    seed_slugs = {t["slug"] for t in SEED_TESTS}
    morphology_merged = 0
    duplicates_merged = 0

    # Step 1: Disambiguate legacy qualitative smear morphology rows literally named
    # "RBC", "WBC", or "Platelets" with canonical_unit == "" and 100% qualitative results.
    all_types = [row_to_dict(r) for r in conn.execute("SELECT * FROM test_types ORDER BY id").fetchall()]
    for tt in list(all_types):
        raw_low = (tt["name"] or "").strip().lower()
        if raw_low not in _SMEAR_MORPHOLOGY_MAP:
            continue
        if (tt["canonical_unit"] or "").strip() != "":
            continue

        rc = conn.execute(
            """SELECT COUNT(*) AS total,
                      SUM(CASE WHEN value IS NULL AND value_text IS NOT NULL THEN 1 ELSE 0 END) AS qual
                 FROM results WHERE test_type_id = ?""",
            (tt["id"],),
        ).fetchone()
        total_res = rc["total"] or 0
        qual_res = rc["qual"] or 0
        num_items = conn.execute(
            "SELECT COUNT(*) FROM document_items WHERE test_type_id = ? AND raw_value IS NOT NULL",
            (tt["id"],),
        ).fetchone()[0]

        # Must be 100% qualitative results (or completely empty with zero numeric items).
        if not ((total_res > 0 and qual_res == total_res) or (total_res == 0 and num_items == 0)):
            continue

        morph_name, morph_slug = _SMEAR_MORPHOLOGY_MAP[raw_low]
        target_row = conn.execute(
            "SELECT * FROM test_types WHERE id != ? AND (slug = ? OR LOWER(TRIM(name)) = ?)",
            (tt["id"], morph_slug, morph_name.lower()),
        ).fetchone()

        if target_row is not None:
            target = row_to_dict(target_row)
            if _merge_test_type_pair(conn, tt, target, is_morphology=True):
                morphology_merged += 1
        else:
            clean_aliases = _merge_alias_lists(
                tt.get("aliases") or [],
                [morph_name],
                is_morphology=True,
            )
            slug_to_use = morph_slug
            if conn.execute(
                "SELECT 1 FROM test_types WHERE slug = ? AND id != ?", (slug_to_use, tt["id"])
            ).fetchone():
                slug_to_use = f"{morph_slug}-{tt['id']}"
            conn.execute(
                """UPDATE test_types
                      SET name = ?, slug = ?, category = COALESCE(category_override, 'Blood'), aliases = ?
                    WHERE id = ?""",
                (morph_name, slug_to_use, json.dumps(clean_aliases), tt["id"]),
            )
            morphology_merged += 1

    # Ensure no morphology test_type retains bare "RBC"/"WBC"/"Platelets" aliases.
    morph_rows = [
        row_to_dict(r)
        for r in conn.execute("SELECT * FROM test_types WHERE LOWER(name) LIKE '%morphology%'").fetchall()
    ]
    for mr in morph_rows:
        cleaned = _merge_alias_lists(mr.get("aliases") or [], [mr["name"]], is_morphology=True)
        if cleaned != (mr.get("aliases") or []):
            conn.execute(
                "UPDATE test_types SET aliases = ? WHERE id = ?",
                (json.dumps(cleaned), mr["id"]),
            )

    conn.commit()

    # Step 2: Group and merge remaining duplicate test_types into canonical seed/survivor types.
    res_counts = {
        r["test_type_id"]: r["c"]
        for r in conn.execute("SELECT test_type_id, COUNT(*) AS c FROM results GROUP BY test_type_id").fetchall()
    }
    remaining = [row_to_dict(r) for r in conn.execute("SELECT * FROM test_types").fetchall()]

    def survivor_rank(t: dict) -> tuple:
        is_seed = 1 if t["slug"] in seed_slugs else 0
        has_convs = 1 if bool(t.get("conversions")) else 0
        has_refs = 1 if (t.get("ref_low") is not None or t.get("ref_high") is not None) else 0
        rcount = res_counts.get(t["id"], 0)
        return (-is_seed, -has_convs, -rcount, -has_refs, t["id"])

    remaining.sort(key=survivor_rank)
    survivors: list[dict] = []
    survivors_by_slug: dict[str, dict] = {}

    for cand in remaining:
        if not survivors:
            survivors.append(cand)
            survivors_by_slug[cand["slug"]] = cand
            continue

        # A canonical SEED_TESTS entry is never folded into another SEED_TESTS entry.
        cand_is_seed = cand["slug"] in seed_slugs
        pool = [] if cand_is_seed else survivors
        if not pool:
            survivors.append(cand)
            survivors_by_slug[cand["slug"]] = cand
            continue

        cand_is_urine = _is_urine_test_type(cand)
        compatible_pool = [s for s in pool if _is_urine_test_type(s) == cand_is_urine]

        target = None
        # Check explicit `-legacy-<id>` slug lineage from _sync_seed_catalog first.
        base_legacy = re.sub(r"-legacy-\d+(?:-\d+)?$", "", cand["slug"])
        if base_legacy != cand["slug"] and base_legacy in survivors_by_slug:
            slug_hit = survivors_by_slug[base_legacy]
            if _is_urine_test_type(slug_hit) == cand_is_urine:
                target = slug_hit

        if target is None and compatible_pool:
            cand_unit = (cand.get("canonical_unit") or "").strip()
            cand_is_qual = cand_unit == ""
            panel_ctx = "urine" if cand_is_urine else None
            target = call_match_test_type(
                cand["name"],
                compatible_pool,
                is_qualitative=cand_is_qual,
                raw_unit=cand_unit,
                raw_ref_low=cand.get("ref_low"),
                raw_ref_high=cand.get("ref_high"),
                panel_context=panel_ctx,
            )
            if target is None:
                for alias in cand.get("aliases") or []:
                    if alias == cand["name"]:
                        continue
                    target = call_match_test_type(
                        alias,
                        compatible_pool,
                        is_qualitative=cand_is_qual,
                        raw_unit=cand_unit,
                        raw_ref_low=cand.get("ref_low"),
                        raw_ref_high=cand.get("ref_high"),
                        panel_context=panel_ctx,
                    )
                    if target is not None:
                        break

        if target is not None and _merge_test_type_pair(conn, cand, target):
            duplicates_merged += 1
        else:
            survivors.append(cand)
            survivors_by_slug[cand["slug"]] = cand

    conn.commit()
    return {
        "morphology_merged": morphology_merged,
        "duplicates_merged": duplicates_merged,
    }


def resolve_ai_config(conn, override_provider: Optional[str] = None, override_model: Optional[str] = None):
    def _setting(k, default=None):
        r = conn.execute("SELECT value FROM settings WHERE key = ?", (k,)).fetchone()
        return r["value"] if r else default

    env_gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("LITELLM_API_KEY")
    env_openai_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("LITELLM_API_KEY")

    provider = override_provider or _setting("ai_provider")
    if not provider:
        if env_gemini_key or os.environ.get("GEMINI_BASE_URL"):
            provider = "gemini"
        elif env_openai_key or os.environ.get("OPENAI_BASE_URL"):
            provider = "openai"
        else:
            provider = "gemini"

    model = (
        override_model
        or _setting(f"ai_model_{provider}")
        or os.environ.get(f"{provider.upper()}_MODEL")
        or None
    )
    key = (
        os.environ.get(f"{provider.upper()}_API_KEY")
        or _setting(f"ai_key_{provider}")
        or os.environ.get("LITELLM_API_KEY")
    )

    if not key and not override_provider:
        for p in ("gemini", "openai", "anthropic"):
            if p == provider:
                continue
            k = os.environ.get(f"{p.upper()}_API_KEY") or _setting(f"ai_key_{p}")
            if k:
                provider = p
                model = _setting(f"ai_model_{p}") or os.environ.get(f"{p.upper()}_MODEL") or None
                key = k
                break
    return provider, model, key


def build_catalog_summary(types: list[dict]) -> list[dict]:
    return [
        {
            "id": t["id"],
            "name": t["name"],
            "category": t.get("category"),
            "canonical_unit": t.get("canonical_unit") or "",
            "ref_low": t.get("ref_low"),
            "ref_high": t.get("ref_high"),
        }
        for t in types
    ]


def _reconcile_pending_documents(conn, use_ai: bool = True) -> dict:
    """Re-match pending `needs_review` document_items using upgraded catalog,
    trailing-% & urinalysis panel inference, optional zero-PII AI catalog matching,
    and run `auto_import_doc_items` + `recompute_document_status`."""
    doc_rows = conn.execute(
        """SELECT DISTINCT d.id, d.report_date, d.extraction
             FROM documents d
             JOIN document_items di ON di.document_id = d.id
            WHERE di.status = 'needs_review'
            ORDER BY d.id"""
    ).fetchall()

    summary = {
        "documents_checked": len(doc_rows),
        "items_checked": 0,
        "deterministic_matched": 0,
        "ai_matched": 0,
        "imported": 0,
        "duplicates": 0,
        "needs_review": 0,
    }
    if not doc_rows:
        return summary

    types = _all_test_types(conn)
    types_by_id = {t["id"]: t for t in types}
    catalog_summary = build_catalog_summary(types)

    ai_mod = None
    provider = model = key = None
    if use_ai and not os.environ.get("LABTRACKER_DISABLE_STARTUP_AI"):
        try:
            from . import ai as _ai_mod

            provider, model, key = resolve_ai_config(conn)
            if key:
                ai_mod = _ai_mod
        except Exception:
            ai_mod = None

    for drow in doc_rows:
        doc_id = drow["id"]
        doc_date = normalize_iso_date(drow["report_date"])
        all_items = conn.execute(
            "SELECT * FROM document_items WHERE document_id = ? ORDER BY COALESCE(page_number, 1), id",
            (doc_id,),
        ).fetchall()
        panel_contexts = detect_panel_contexts(all_items)
        ctx_by_id = {all_items[i]["id"]: panel_contexts[i] for i in range(len(all_items))}

        # Build same-date neighbor test names (strictly test names only, zero PII)
        neighbors_by_date: dict[str, list[str]] = {}
        for it in all_items:
            dt = normalize_iso_date(it["raw_taken_at"]) or doc_date or ""
            unconfirmed_sug = (it["error_reason"] or "").startswith("Suggested match:")
            label = (
                types_by_id[it["test_type_id"]]["name"]
                if (it["test_type_id"] and it["test_type_id"] in types_by_id and not unconfirmed_sug)
                else (it["raw_name"] or "").strip()
            )
            if label:
                bucket = neighbors_by_date.setdefault(dt, [])
                if label not in bucket:
                    bucket.append(label)

        low_conf_suggestions: dict[int, tuple[dict, str, Optional[str]]] = {}
        unmatched_for_ai = []
        unmatched_rows = []
        for it in all_items:
            if it["status"] != "needs_review":
                continue
            summary["items_checked"] += 1
            raw_name = (it["raw_name"] or "").strip()
            raw_unit = infer_percent_unit(raw_name, it["raw_unit"])
            if raw_unit != (it["raw_unit"] or ""):
                conn.execute(
                    "UPDATE document_items SET raw_unit = ? WHERE id = ?",
                    (raw_unit, it["id"]),
                )

            is_qual = it["raw_value"] is None and it["raw_value_text"] is not None
            is_unconfirmed_sug = (it["error_reason"] or "").startswith("Suggested match:")
            tt = call_match_test_type(
                raw_name,
                types,
                is_qualitative=is_qual,
                raw_unit=raw_unit,
                raw_ref_low=it["raw_ref_low"],
                raw_ref_high=it["raw_ref_high"],
                panel_context=ctx_by_id.get(it["id"]),
            )
            if tt is not None:
                summary["deterministic_matched"] += 1
                if it["test_type_id"] != tt["id"] or is_unconfirmed_sug:
                    conn.execute(
                        "UPDATE document_items SET test_type_id = ?, error_reason = NULL WHERE id = ?",
                        (tt["id"], it["id"]),
                    )
            else:
                # Treat a prior "Suggested match: ..." as an unconfirmed low-confidence
                # suggestion (NOT a confirmed match): clear test_type_id before
                # auto_import_doc_items, re-queue for AI matching, and preserve the
                # suggestion if AI is disabled/skipped.
                existing_tt = types_by_id.get(it["test_type_id"]) if it["test_type_id"] else None
                if existing_tt is None or is_unconfirmed_sug:
                    if is_unconfirmed_sug and existing_tt is not None:
                        low_conf_suggestions[it["id"]] = (existing_tt, "", it["error_reason"])
                    if it["test_type_id"] is not None or is_unconfirmed_sug:
                        conn.execute(
                            "UPDATE document_items SET test_type_id = NULL, error_reason = NULL WHERE id = ?",
                            (it["id"],),
                        )
                    dt = normalize_iso_date(it["raw_taken_at"]) or doc_date or ""
                    same_day = [n for n in neighbors_by_date.get(dt, []) if n != raw_name][:20]
                    idx = len(unmatched_for_ai)
                    unmatched_for_ai.append({
                        "index": idx,
                        "test_name": raw_name,
                        "unit": raw_unit,
                        "ref_low": it["raw_ref_low"],
                        "ref_high": it["raw_ref_high"],
                        "same_date_neighbors": same_day,
                    })
                    unmatched_rows.append((it, is_qual))

        if unmatched_for_ai and ai_mod is not None:
            try:
                matches = ai_mod.match_unmatched_to_catalog(
                    provider, model, key, unmatched_for_ai, catalog_summary
                )
                for m in matches:
                    idx = m.get("index")
                    tid = m.get("test_type_id")
                    if idx is None or idx >= len(unmatched_rows):
                        continue
                    it_row, is_qual = unmatched_rows[idx]
                    if tid is None:
                        low_conf_suggestions.pop(it_row["id"], None)
                        continue
                    cand_tt = types_by_id.get(tid)
                    if not cand_tt:
                        continue
                    if is_qual and (cand_tt.get("canonical_unit") or "").strip() and not _is_urine_test_type(cand_tt):
                        continue
                    if m.get("confidence") == "high":
                        low_conf_suggestions.pop(it_row["id"], None)
                        conn.execute(
                            "UPDATE document_items SET test_type_id = ?, error_reason = NULL WHERE id = ?",
                            (cand_tt["id"], it_row["id"]),
                        )
                        summary["ai_matched"] += 1
                    else:
                        low_conf_suggestions[it_row["id"]] = (cand_tt, m.get("reason") or "", None)
            except Exception as e:
                print(f"[reconcile] AI catalog fallback skipped for doc {doc_id}: {e}", flush=True)

        conn.commit()
        auto = auto_import_doc_items(conn, doc_id)

        for item_id, (cand_tt, reason, preserved_note) in low_conf_suggestions.items():
            if preserved_note:
                note = preserved_note
            elif reason:
                note = f"Suggested match: {cand_tt['name']} ({reason}) — confirm before importing"
            else:
                note = f"Suggested match: {cand_tt['name']} — confirm before importing"
            conn.execute(
                """UPDATE document_items
                      SET test_type_id = ?, error_reason = ?
                    WHERE id = ? AND status = 'needs_review'""",
                (cand_tt["id"], note, item_id),
            )

        new_status = recompute_document_status(conn, doc_id)
        if drow["extraction"]:
            try:
                ext = json.loads(drow["extraction"])
                if isinstance(ext, dict):
                    counts_now = conn.execute(
                        """SELECT
                             SUM(status = 'imported' AND auto_imported = 1) AS imported,
                             SUM(status = 'skipped' AND auto_imported = 1)  AS duplicates,
                             SUM(status = 'needs_review')                   AS needs_review
                           FROM document_items WHERE document_id = ?""",
                        (doc_id,),
                    ).fetchone()
                    ext["auto"] = {
                        "imported": counts_now["imported"] or 0,
                        "duplicates": counts_now["duplicates"] or 0,
                        "needs_review": counts_now["needs_review"] or 0,
                    }
                    conn.execute(
                        "UPDATE documents SET extraction = ?, status = ? WHERE id = ?",
                        (json.dumps(ext), new_status, doc_id),
                    )
            except Exception:
                pass
        conn.commit()

        summary["imported"] += auto.get("imported", 0)
        summary["duplicates"] += auto.get("duplicates", 0)
        summary["needs_review"] += auto.get("needs_review", 0)

    return summary
