import csv
import io
import json
import mimetypes
import re
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import access, ai
from .config import FILES_DIR
from .db import get_db, init_db, row_to_dict
from .matching import match_test_type
from .reference import CATEGORIES, age_at, categorize, resolve_range
from .units import compute_flag, known_units, parse_value, to_canonical, to_number

app = FastAPI(title="Rakta Charitra")


@app.middleware("http")
async def add_no_cache_headers(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate, private"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response



@app.on_event("startup")
def _startup():
    init_db()
    # Forgotten-PIN recovery: honour a RESET_PIN sentinel dropped in the data
    # volume by someone with server access. See access.maybe_reset_pin.
    from .config import DATA_DIR

    conn = get_db()
    try:
        access.maybe_reset_pin(conn, DATA_DIR)
        # Background extraction lives in this process, so a restart mid-read
        # leaves a document stuck on 'processing' with nothing coming to finish
        # it. Mark those as failed on boot: a failed report offers a Retry, a
        # processing one just spins forever.
        stuck = conn.execute(
            """UPDATE documents SET status = 'failed',
                   extraction = COALESCE(extraction, ?)
               WHERE status = 'processing'""",
            (json.dumps({"error": "Reading was interrupted when the app restarted. Retry to read it again."}),),
        ).rowcount
        if stuck:
            conn.commit()
            print(f"[startup] {stuck} document(s) were mid-read at shutdown; marked for retry.", flush=True)
    finally:
        conn.close()


# ---------------- private-profile access ----------------

def _token(request: Request) -> Optional[str]:
    return request.headers.get("X-Unlock") or None


def _unlocked(conn, request: Request) -> bool:
    return access.session_valid(conn, _token(request))


def _visible(conn, request: Request) -> set:
    return access.visible_member_ids(conn, _unlocked(conn, request))


def _require_member(conn, request: Request, member_id: Optional[int]):
    """404 on a member this device isn't allowed to see.

    Deliberately 404 and not 403: a private profile shouldn't even confirm it
    exists to someone who hasn't unlocked.
    """
    if not access.can_see(conn, _unlocked(conn, request), member_id):
        raise HTTPException(404, "Not found")


def _require_unlocked(conn, request: Request):
    """Guard for actions that manage privacy itself. Without this, anyone could
    simply clear the PIN and the whole scheme would be decorative. Any valid
    unlock session qualifies — the same PIN that reveals private profiles also
    permits privacy/settings changes. Bootstrap case: when no PIN exists yet,
    the first person may set one."""
    if access.get_pin_hash(conn) and not access.session_valid(conn, _token(request)):
        raise HTTPException(403, "Enter the PIN to change privacy settings")


def _require_doc(conn, request: Request, doc_id: int):
    """A document belongs to whoever it was uploaded for — the stored PDF is the
    rawest copy of a result, so it inherits that member's visibility."""
    row = conn.execute("SELECT member_id FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Not found")
    _require_member(conn, request, row["member_id"])


def _normalize_iso_date(val: Optional[str]) -> Optional[str]:
    """Validate and normalize a date string to YYYY-MM-DD, or return None."""
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    # Strip trailing time portion if present (e.g. 2025-04-12T08:30:00 or 2025-04-12 08:30)
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            return None
    return None


def auto_import_items(conn, doc_id: int) -> dict:
    """Decide the rows a human would only ever rubber-stamp, and leave the rest.

    Reviewing every row of a 100-row report is not review — past a certain
    volume the only usable action is "save all", which approves the ambiguous
    rows along with the obvious ones. That is strictly worse than importing the
    obvious ones automatically and putting a short, genuinely uncertain list in
    front of a person.

    A row is taken automatically only when nothing is left to judge:
      - the extracted name matched a catalog test. match_test_type is already
        conservative and returns nothing when a name is ambiguous, so a match
        is a real signal rather than a guess;
      - the value converts to that test's canonical unit (or the row is
        qualitative, which by then can only have matched a unit-less test);
      - no result for the same test and date already holds a different value.

    Everything else stays needs_review, and each of those carries the reason:
    unmatched names, unconvertible or missing units, and same-date conflicts —
    which are precisely the rows where a human adds something.

    An exact same-date, same-value match is skipped rather than imported: the
    report is being re-read, not re-measured. Duplicates default to skipped, as
    everywhere else in this app.

    Returns counts for the summary the review page shows.
    """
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

    # Without knowing who the report belongs to there is nothing to import into.
    # Individual rows can carry their own raw_taken_at (e.g. multi-date pasted
    # tables), falling back to the document's report_date.
    doc_taken_at = _normalize_iso_date(doc["report_date"])
    if not doc["member_id"]:
        return out

    member_id = doc["member_id"]
    types = {t["id"]: t for t in _test_types(conn)}
    member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
    m_sex = member["sex"] if member else None

    def hold(item_id, reason):
        conn.execute(
            "UPDATE document_items SET error_reason = ? WHERE id = ?", (reason, item_id)
        )

    # A report must belong to the member it is filed under before any of it is
    # written to their record. This is the single enforcement point: it covers
    # the upload path AND the legacy /extract endpoint (which has no name check
    # of its own), so a mismatched report can never be auto-imported into the
    # wrong profile. The concatenated-substring check this replaces was defeated
    # by the same family/spouse-name overlap as the upload check —
    # "dvramanarao" is a substring of "lalithawodvramanarao". match_patient_name
    # strips the relative ("W/O ...") off first, so it holds.
    if member:
        p_name = ""
        if doc["extraction"]:
            try:
                p_name = json.loads(doc["extraction"]).get("patient_name") or ""
            except Exception:
                p_name = ""
        if not match_patient_name(member["name"] or "", p_name):
            reason = (f"Name mismatch: report says '{p_name or 'unknown'}', "
                      f"profile is '{member['name']}' — confirm this is theirs or reassign")
            for it in pending:
                hold(it["id"], reason)
            out["name_mismatch"] = True
            return out

    # Values taken in this pass, so a report listing the same analyte twice does
    # not import it twice — the saved-results query below cannot see them yet.
    taken_here = {}

    for it in pending:
        item_date = _normalize_iso_date(it["raw_taken_at"]) if "raw_taken_at" in it.keys() else None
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

        if qualitative:
            text = (it["raw_value_text"] or "").strip()
            flag = it["raw_flag"] if it["raw_flag"] in ("H", "L") else None
        else:
            if it["raw_value"] is None:
                hold(it["id"], "No value reported")
                continue
            canonical = to_canonical(
                it["raw_value"], it["raw_unit"], tt["canonical_unit"], tt["conversions"]
            )
            if canonical is None:
                reason = (
                    f"No unit reported (expected {tt['canonical_unit']}) — set the unit to import"
                    if not (it["raw_unit"] or "").strip()
                    else f"Unit '{it['raw_unit']}' can't convert to {tt['canonical_unit'] or 'its unit'}"
                )
                hold(it["id"], reason)
                continue
            qualifier = it["raw_qualifier"] if it["raw_qualifier"] in ("<", ">") else None
            rlow_c = (to_canonical(it["raw_ref_low"], it["raw_unit"], tt["canonical_unit"], tt["conversions"])
                      if it["raw_ref_low"] is not None else None)
            rhigh_c = (to_canonical(it["raw_ref_high"], it["raw_unit"], tt["canonical_unit"], tt["conversions"])
                       if it["raw_ref_high"] is not None else None)
            if rlow_c is not None or rhigh_c is not None:
                eff_low, eff_high = rlow_c, rhigh_c
            else:
                eff_low, eff_high = resolve_range(tt["slug"], tt["ref_low"], tt["ref_high"], m_sex, m_age)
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
                same = any(_same_value(pv, canonical) for pv, _ in prior)
            if same:
                conn.execute(
                    """UPDATE document_items
                       SET status = 'skipped', error_reason = ?, auto_imported = 1
                       WHERE id = ?""",
                    ("Already on file for this date", it["id"]),
                )
                out["duplicates"] += 1
                out["needs_review"] -= 1
                continue
            # Same test and date, a different value. Which one is right is a
            # judgement about the report, so it goes to a person.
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
                member_id, it["test_type_id"], doc_id, item_date,
                it["raw_value"], it["raw_unit"] or "", canonical, text,
                rlow, rhigh, rlow_c_v, rhigh_c_v, flag, qualifier,
            ),
        )
        conn.execute(
            """UPDATE document_items
               SET status = 'imported', result_id = ?, error_reason = NULL, auto_imported = 1
               WHERE id = ?""",
            (cur.lastrowid, it["id"]),
        )
        taken_here.setdefault(dedup_key, []).append((canonical, text))
        out["imported"] += 1
        out["needs_review"] -= 1

    if out["imported"] > 0:
        conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (member_id,))
    conn.commit()
    return out


def recompute_doc_status(conn, doc_id: int) -> str:
    """Derive a document's status from the outcome of its extracted rows.

    Single source of truth so the commit path and the per-row import path can't
    drift. Statuses, by how many rows landed where:
      - some still need review + some imported  -> partially_imported
      - some still need review, none imported    -> needs_review
      - none need review, some imported          -> fully_imported
      - none need review, none imported, but rows exist -> the user skipped
        them all: that's 'reviewed', not 'failed'. 'failed' is reserved for a
        document with no usable rows at all (extraction genuinely produced
        nothing), so a red error state never appears for a deliberate choice.
    """
    counts = conn.execute(
        """SELECT
             COUNT(*) AS total,
             SUM(status = 'needs_review') AS needs_review,
             SUM(status = 'imported')     AS imported,
             SUM(status = 'skipped')      AS skipped
           FROM document_items WHERE document_id = ?""",
        (doc_id,),
    ).fetchone()
    total = counts["total"] or 0
    needs_review = counts["needs_review"] or 0
    imported = counts["imported"] or 0
    skipped = counts["skipped"] or 0

    if needs_review > 0:
        status = "partially_imported" if imported > 0 else "needs_review"
    elif imported > 0:
        status = "fully_imported"
    elif skipped > 0:
        status = "reviewed"          # nothing wrong — the user chose to skip
    else:
        status = "failed"            # no usable rows at all
    conn.execute("UPDATE documents SET status = ? WHERE id = ?", (status, doc_id))
    return status


# ---------------- helpers ----------------

def _get_setting(conn, key: str, default=None):
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def _ai_config(conn, override_provider=None, override_model=None):
    import os
    env_gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("LITELLM_API_KEY")
    env_openai_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("LITELLM_API_KEY")

    provider = override_provider or _get_setting(conn, "ai_provider")
    if not provider:
        if env_gemini_key or os.environ.get("GEMINI_BASE_URL"):
            provider = "gemini"
        elif env_openai_key or os.environ.get("OPENAI_BASE_URL"):
            provider = "openai"
        else:
            provider = "gemini"

    model = override_model or _get_setting(conn, f"ai_model_{provider}") or os.environ.get(f"{provider.upper()}_MODEL") or None
    # Environment API key takes precedence if set, otherwise DB key
    key = os.environ.get(f"{provider.upper()}_API_KEY") or _get_setting(conn, f"ai_key_{provider}") or os.environ.get("LITELLM_API_KEY")

    # Auto-fallback if the chosen provider has no key but another one does
    if not key and not override_provider:
        for p in ("gemini", "openai", "anthropic"):
            if p == provider:
                continue
            k = os.environ.get(f"{p.upper()}_API_KEY") or _get_setting(conn, f"ai_key_{p}")
            if k:
                provider = p
                model = _get_setting(conn, f"ai_model_{p}") or os.environ.get(f"{p.upper()}_MODEL") or None
                key = k
                break
    return provider, model, key



def _test_types(conn) -> list:
    rows = conn.execute("SELECT * FROM test_types ORDER BY category, name").fetchall()
    return [row_to_dict(r) for r in rows]


# ---------------- unlock / PIN ----------------

class PinReq(BaseModel):
    pin: str


class SetPinReq(BaseModel):
    new_pin: Optional[str] = None   # None/"" clears the PIN (unlocks everything)
    current_pin: Optional[str] = None


@app.get("/api/access")
def access_state(request: Request):
    """What this device can see. Safe to call unauthenticated — it reveals only
    whether a PIN exists, never the PIN or who is hidden."""
    conn = get_db()
    try:
        unlocked = _unlocked(conn, request)
        n_private = conn.execute("SELECT COUNT(*) c FROM members WHERE private = 1").fetchone()["c"]
        return {
            "has_pin": bool(access.get_pin_hash(conn)),
            "unlocked": unlocked,
            "private_count": n_private if unlocked else None,
        }
    finally:
        conn.close()


@app.post("/api/unlock")
def unlock(req: PinReq, request: Request):
    conn = get_db()
    try:
        stored = access.get_pin_hash(conn)
        if not stored:
            raise HTTPException(400, "No PIN is set")
        client = request.client.host if request.client else "unknown"
        wait = access.throttle_check(client)
        if wait:
            raise HTTPException(429, f"Too many attempts. Try again in {wait}s.")
        if not access.verify_pin(req.pin or "", stored):
            access.throttle_fail(client)
            raise HTTPException(401, "Incorrect PIN")
        access.throttle_reset(client)
        return access.create_session(conn)
    finally:
        conn.close()


@app.post("/api/lock")
def lock(request: Request):
    conn = get_db()
    try:
        access.drop_session(conn, _token(request))
        return {"ok": True}
    finally:
        conn.close()


@app.put("/api/access/pin")
def set_pin(req: SetPinReq, request: Request):
    """Set, change, or clear the PIN. Requires an unlocked device once a PIN
    exists — otherwise anyone could clear it and walk in."""
    conn = get_db()
    try:
        stored = access.get_pin_hash(conn)
        if stored and not _unlocked(conn, request):
            # Allow a change by presenting the current PIN instead of a session.
            if not (req.current_pin and access.verify_pin(req.current_pin, stored)):
                raise HTTPException(403, "Enter the current PIN first")
        new = (req.new_pin or "").strip()
        if not new:
            conn.execute("DELETE FROM settings WHERE key = ?", (access.PIN_SETTING,))
            conn.execute("UPDATE members SET private = 0")
            access.drop_all_sessions(conn)
            conn.commit()
            return {"has_pin": False, "note": "PIN cleared; all profiles are public again"}
        err = access.validate_pin_format(new)
        if err:
            raise HTTPException(400, err)
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (access.PIN_SETTING, access.hash_pin(new)),
        )
        # Changing the PIN must not leave old devices unlocked.
        access.drop_all_sessions(conn)
        conn.commit()
        return {"has_pin": True}
    finally:
        conn.close()


# ---------------- members ----------------

class Member(BaseModel):
    name: str
    dob: Optional[str] = None
    sex: Optional[str] = None
    color: Optional[str] = None
    private: Optional[bool] = None
    medical_info: Optional[str] = None
    medications: Optional[str] = None


@app.get("/api/members")
def list_members(request: Request):
    conn = get_db()
    try:
        vis = _visible(conn, request)
        rows = conn.execute("SELECT * FROM members ORDER BY id").fetchall()
        return [dict(r) for r in rows if r["id"] in vis]
    finally:
        conn.close()


@app.post("/api/members")
def create_member(m: Member, request: Request):
    conn = get_db()
    try:
        if m.private:
            _require_unlocked(conn, request)
        cur = conn.execute(
            "INSERT INTO members (name, dob, sex, color, private, medical_info, medications) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (m.name, m.dob, m.sex, m.color, 1 if m.private else 0, m.medical_info, m.medications),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM members WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)
    finally:
        conn.close()


@app.put("/api/members/{member_id}")
def update_member(member_id: int, m: Member, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")
        # Flipping privacy either way is a privacy change — gate it.
        private = row["private"] if m.private is None else (1 if m.private else 0)
        if private != row["private"]:
            _require_unlocked(conn, request)
        conn.execute(
            "UPDATE members SET name = ?, dob = ?, sex = ?, color = ?, private = ?, medical_info = ?, medications = ? WHERE id = ?",
            (m.name, m.dob, m.sex, m.color, private, m.medical_info, m.medications, member_id),
        )
        # Invalidate any cached analyses/descriptions for this member
        conn.execute("DELETE FROM member_descriptions WHERE member_id = ?", (member_id,))
        conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (member_id,))
        conn.commit()
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        return dict(row)
    finally:
        conn.close()


@app.delete("/api/members/{member_id}")
def delete_member(member_id: int, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        conn.execute("DELETE FROM members WHERE id = ?", (member_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ---------------- test types ----------------

@app.get("/api/test-types")
def get_test_types():
    conn = get_db()
    try:
        return _test_types(conn)
    finally:
        conn.close()


def _slugify(s: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")
    return s or "test"


class NewTestType(BaseModel):
    name: str
    canonical_unit: str = ""
    category: Optional[str] = None
    ref_low: Optional[float] = None
    ref_high: Optional[float] = None


@app.post("/api/test-types")
def create_test_type(t: NewTestType):
    """Create a test type on the fly so any extracted test can be tracked.

    The first-seen unit becomes the canonical unit; the report's reference range
    (if any) becomes the canonical default. The name is stored as an alias so
    future uploads of the same test match this type instead of duplicating it.
    """
    name = t.name.strip()
    if not name:
        raise HTTPException(400, "Name required")
    conn = get_db()
    try:
        # Reuse an existing type if the name already matches one (avoid dupes).
        existing = match_test_type(name, _test_types(conn))
        if existing:
            return existing
        base = _slugify(name)
        slug = base
        n = 2
        while conn.execute("SELECT 1 FROM test_types WHERE slug = ?", (slug,)).fetchone():
            slug = f"{base}-{n}"
            n += 1
        cur = conn.execute(
            """INSERT INTO test_types (name, slug, category, canonical_unit, conversions,
                                       ref_low, ref_high, aliases)
               VALUES (?, ?, ?, ?, '{}', ?, ?, ?)""",
            (name, slug, t.category or categorize(name), (t.canonical_unit or "").strip(),
             t.ref_low, t.ref_high, json.dumps([name])),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM test_types WHERE id = ?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)
    finally:
        conn.close()


DESCRIBE_SYSTEM = (
    "You are a clinical reference assistant. In 2-3 plain-language sentences, explain "
    "what this lab biomarker measures, why it matters, and what higher or lower values "
    "can indicate. Write for a curious layperson. No preamble, no markdown, no lists, "
    "and do not add a medical-advice disclaimer."
)


def _calculate_age(dob_str: Optional[str]) -> Optional[int]:
    if not dob_str:
        return None
    try:
        from datetime import date
        born = date.fromisoformat(dob_str[:10])
        today = date.today()
        return today.year - born.year - ((today.month, today.day) < (born.month, born.day))
    except Exception:
        return None


def _marker_history_lines(conn, member_id: int, tt_ids: Optional[list] = None,
                          include_category: bool = True, reported_units: bool = False):
    """Dense per-marker history lines for many markers, built from ONE query.

    Each line carries strictly more than a bare list of readings: the unit and
    the resolved reference range stated once, the latest reading marked as the
    current state with its in/out-of-range verdict, the reading count and the
    span in years, then the whole series oldest→newest. Naming the unit and
    range once per marker instead of once per reading is what buys the room to
    keep every reading and still add the range and status that a per-reading
    format has no space for.

    tt_ids=None means every marker this member has. Returns
    (ordered_lines, lines_by_tt_id) so a caller can pull out a single marker or
    take the lot.
    """
    params = [member_id]
    where = "r.member_id = ?"
    if tt_ids is not None:
        if not tt_ids:
            return [], {}
        where += f" AND r.test_type_id IN ({','.join('?' * len(tt_ids))})"
        params += list(tt_ids)

    # One round trip for every marker asked for. This replaced a per-marker
    # query in describe_test_type that issued one SELECT per marker in the
    # panel — 28 extra queries for a Blood panel — on every generation.
    rows = conn.execute(
        f"""SELECT r.test_type_id, r.taken_at, r.value, r.unit, r.value_canonical,
                   r.value_text, r.flag, r.qualifier,
                   t.name, t.canonical_unit, t.category
            FROM results r JOIN test_types t ON t.id = r.test_type_id
            WHERE {where} ORDER BY t.category, t.name, r.taken_at""",
        params,
    ).fetchall()

    hist = {}
    for r in rows:
        hist.setdefault(r["test_type_id"], []).append(r)

    # Ranges and in/out status come from the same resolved (sex/age-aware)
    # ranges the UI shows, so the model never disagrees with the screen.
    summary = _summary_for(conn, member_id)
    ref_by_id, status_by_id = {}, {}
    for s in summary:
        tid = s["test_type_id"]
        lo, hi = s.get("ref_low"), s.get("ref_high")
        ref_by_id[tid] = (lo, hi)
        v = s["latest"]["value_canonical"] if s.get("latest") else None
        if v is None:
            status_by_id[tid] = "text/qualitative"
        elif (lo is not None and v < lo) or (hi is not None and v > hi):
            status_by_id[tid] = "OUT OF RANGE"
        else:
            status_by_id[tid] = "in range"

    def fmt_val(p):
        if p["value_canonical"] is not None:
            v = f"{round(p['value_canonical'], 3)}"
            if p["qualifier"]:
                v = f"{p['qualifier']}{v}"
        else:
            v = p["value_text"] or "—"
        # The lab's own H/L flag on that reading — three characters, and it
        # tells the model which past readings the lab itself called abnormal.
        if p["flag"]:
            v += f"({p['flag']})"
        return v

    # The newest collection date anywhere in this set — the reference point for
    # "current". A marker whose own latest reading is much older than this is
    # not part of the present picture, however recent it looks sitting in a list
    # of latest values.
    from datetime import date as _d
    def _parse(s):
        try:
            return _d.fromisoformat(str(s)[:10])
        except (ValueError, TypeError):
            return None
    all_dates = [d for d in (_parse(r["taken_at"]) for r in rows) if d]
    newest_overall = max(all_dates) if all_dates else None

    lines, by_id = [], {}
    for tid, points in hist.items():
        name = points[0]["name"]
        unit = points[0]["canonical_unit"] or ""
        lo, hi = ref_by_id.get(tid, (None, None))
        if lo is not None and hi is not None:
            ref = f" (normal {lo}–{hi} {unit})"
        elif hi is not None:
            ref = f" (normal < {hi} {unit})"
        elif lo is not None:
            ref = f" (normal > {lo} {unit})"
        else:
            ref = f" ({unit})" if unit else ""

        latest = points[-1]
        n = len(points)
        span = ""
        if n > 1:
            try:
                from datetime import date as _date
                d0 = _date.fromisoformat(str(points[0]["taken_at"])[:10])
                d1 = _date.fromisoformat(str(latest["taken_at"])[:10])
                yrs = (d1 - d0).days / 365.25
                span = f" [{n} readings over {yrs:.1f}y]" if yrs >= 0.15 else f" [{n} readings]"
            except ValueError:
                span = f" [{n} readings]"

        # Within-range drift, computed here rather than left to the model.
        #
        # A lab flags a value only when it crosses a bound, so a marker that has
        # travelled most of the way across its own reference range — 20% to 85%
        # — is never flagged by anyone and never appears abnormal on any single
        # report. It is the least visible real trend in the data. Stating the
        # movement as a position in range makes it explicit, and doing the
        # arithmetic in Python keeps it correct: asking an LLM to do this across
        # 200 markers invites confident wrong numbers.
        drift = ""
        if n > 1 and lo is not None and hi is not None and hi > lo:
            first_v, last_v = points[0]["value_canonical"], latest["value_canonical"]
            if first_v is not None and last_v is not None:
                p0 = (first_v - lo) / (hi - lo) * 100
                p1 = (last_v - lo) / (hi - lo) * 100
                # Only when it stayed inside the range throughout: once a value
                # crosses a bound the H/L flag already tells the story.
                if 0 <= p0 <= 100 and 0 <= p1 <= 100 and abs(p1 - p0) >= 25:
                    drift = (f"  [WITHIN-RANGE DRIFT: {p0:.0f}% → {p1:.0f}% of range, "
                             f"{'rising' if p1 > p0 else 'falling'}, never flagged]")

        # How current this marker actually is, relative to the newest draw on
        # file. Without this the model reads a list of "LATEST" values as one
        # snapshot and pairs a fresh result with a months-old one as though they
        # described the same day — e.g. reassuring about kidney function from an
        # eGFR taken four months before the urine result it is explaining.
        staleness = ""
        latest_date = _parse(latest["taken_at"])
        if newest_overall and latest_date:
            days = (newest_overall - latest_date).days
            if days >= 60:
                months = round(days / 30.44)
                staleness = (f"  [NOT CURRENT: {months} month{'s' if months != 1 else ''} older than "
                             f"the most recent labs ({newest_overall.isoformat()})]")

        cat = f"[{points[0]['category'] or 'Other'}] " if include_category else ""
        head = (f"{cat}{name}{ref} — LATEST {str(latest['taken_at'])[:10]}: "
                f"{fmt_val(latest)} ({status_by_id.get(tid, '')}){staleness}{drift}")

        # Only worth the tokens when the lab's unit actually differs from the
        # canonical one — otherwise "reported as" restates the same number.
        if reported_units:
            differing = {(str(p["unit"]), p["value"]) for p in points
                         if p["unit"] and p["unit"] != unit and p["value"] is not None}
            if differing:
                units_seen = sorted({u for u, _ in differing})
                head += f"  (lab reported in {', '.join(units_seen)}; converted to {unit})"

        if n > 1:
            line = head + f"\n    full history oldest→newest{span}: " + "; ".join(
                f"{str(p['taken_at'])[:10]}: {fmt_val(p)}" for p in points)
        else:
            line = head + "  (only one reading — no trend yet)"
        lines.append(line)
        by_id[tid] = line

    return lines, by_id


@app.post("/api/test-types/{tt_id}/describe")
def describe_test_type(tt_id: int, request: Request, member_id: Optional[int] = None, force_refresh: bool = False):
    """Return a clinical reference description. If member_id is provided,
    generates a dynamic, age-specific and history-aware guide for that member.
    Otherwise, returns the cached generic test description."""
    conn = get_db()
    _require_member(conn, request, member_id)
    try:
        row = conn.execute("SELECT * FROM test_types WHERE id = ?", (tt_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")

        provider, model, key = _ai_config(conn)

        member_context = ""
        age_str = ""
        latest_str = ""
        related_str = ""
        
        if member_id is not None:
            # Check cache first
            if not force_refresh:
                cached_row = conn.execute(
                    "SELECT description, generated_at FROM member_descriptions WHERE member_id = ? AND test_type_id = ?",
                    (member_id, tt_id)
                ).fetchone()
                if cached_row:
                    import json
                    return {
                        "description": json.loads(cached_row["description"]),
                        "cached": True,
                        "generated_at": cached_row["generated_at"]
                    }

            member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
            if member:
                age = _calculate_age(member["dob"])
                sex = member["sex"] or "Not specified"
                age_str = f"{age} years old" if age is not None else "Age not specified"
                
                # Every marker in this panel, including the one being described.
                # One query builds all of it — the main test's history and the
                # rest of the panel's — instead of a SELECT per related marker.
                related_ids = [
                    r["id"] for r in conn.execute(
                        "SELECT id FROM test_types WHERE category = ? AND id != ?",
                        (row["category"], tt_id)
                    ).fetchall()
                ]
                _, by_id = _marker_history_lines(
                    conn, member_id, [tt_id] + related_ids,
                    include_category=False, reported_units=True,
                )

                history_str = by_id.get(tt_id, "No results on file")
                related_lines = [by_id[i] for i in related_ids if i in by_id]
                # Markers in the panel with nothing on file are worth one line
                # between them: absence is context, but not 28 lines of it.
                missing = len(related_ids) - len(related_lines)
                related_readings_str = "\n".join(related_lines) if related_lines else "none"
                if missing:
                    related_readings_str += f"\n({missing} other marker(s) in this panel have no readings on file.)"

                extra_context = []
                if member["medical_info"] and member["medical_info"].strip():
                    extra_context.append(f"Relevant Medical Information: {member['medical_info'].strip()}")
                if member["medications"] and member["medications"].strip():
                    extra_context.append(f"Current Medications: {member['medications'].strip()}")
                extra_context_str = "\n".join(extra_context) + "\n\n" if extra_context else ""

                # Deliberately no name: the provider needs age/sex to interpret a
                # value, but never who the person is. Keep identifiers local.
                member_context = (
                    f"Write this clinical reference guide specifically for the patient:\n"
                    f"Age: {age_str}, Sex: {sex}.\n"
                    f"{extra_context_str}"
                    f"MAIN TEST — {row['name']}. The LATEST reading is the patient's "
                    f"current state; the history behind it is the trajectory:\n{history_str}\n\n"
                    f"REST OF THE {(row['category'] or 'panel').upper()} PANEL, same format — "
                    f"read these together with the main test, they move as a system:\n{related_readings_str}\n"
                )

        if member_id is not None and member_context:
            system_prompt = _get_setting(conn, "prompt_biomarker_personalized", ai.BIOMARKER_PERSONALIZED_SYSTEM)
            prompt = (
                f"{member_context}\n"
                f"Biomarker: {row['name']}" + (f" (measured in {row['canonical_unit']})" if row['canonical_unit'] else "") + ".\n"
                f"Reference range limits: low {row['ref_low'] or 'n/a'}, high {row['ref_high'] or 'n/a'}.\n\n"
                f"Please write a guide that addresses the following:\n"
                f"1. **description**: Explain the biomarker clearly, what the reference ranges mean, and why it matters.\n"
                f"2. **high**: Ramifications of a high level.\n"
                f"3. **low**: Ramifications of a low level.\n"
                f"4. **age_related**: Note any relevant observations or normal shifts for a {age_str} patient.\n"
                # The panel data is already in member_context above; repeating it
                # here doubled the largest part of the prompt for no new signal.
                f"5. **related_tests**: Interpret this biomarker's trend — separate the "
                f"short-term move (last 1-3 readings) from the long-run direction across "
                f"the whole span. Then read it against the rest of the panel above: say "
                f"which related markers corroborate the picture, which cut against it, "
                f"and what the combined trajectory means in plain language."
            )

            try:
                import json
                text = ai.chat(provider, model, key, system_prompt, prompt).strip()
                parsed = ai._extract_json(text)
            except Exception as e:
                parsed = {
                    "description": text,
                    "high": "Clinical review suggested.",
                    "low": "Clinical review suggested.",
                    "age_related": "Refer to guidelines.",
                    "related_tests": "See related tests tab."
                }
            
            # Save cache
            conn.execute(
                """INSERT INTO member_descriptions (member_id, test_type_id, description, generated_at)
                   VALUES (?, ?, ?, datetime('now'))
                   ON CONFLICT(member_id, test_type_id) DO UPDATE SET description = excluded.description, generated_at = excluded.generated_at""",
                (member_id, tt_id, json.dumps(parsed))
            )
            conn.commit()

            # Retrieve generated_at
            gen_time = conn.execute(
                "SELECT generated_at FROM member_descriptions WHERE member_id = ? AND test_type_id = ?",
                (member_id, tt_id)
            ).fetchone()["generated_at"]

            return {"description": parsed, "cached": False, "generated_at": gen_time}

        else:
            if row["description"]:
                import json
                try:
                    parsed = json.loads(row["description"])
                    return {"description": parsed, "cached": True}
                except ValueError:
                    return {"description": {
                        "description": row["description"],
                        "high": "Refer to doctor.",
                        "low": "Refer to doctor.",
                        "age_related": "Standard limits apply.",
                        "related_tests": "See related tests."
                    }, "cached": True}
            
            system_prompt = _get_setting(conn, "prompt_biomarker_standard", ai.BIOMARKER_STANDARD_SYSTEM)
            prompt = f"Biomarker: {row['name']}" + (f" (measured in {row['canonical_unit']})" if row["canonical_unit"] else "") + "."
            try:
                import json
                text = ai.chat(provider, model, key, system_prompt, prompt).strip()
                parsed = ai._extract_json(text)
            except Exception as e:
                parsed = {
                    "description": text,
                    "high": "Clinical review suggested.",
                    "low": "Clinical review suggested.",
                    "age_related": "Refer to guidelines.",
                    "related_tests": "See related tests."
                }
            conn.execute("UPDATE test_types SET description = ? WHERE id = ?", (json.dumps(parsed), tt_id))
            conn.commit()
            return {"description": parsed, "cached": False}
    finally:
        conn.close()




def sanitize_name(text: str) -> str:
    # replace non-alphanumeric with underscores, stripping duplicate underscores
    clean = re.sub(r'[^a-zA-Z0-9]', '_', text)
    clean = re.sub(r'_+', '_', clean)
    return clean.strip('_')


# Titles to drop, and the "of" filler word that is never part of a name.
_NAME_HONORIFICS = {"mr", "mrs", "ms", "miss", "dr", "master", "smt", "sri",
                    "shri", "kum", "baby", "of"}

# Relation markers that introduce a *relative's* name on Indian lab reports:
# W/O, S/O, D/O, C/O (slash, dot or space variants) and the spelled forms. The
# patient is whoever comes before them — "LALITHA W/O RAMANA RAO" is Lalitha.
# Matched as a pattern rather than as single-letter tokens so a leading initial
# ("D V RAMANA RAO") is not mistaken for D/O and does not truncate the name.
_RELATION_RE = re.compile(
    r"\b[wsdc]\s*[/.]?\s*o\b|\b(?:wife|son|daughter|child|care|husband)\s+of\b",
    re.IGNORECASE,
)


def _patient_own_name_tokens(patient_name: str) -> list:
    """Name tokens for the patient THEMSELVES: everything from the first relation
    marker (W/O, S/O, ...) onward is discarded as a relative, then honorifics and
    bare initials are dropped."""
    head = _RELATION_RE.split((patient_name or "").lower(), maxsplit=1)[0]
    return [
        t for t in re.findall(r"[a-z0-9]+", head)
        if len(t) >= 2 and t not in _NAME_HONORIFICS
    ]


def match_patient_name(member_name: str, patient_name: str) -> bool:
    """Best-effort check that a report belongs to the selected member.

    The previous version passed on a single shared token, which let a whole
    family's reports onto one profile: relatives share a surname, and a married
    woman's report prints her husband's name, so "rao"/"ramana" overlapped
    D.V. Ramana Rao's tokens and passed. Now the member's *given* name — the
    token that actually distinguishes people within a family — must appear in the
    patient's own name, with any named relative stripped off first.

    A false reject is safe here: the report is held for review and the user
    confirms or reassigns. A false accept silently writes one person's results
    onto another's medical record, so the check leans strict.
    """
    if not patient_name or not patient_name.strip():
        return True                       # no name on the report — nothing to check
    m = [t for t in re.findall(r"[a-z0-9]+", (member_name or "").lower())
         if len(t) >= 2 and t not in _NAME_HONORIFICS]
    p = set(_patient_own_name_tokens(patient_name))
    if not m or not p:
        return True                       # unusual formatting — don't hard-block
    given = m[0]                          # first real token; initials already gone
    if given in p:
        return True
    # Concatenated spellings ("RAMANARAO"): match the given name as a substring,
    # but only when it is long enough that the overlap can't be coincidence.
    if len(given) >= 4 and any(given in tok for tok in p):
        return True
    return False


# ---------------- documents / upload / extract ----------------

@app.post("/api/documents")
async def upload_document(
    request: Request,
    background: BackgroundTasks,
    file: UploadFile = File(...),
    member_id: Optional[int] = Form(None),
):
    """Store an uploaded report and hand the reading of it to a background task.

    Uploading used to run the AI extraction inline, so the browser sat on the
    POST for as long as the model took — tens of seconds on a short report and
    several minutes on a long one, with nothing to show for it. That is a bad
    thing to ask of anyone and a worse thing to ask of someone who is not sure
    whether the app has frozen. The upload now returns as soon as the file is
    safely on disk; the document appears immediately with status 'processing'
    and fills in on its own.
    """
    _guard = get_db()
    try:
        _require_member(_guard, request, member_id)
    finally:
        _guard.close()

    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty file")

    import hashlib
    file_hash = hashlib.sha256(data).hexdigest()

    conn = get_db()
    try:
        existing = conn.execute(
            "SELECT id, filename FROM documents WHERE file_hash = ?", (file_hash,)
        ).fetchone()
        if existing and request.query_params.get("force") != "true":
            raise HTTPException(
                status_code=409,
                detail=f"This file has already been uploaded as document #{existing['id']} ('{existing['filename']}').",
            )

        member = None
        if member_id:
            member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
            if not member:
                raise HTTPException(404, "Member not found")

        mime = file.content_type or mimetypes.guess_type(file.filename or "")[0] or "application/octet-stream"
        ext = Path(file.filename or "").suffix or mimetypes.guess_extension(mime) or ""

        # Saved under a provisional name: the final Member_Month_Year name needs
        # the report date, which is not known until the AI has read the file.
        # _rename_stored_file fixes it up once extraction lands.
        person = sanitize_name(member["name"]) if member else "unassigned"
        member_dir = FILES_DIR / person
        member_dir.mkdir(parents=True, exist_ok=True)
        provisional = f"{person}_Uploaded_{uuid.uuid4().hex[:8]}{ext}"
        (member_dir / provisional).write_bytes(data)
        stored_name = f"{person}/{provisional}"

        cur = conn.execute(
            """INSERT INTO documents (member_id, filename, stored_name, mime, size, status, file_hash)
               VALUES (?, ?, ?, ?, ?, 'processing', ?)""",
            (member_id, file.filename, stored_name, mime, len(data), file_hash),
        )
        doc_id = cur.lastrowid
        conn.commit()

        # Runs after the response is sent.
        background.add_task(_process_upload_in_background, doc_id)

        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        return dict(row)
    finally:
        conn.close()


class PasteImportReq(BaseModel):
    member_id: int
    raw_text: str
    default_date: Optional[str] = None


def _refresh_analysis_bg(member_id: int) -> None:
    conn = get_db()
    try:
        _build_member_analysis(conn, member_id)
        print(f"[paste-import] refreshed health summary for member {member_id}", flush=True)
    except Exception as e:
        print(f"[paste-import] summary refresh skipped for member {member_id}: {e}", flush=True)
    finally:
        conn.close()


@app.post("/api/paste-import")
def paste_import(req: PasteImportReq, request: Request, background: BackgroundTasks):
    """Automatically clean, validate, and import raw pasted lab data (including multi-date tables)."""
    raw = (req.raw_text or "").strip()
    if not raw:
        raise HTTPException(400, "Paste some lab data first")
    if len(raw) > 250_000:
        raise HTTPException(400, "Pasted text is too large (max 250,000 characters)")

    fallback_date = _normalize_iso_date(req.default_date)
    if req.default_date and req.default_date.strip() and not fallback_date:
        raise HTTPException(400, "Fallback date must be YYYY-MM-DD")

    conn = get_db()
    try:
        _require_member(conn, request, req.member_id)
        member = conn.execute("SELECT * FROM members WHERE id = ?", (req.member_id,)).fetchone()
        if not member:
            raise HTTPException(404, "Member not found")

        provider, model, key = _ai_config(conn)
        try:
            parsed = ai.extract_from_text(provider, model, key, raw)
        except ai.AIError as e:
            raise HTTPException(400, str(e))
        except Exception as e:
            raise HTTPException(400, f"Couldn't parse pasted data: {e}")

        raw_results = parsed.get("results") or []
        if not isinstance(raw_results, list) or not raw_results:
            raise HTTPException(400, "No recognizable lab test results were found in the pasted text.")

        cleaning_notes = parsed.get("cleaning_notes") or []
        if not isinstance(cleaning_notes, list):
            cleaning_notes = [str(cleaning_notes)]
        cleaning_notes = [str(n).strip() for n in cleaning_notes if str(n).strip()]

        types = _test_types(conn)
        types_by_id = {t["id"]: t for t in types}

        # Normalize dates across all extracted rows and determine the document's summary report_date
        normalized_rows = []
        distinct_dates = set()
        for r in raw_results:
            if not isinstance(r, dict):
                continue
            name = (r.get("test_name") or "").strip()
            value, parsed_qual = parse_value(r.get("value"))
            qualifier = r.get("qualifier") or parsed_qual
            if qualifier not in ("<", ">"):
                qualifier = None
            unit = (r.get("unit") or "").strip()
            value_text = (r.get("value_text") or "").strip() or None
            if (value is None and value_text is None) or not name:
                continue

            item_date = _normalize_iso_date(r.get("taken_at")) or fallback_date
            if item_date:
                distinct_dates.add(item_date)

            ref_low = to_number(r.get("ref_low"))
            ref_high = to_number(r.get("ref_high"))
            flag = r.get("flag") if r.get("flag") in ("H", "L") else None
            is_qual = value is None and value_text is not None
            tt = match_test_type(name, types, is_qualitative=is_qual)
            canonical = None
            if tt and not is_qual:
                canonical = to_canonical(value, unit, tt["canonical_unit"], tt["conversions"])
            match_ok = tt is not None and (is_qual or canonical is not None)

            normalized_rows.append({
                "test_name": name,
                "taken_at": item_date,
                "value": value,
                "value_text": value_text,
                "qualifier": qualifier,
                "unit": unit,
                "ref_low": ref_low,
                "ref_high": ref_high,
                "flag": flag,
                "tt_id": tt["id"] if match_ok else None,
            })

        if not normalized_rows:
            raise HTTPException(400, "No valid numeric or qualitative lab values remained after cleaning.")

        sorted_dates = sorted(distinct_dates)
        latest_date = sorted_dates[-1] if sorted_dates else fallback_date

        # Persist raw pasted text as a document for full provenance
        import hashlib
        raw_bytes = raw.encode("utf-8")
        file_hash = hashlib.sha256(raw_bytes).hexdigest()
        person = sanitize_name(member["name"])
        member_dir = FILES_DIR / person
        member_dir.mkdir(parents=True, exist_ok=True)
        date_tag = latest_date or date.today().isoformat()
        fname = f"{person}_Pasted_{date_tag}_{uuid.uuid4().hex[:6]}.txt"
        (member_dir / fname).write_bytes(raw_bytes)
        stored_name = f"{person}/{fname}"

        lab_name = (parsed.get("lab_name") or "").strip() or "Pasted Data"
        extraction_meta = {
            "source": "paste",
            "report_date": latest_date,
            "dates_found": sorted_dates,
            "lab_name": lab_name,
            "patient_name": parsed.get("patient_name"),
            "cleaning_notes": cleaning_notes,
            "provider": provider,
            "model": model,
        }

        cur = conn.execute(
            """INSERT INTO documents (member_id, filename, stored_name, mime, size, report_date, lab_name, status, extraction, file_hash)
               VALUES (?, ?, ?, 'text/plain', ?, ?, ?, 'needs_review', ?, ?)""",
            (req.member_id, fname, stored_name, len(raw_bytes), latest_date, lab_name, json.dumps(extraction_meta), file_hash),
        )
        doc_id = cur.lastrowid

        for nr in normalized_rows:
            conn.execute(
                """INSERT INTO document_items (
                    document_id, raw_name, raw_taken_at, raw_value, raw_value_text, raw_unit,
                    raw_qualifier, raw_flag, raw_ref_low, raw_ref_high, page_number, test_type_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'needs_review')""",
                (
                    doc_id, nr["test_name"], nr["taken_at"], nr["value"], nr["value_text"],
                    nr["unit"], nr["qualifier"], nr["flag"], nr["ref_low"], nr["ref_high"], nr["tt_id"],
                ),
            )
        conn.commit()

        # Run standard clinical validation, unit conversion, deduplication & auto-import
        auto = auto_import_items(conn, doc_id)
        doc_status = recompute_doc_status(conn, doc_id)
        extraction_meta["auto"] = auto
        conn.execute(
            "UPDATE documents SET extraction = ?, status = ? WHERE id = ?",
            (json.dumps(extraction_meta), doc_status, doc_id),
        )
        conn.commit()

        # Gather detailed outcome breakdown for immediate UI feedback
        saved_items = conn.execute(
            """SELECT di.*, r.value_canonical, r.flag AS res_flag, r.taken_at AS res_taken_at
               FROM document_items di
               LEFT JOIN results r ON r.id = di.result_id
               WHERE di.document_id = ?
               ORDER BY COALESCE(di.raw_taken_at, '') DESC, di.id ASC""",
            (doc_id,),
        ).fetchall()

        imported_list = []
        duplicate_list = []
        review_list = []
        for si in saved_items:
            tt = types_by_id.get(si["test_type_id"]) if si["test_type_id"] else None
            entry = {
                "id": si["id"],
                "test_name": si["raw_name"],
                "matched_name": tt["name"] if tt else None,
                "taken_at": si["res_taken_at"] or si["raw_taken_at"] or latest_date,
                "value": si["raw_value"],
                "value_text": si["raw_value_text"],
                "qualifier": si["raw_qualifier"],
                "unit": si["raw_unit"] or "",
                "value_canonical": si["value_canonical"],
                "canonical_unit": tt["canonical_unit"] if tt else None,
                "flag": si["res_flag"] if si["status"] == "imported" else si["raw_flag"],
                "error_reason": si["error_reason"],
            }
            if si["status"] == "imported":
                imported_list.append(entry)
            elif si["status"] == "skipped":
                duplicate_list.append(entry)
            else:
                review_list.append(entry)

        if auto.get("imported", 0) > 0:
            background.add_task(_refresh_analysis_bg, req.member_id)

        return {
            "document_id": doc_id,
            "status": doc_status,
            "member_id": req.member_id,
            "member_name": member["name"],
            "dates_found": sorted_dates,
            "cleaning_notes": cleaning_notes,
            "name_mismatch": bool(auto.get("name_mismatch")),
            "counts": {
                "total": len(saved_items),
                "imported": len(imported_list),
                "duplicates": len(duplicate_list),
                "needs_review": len(review_list),
            },
            "imported": imported_list,
            "duplicates": duplicate_list,
            "needs_review": review_list,
        }
    finally:
        conn.close()


@app.get("/api/documents")
def list_documents(
    request: Request,
    limit: Optional[int] = None,
    offset: int = 0,
    member_id: Optional[str] = None,
    status_group: Optional[str] = None,
    search: Optional[str] = None,
):
    conn = get_db()
    try:
        vis = _visible(conn, request)
        vis_list = list(vis)
        
        # If vis_list is empty, we must ensure we handle it safely to avoid SQL syntax error
        if not vis_list:
            placeholders = "-1"
            params = []
        else:
            placeholders = ",".join("?" for _ in vis_list)
            params = list(vis_list)
            
        # Columns named explicitly to EXCLUDE d.extraction — the raw AI JSON is
        # tens of KB per document, is already parsed into document_items, and is
        # never used by the list view. `SELECT d.*` was shipping it on every load.
        query = """
            SELECT d.id, d.member_id, d.filename, d.stored_name, d.mime, d.size,
                   d.report_date, d.lab_name, d.note, d.status, d.created_at,
                   m.name AS member_name,
                   (SELECT COUNT(*) FROM results r WHERE r.document_id = d.id) AS result_count,
                   (SELECT COUNT(*) FROM document_items di WHERE di.document_id = d.id) AS extracted_count,
                   (SELECT COUNT(*) FROM document_items di WHERE di.document_id = d.id AND di.status = 'imported') AS imported_count,
                   (SELECT COUNT(*) FROM document_items di WHERE di.document_id = d.id AND di.status = 'skipped' AND (di.error_reason LIKE '%Already on file%' OR di.error_reason LIKE '%duplicate%')) AS duplicate_count,
                   (SELECT COUNT(*) FROM document_items di WHERE di.document_id = d.id AND di.status = 'needs_review') AS needs_review_count,
                   (SELECT COUNT(*) FROM document_items di WHERE di.document_id = d.id AND di.auto_imported = 1 AND di.status = 'imported') AS auto_imported_count
            FROM documents d
            LEFT JOIN members m ON m.id = d.member_id
            WHERE (d.member_id IS NULL OR d.member_id IN ({}))
        """.format(placeholders)
        
        if member_id:
            if member_id == "unassigned":
                query += " AND d.member_id IS NULL"
            else:
                try:
                    query += " AND d.member_id = ?"
                    params.append(int(member_id))
                except ValueError:
                    pass
                    
        if status_group:
            if status_group == "needs_attention":
                # 'processing' belongs here: it is not done, and a report still
                # being read should stay visible rather than vanish from both
                # filters until it finishes.
                query += " AND d.status IN ('needs_review', 'partially_imported', 'failed', 'processing')"
            elif status_group == "done":
                query += " AND d.status IN ('fully_imported', 'reviewed')"
                
        if search:
            search_str = search.strip()
            if search_str:
                query += " AND (d.filename LIKE ? OR d.lab_name LIKE ?)"
                params.append(f"%{search_str}%")
                params.append(f"%{search_str}%")
                
        query += " ORDER BY COALESCE(d.report_date, d.created_at) DESC, d.id DESC"
        
        if limit is not None:
            query += " LIMIT ? OFFSET ?"
            params.append(limit)
            params.append(offset)
            
        rows = conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


class ReassignReq(BaseModel):
    member_id: int


@app.post("/api/documents/{doc_id}/reassign")
def reassign_document(doc_id: int, req: ReassignReq, request: Request):
    """Move a document and every result it produced to a different member —
    fixes an import uploaded under the wrong person, without losing the data."""
    conn = get_db()
    try:
        _require_doc(conn, request, doc_id)
        _require_member(conn, request, req.member_id)
        if not conn.execute("SELECT 1 FROM documents WHERE id = ?", (doc_id,)).fetchone():
            raise HTTPException(404, "Document not found")
        if not conn.execute("SELECT 1 FROM members WHERE id = ?", (req.member_id,)).fetchone():
            raise HTTPException(404, "Member not found")
        # Whose analysis is now wrong is decided by whose RESULTS move, not by
        # who the document was filed under — those can differ. When a document
        # already belonged to the destination and only its results were sitting
        # on someone else, clearing "the document's previous owner" cleared the
        # destination's cache and left the stale one untouched: exactly the
        # profile still describing another person's readings.
        affected = {
            r["member_id"] for r in conn.execute(
                "SELECT DISTINCT member_id FROM results WHERE document_id = ?", (doc_id,)
            ).fetchall() if r["member_id"] is not None
        }
        old_doc = conn.execute("SELECT member_id FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if old_doc and old_doc["member_id"]:
            affected.add(old_doc["member_id"])
        affected.add(req.member_id)

        moved = conn.execute(
            "UPDATE results SET member_id = ? WHERE document_id = ?", (req.member_id, doc_id)
        ).rowcount
        conn.execute("UPDATE documents SET member_id = ? WHERE id = ?", (req.member_id, doc_id))
        if affected:
            conn.execute(
                f"DELETE FROM member_analyses WHERE member_id IN ({','.join('?' * len(affected))})",
                tuple(affected),
            )
        conn.commit()
        return {"ok": True, "moved": moved}
    finally:
        conn.close()


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: int, request: Request):
    """Delete an entire import: the document, its stored file, and every result
    that was saved from it. Manually-entered results (no document) are untouched."""
    conn = get_db()
    try:
        _require_doc(conn, request, doc_id)
        doc = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not doc:
            raise HTTPException(404, "Document not found")
        deleted = conn.execute("DELETE FROM results WHERE document_id = ?", (doc_id,)).rowcount
        conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
        if doc["member_id"]:
            conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (doc["member_id"],))
        conn.commit()
        # Remove the stored file too (best-effort; DB state is the source of truth).
        try:
            path = FILES_DIR / doc["stored_name"]
            if path.exists():
                path.unlink()
        except OSError:
            pass
        return {"ok": True, "deleted_results": deleted}
    finally:
        conn.close()


@app.get("/api/documents/{doc_id}/file")
def get_document_file(doc_id: int, request: Request):
    conn = get_db()
    try:
        _require_doc(conn, request, doc_id)
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")
        path = FILES_DIR / row["stored_name"]
        if not path.exists():
            raise HTTPException(404, "File missing")

        # Passing filename= to FileResponse sets Content-Disposition: attachment,
        # which forces a download and leaves the user cleaning up a Downloads
        # folder just to glance at a report. Serve inline so it opens in a tab
        # and the browser disposes of it on its own.
        #
        # Only for formats that cannot carry script, though. These are
        # user-uploaded files served from the app's own origin, so rendering,
        # say, an HTML or SVG upload inline would run its script with access to
        # this session. Those keep the download behaviour.
        mime = (row["mime"] or "").lower()
        inline_ok = mime == "application/pdf" or (
            mime.startswith("image/") and "svg" not in mime
        )
        # RFC 5987: the plain filename stays ASCII-safe for old clients, the
        # filename* carries the real one.
        name = row["filename"] or "report"
        ascii_name = name.encode("ascii", "replace").decode("ascii").replace('"', "'")
        disposition = "inline" if inline_ok else "attachment"
        return FileResponse(
            path,
            media_type=row["mime"],
            headers={
                "Content-Disposition": (
                    f"{disposition}; filename=\"{ascii_name}\"; "
                    f"filename*=UTF-8''{quote(name)}"
                )
            },
        )
    finally:
        conn.close()


class ExtractReq(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None


def _process_upload_in_background(doc_id: int) -> None:
    """Read an uploaded report after the response has already gone back.

    Runs on its own connection because the request's is closed by the time this
    starts. Every failure has to be caught and written to the document: nobody
    is waiting on this call, so an exception that escapes would leave the report
    stuck on "Reading…" forever with no way to find out why.
    """
    conn = get_db()
    try:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            return
        try:
            _run_extraction(conn, doc_id, row)
        except Exception as e:
            conn.execute(
                "UPDATE documents SET status = 'failed', extraction = ? WHERE id = ?",
                (json.dumps({"error": f"Couldn't read this report: {e}"}), doc_id),
            )
            conn.commit()
            return
        # Now that the report date is known, give the file the name the rest of
        # the app expects (Member_Month_Year). Best effort: a failed rename is
        # cosmetic and must not undo a successful import.
        try:
            _rename_stored_file(conn, doc_id)
        except Exception:
            pass

        # Refresh the member's health summary — but only once the whole batch is
        # in. Someone uploading five reports would otherwise pay for five full
        # analyses and see four of them immediately superseded, so this waits
        # until nothing else is still being read for that person.
        member_id = row["member_id"]
        if member_id:
            still_reading = conn.execute(
                "SELECT COUNT(*) c FROM documents WHERE member_id = ? AND status = 'processing' AND id != ?",
                (member_id, doc_id),
            ).fetchone()["c"]
            if not still_reading:
                try:
                    _build_member_analysis(conn, member_id)
                    print(f"[upload] refreshed health summary for member {member_id}", flush=True)
                except Exception as e:
                    # Never fail the import over this. The results are saved; the
                    # summary just stays flagged stale and regenerates on demand.
                    print(f"[upload] summary refresh skipped for member {member_id}: {e}", flush=True)
    finally:
        conn.close()


def _rename_stored_file(conn, doc_id: int) -> None:
    """Rename an uploaded file to Member_Month_Year once its date is known."""
    row = conn.execute(
        """SELECT d.stored_name, d.report_date, d.filename, m.name AS member_name
           FROM documents d LEFT JOIN members m ON m.id = d.member_id
           WHERE d.id = ?""",
        (doc_id,),
    ).fetchone()
    if not row or not row["stored_name"]:
        return
    src = FILES_DIR / row["stored_name"]
    if not src.exists():
        return

    person = sanitize_name(row["member_name"]) if row["member_name"] else "unassigned"
    month, year = "UnknownMonth", "UnknownYear"
    if row["report_date"]:
        m = re.match(r"(\d{4})[-/](\d{1,2})", str(row["report_date"]))
        if m:
            try:
                dt = date(int(m.group(1)), int(m.group(2)), 1)
                month, year = dt.strftime("%B"), str(dt.year)
            except ValueError:
                pass

    ext = Path(row["filename"] or "").suffix or src.suffix
    member_dir = FILES_DIR / person
    member_dir.mkdir(parents=True, exist_ok=True)
    base = f"{person}_{month}_{year}"
    final = f"{base}{ext}"
    n = 0
    while (member_dir / final).exists():
        n += 1
        final = f"{base}_{n}{ext}"
    src.rename(member_dir / final)
    conn.execute(
        "UPDATE documents SET stored_name = ?, filename = ? WHERE id = ?",
        (f"{person}/{final}", final, doc_id),
    )
    conn.commit()


def _run_extraction(conn, doc_id: int, row, provider_override=None, model_override=None) -> dict:
    """Read a stored report with AI, record its rows, and auto-import the certain ones.

    Split out of the /extract endpoint so an upload can hand this work to a
    background task. It is the slow part — an AI call over a whole PDF, which
    can run for minutes on a long report — and making someone sit and watch it
    is what made uploading feel like it had hung.
    """
    # Fallback for legacy documents uploaded before this update
    data = (FILES_DIR / row["stored_name"]).read_bytes()
    provider, model, key = _ai_config(conn, provider_override, model_override)
    extraction_sys = _get_setting(conn, "prompt_extraction_system", ai.EXTRACTION_SYSTEM)
    try:
        parsed = ai.extract(provider, model, key, data, row["mime"], system_prompt=extraction_sys)
    except ai.AIError as e:
        raise HTTPException(400, str(e))

    types = _test_types(conn)
    items = []
    for r in parsed.get("results", []):
        name = r.get("test_name")
        value, parsed_qual = parse_value(r.get("value"))
        qualifier = r.get("qualifier") or parsed_qual
        if qualifier not in ("<", ">"):
            qualifier = None
        unit = (r.get("unit") or "").strip()
        value_text = (r.get("value_text") or "").strip() or None
        is_qual = value is None and value_text is not None
        if (value is None and value_text is None) or not name or not str(name).strip():
            continue
        ref_low = to_number(r.get("ref_low"))
        ref_high = to_number(r.get("ref_high"))
        tt = match_test_type(name, types, is_qualitative=is_qual)
        canonical = None
        if tt and not is_qual:
            canonical = to_canonical(value, unit, tt["canonical_unit"], tt["conversions"])
        match_ok = tt is not None and (is_qual or canonical is not None)
        items.append(
            {
                "test_name": name,
                "value": value,
                "value_text": value_text,
                "qualifier": qualifier,
                "unit": unit,
                "ref_low": ref_low,
                "ref_high": ref_high,
                "flag": r.get("flag"),
                "matched_test_type_id": tt["id"] if match_ok else None,
                "matched_name": tt["name"] if match_ok else None,
                "canonical_unit": tt["canonical_unit"] if match_ok else None,
                "value_canonical": canonical if match_ok else None,
                "unit_known": match_ok,
            }
        )

    report_date = parsed.get("report_date")
    response = {
        "document_id": doc_id,
        "report_date": report_date,
        "lab_name": parsed.get("lab_name"),
        "patient_name": parsed.get("patient_name"),
        "provider": provider,
        "model": model,
        "items": items,
    }
    
    # Clear existing items and update documents status
    conn.execute("DELETE FROM document_items WHERE document_id = ?", (doc_id,))
    
    # Populate document_items table
    for r in parsed.get("results", []):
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
        page_num = r.get("page_number")
        try:
            page_num = int(float(page_num)) if page_num is not None else 1
        except ValueError:
            page_num = 1
            
        tt = match_test_type(name, types,
                             is_qualitative=(value is None and value_text is not None))
        canonical = None
        if tt and value is not None:
            canonical = to_canonical(value, unit, tt["canonical_unit"], tt["conversions"])
        match_ok = tt is not None and (value is None or canonical is not None)
        
        conn.execute(
            """INSERT INTO document_items (
                document_id, raw_name, raw_value, raw_value_text, raw_unit, raw_qualifier, raw_flag,
                raw_ref_low, raw_ref_high, page_number, test_type_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_review')""",
            (
                doc_id, name, value, value_text, unit, qualifier, r.get("flag"),
                ref_low, ref_high, page_num, tt["id"] if match_ok else None
            )
        )

    conn.execute(
        """UPDATE documents SET status = 'needs_review',
               report_date = COALESCE(?, report_date),
               lab_name = COALESCE(?, lab_name),
               extraction = ? WHERE id = ?""",
        (report_date, parsed.get("lab_name"), json.dumps(response), doc_id),
    )
    conn.commit()

    auto = auto_import_items(conn, doc_id)
    response["auto"] = auto
    conn.execute("UPDATE documents SET extraction = ?, status = ? WHERE id = ?",
                 (json.dumps(response), recompute_doc_status(conn, doc_id), doc_id))
    conn.commit()
    return response


@app.post("/api/documents/{doc_id}/extract")
def extract_document(doc_id: int, req: ExtractReq, request: Request):
    conn = get_db()
    try:
        _require_doc(conn, request, doc_id)
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")
        if row["extraction"]:
            # Already read — hand back the saved result rather than paying for
            # the AI call a second time.
            return json.loads(row["extraction"])
        return _run_extraction(conn, doc_id, row, req.provider, req.model)
    finally:
        conn.close()


@app.get("/api/documents/{doc_id}/extraction")
def get_extraction(doc_id: int, request: Request):
    """Return the saved extraction payload for a document so its review can be
    resumed without re-running the AI. 404 if the document was never extracted."""
    conn = get_db()
    try:
        _require_doc(conn, request, doc_id)
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")
        doc = dict(row)
            
        items = conn.execute("SELECT * FROM document_items WHERE document_id = ?", (doc_id,)).fetchall()
        
        # Build items payload
        types = {t["id"]: t for t in _test_types(conn)}
        item_list = []
        for it in items:
            tt = types.get(it["test_type_id"]) if it["test_type_id"] else None
            canonical = None
            if tt and it["raw_value"] is not None:
                canonical = to_canonical(it["raw_value"], it["raw_unit"], tt["canonical_unit"], tt["conversions"])
            match_ok = tt is not None and (it["raw_value"] is None or canonical is not None)
            
            item_list.append({
                "id": it["id"],
                "test_name": it["raw_name"],
                "taken_at": (it["raw_taken_at"] if "raw_taken_at" in it.keys() else None) or doc["report_date"],
                "value": it["raw_value"],
                "value_text": it["raw_value_text"],
                "qualifier": it["raw_qualifier"],
                "unit": it["raw_unit"],
                "ref_low": it["raw_ref_low"],
                "ref_high": it["raw_ref_high"],
                "flag": it["raw_flag"],
                "page_number": it["page_number"],
                "matched_test_type_id": it["test_type_id"] if match_ok else None,
                "matched_name": tt["name"] if match_ok else None,
                "canonical_unit": tt["canonical_unit"] if match_ok else None,
                "value_canonical": canonical if match_ok else None,
                "unit_known": match_ok,
                "status": it["status"],
                "error_reason": it["error_reason"],
                "result_id": it["result_id"],
                "auto_imported": bool(it["auto_imported"]),
            })
            
        # Try to parse provider, model, and error from extraction fallback
        provider = None
        model = None
        error = None
        if doc["extraction"]:
            try:
                ext_payload = json.loads(doc["extraction"])
                provider = ext_payload.get("provider")
                model = ext_payload.get("model")
                error = ext_payload.get("error")
            except Exception:
                pass
                
        # Counts for the "handled automatically" summary, so the page can lead
        # with what still needs a person rather than the full list.
        auto_summary = {
            "imported": sum(1 for i in item_list if i["auto_imported"] and i["status"] == "imported"),
            "duplicates": sum(1 for i in item_list if i["auto_imported"] and i["status"] == "skipped"),
            "needs_review": sum(1 for i in item_list if i["status"] == "needs_review"),
        }

        return {
            "document_id": doc_id,
            "auto": auto_summary,
            "report_date": doc["report_date"],
            "lab_name": doc["lab_name"],
            "patient_name": doc.get("patient_name") or (json.loads(doc["extraction"]).get("patient_name") if doc["extraction"] else None),
            "status": doc["status"],
            "provider": provider,
            "model": model,
            "items": item_list,
            "error": error
        }
    finally:
        conn.close()


# ---------------- commit results ----------------

class CommitItem(BaseModel):
    test_type_id: int
    value: Optional[float] = None       # None for a qualitative result
    value_text: Optional[str] = None    # "Negative", "B+" — set instead of value
    unit: str = ""
    qualifier: Optional[str] = None     # '<' or '>' for a non-detect / limit result
    flag: Optional[str] = None          # only honoured for qualitative rows
    ref_low: Optional[float] = None
    ref_high: Optional[float] = None
    note: Optional[str] = None
    document_item_id: Optional[int] = None
    taken_at: Optional[str] = None      # optional per-item date override (multi-date paste/imports)


class CommitReq(BaseModel):
    member_id: int
    taken_at: str
    document_id: Optional[int] = None
    # Set true to save even when a result with the same date + value already
    # exists for this member and test (the "save anyway" override).
    force: bool = False
    ignore_duplicates: bool = False
    items: list[CommitItem]


def _same_value(a: Optional[float], b: Optional[float]) -> bool:
    """Two canonical values count as the same reading if they're equal within a
    tiny relative tolerance (guards against float round-trips)."""
    if a is None or b is None:
        return a is b
    return abs(a - b) <= 1e-6 * max(1.0, abs(a), abs(b))


@app.post("/api/results/commit")
def commit_results(req: CommitReq, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, req.member_id)
        types = {t["id"]: t for t in _test_types(conn)}
        member = conn.execute("SELECT * FROM members WHERE id = ?", (req.member_id,)).fetchone()

        # The document and the member arrive as two independent fields, and
        # nothing used to check they agreed — so a review committed while the
        # member selector pointed elsewhere wrote one person's report onto
        # another's record, with the results still linked to the original PDF.
        # That is how 40 of the patient's readings ended up on his son's profile.
        #
        # An unassigned document is fine: committing it is what assigns it.
        if req.document_id:
            doc = conn.execute(
                "SELECT member_id, extraction FROM documents WHERE id = ?", (req.document_id,)
            ).fetchone()
            if not doc:
                raise HTTPException(404, "Document not found")
            if doc["member_id"] and doc["member_id"] != req.member_id:
                owner = conn.execute(
                    "SELECT name FROM members WHERE id = ?", (doc["member_id"],)
                ).fetchone()
                raise HTTPException(
                    400,
                    f"This report belongs to {owner['name'] if owner else 'another profile'}. "
                    f"Reassign the report first if it is filed under the wrong person.",
                )
            # Defence in depth: the same name check the upload path and
            # auto-import use, so an unassigned report cannot be committed to
            # someone the report itself names as a different patient.
            if member and doc["extraction"]:
                try:
                    p_name = json.loads(doc["extraction"]).get("patient_name") or ""
                except Exception:
                    p_name = ""
                if p_name and not match_patient_name(member["name"] or "", p_name):
                    raise HTTPException(
                        400,
                        f"This report names '{p_name}', but you are saving it to "
                        f"'{member['name']}'. Check the profile before saving.",
                    )
        m_sex = member["sex"] if member else None
        skipped = []
        duplicates = []
        prepared = []  # rows that pass validation, ready to insert
        
        # Track items skipped in this commit pass
        skipped_item_ids = {} # item_id -> reason
        
        for it in req.items:
            item_date = _normalize_iso_date(it.taken_at) or _normalize_iso_date(req.taken_at) or req.taken_at
            m_age = age_at(member["dob"], item_date) if member else None
            tt = types.get(it.test_type_id)
            if not tt:
                skipped.append({"reason": "unknown test type"})
                if it.document_item_id:
                    skipped_item_ids[it.document_item_id] = "unknown test type"
                continue

            # Qualitative result: store the text as reported. There's no unit to
            # convert and no range to compare against, so the lab's own flag is
            # the only abnormality signal we have.
            text = (it.value_text or "").strip()
            if it.value is None and text:
                q_flag = it.flag if it.flag in ("H", "L") else None
                existing = conn.execute(
                    "SELECT value_text FROM results WHERE member_id = ? AND test_type_id = ? AND taken_at = ?",
                    (req.member_id, it.test_type_id, item_date),
                ).fetchall()
                is_dup = any((e["value_text"] or "").strip().lower() == text.lower() for e in existing)
                if not is_dup:
                    # Same within-commit blind spot as the numeric branch below.
                    is_dup = any(
                        p[0].test_type_id == it.test_type_id
                        and p[7] == item_date
                        and (p[6] or "").strip().lower() == text.lower()
                        for p in prepared
                    )
                if is_dup:
                    duplicates.append({"name": tt["name"], "date": item_date, "value": text, "unit": ""})
                    if req.ignore_duplicates:
                        continue
                prepared.append((it, None, None, None, q_flag, None, text, item_date))
                continue
            if it.value is None:
                skipped.append({"name": tt["name"], "reason": "no value reported"})
                if it.document_item_id:
                    skipped_item_ids[it.document_item_id] = "no value reported"
                continue

            canonical = to_canonical(it.value, it.unit, tt["canonical_unit"], tt["conversions"])
            if canonical is None:
                # One incompatible unit must not sink the whole report — skip this
                # row, save the rest, and tell the caller what didn't go in.
                if not (it.unit or "").strip():
                    reason = f"no unit reported (expected {tt['canonical_unit']}) — set the unit in review"
                else:
                    reason = f"unit '{it.unit}' can't convert to {tt['canonical_unit'] or 'its unit'}"
                skipped.append({"name": tt["name"], "unit": it.unit, "reason": reason})
                if it.document_item_id:
                    skipped_item_ids[it.document_item_id] = reason
                continue
            rlow_c = to_canonical(it.ref_low, it.unit, tt["canonical_unit"], tt["conversions"]) if it.ref_low is not None else None
            rhigh_c = to_canonical(it.ref_high, it.unit, tt["canonical_unit"], tt["conversions"]) if it.ref_high is not None else None
            # Never blend sources: if the report printed either bound, that range
            # stands on its own (a missing side means unbounded). Only a report
            # with no range at all falls back to the catalog, resolved for this
            # member's sex and age.
            if rlow_c is not None or rhigh_c is not None:
                eff_low, eff_high = rlow_c, rhigh_c
            else:
                eff_low, eff_high = resolve_range(tt["slug"], tt["ref_low"], tt["ref_high"], m_sex, m_age)
            qualifier = it.qualifier if it.qualifier in ("<", ">") else None
            flag = compute_flag(canonical, eff_low, eff_high, qualifier)

            # A duplicate is the same member + test + date carrying the same
            # (canonical) value — i.e. re-importing a report already on file.
            existing = conn.execute(
                "SELECT value_canonical FROM results WHERE member_id = ? AND test_type_id = ? AND taken_at = ?",
                (req.member_id, it.test_type_id, item_date),
            ).fetchall()
            is_dup = any(_same_value(e["value_canonical"], canonical) for e in existing)
            # ...and against rows earlier in *this* commit. The query above only
            # sees what is already saved, so a report that prints the same
            # analyte twice (a summary page and a detail page both listing
            # "ALBUMIN 4.4 g/dL") cleared the check on both rows and inserted
            # both. File-level dedup cannot help here — it is one file.
            if not is_dup:
                is_dup = any(
                    p[0].test_type_id == it.test_type_id
                    and p[7] == item_date
                    and _same_value(p[1], canonical)
                    for p in prepared
                )
            if is_dup:
                duplicates.append({
                    "name": tt["name"], "date": item_date,
                    "value": it.value, "unit": it.unit,
                })
                if req.ignore_duplicates:
                    continue

            prepared.append((it, canonical, rlow_c, rhigh_c, flag, qualifier, None, item_date))

        # Block on duplicates unless the caller explicitly forces the save or ignores duplicates. Nothing
        # is written in this case, so the client can safely retry with force=true or ignore_duplicates=true.
        if duplicates and not req.force and not req.ignore_duplicates:
            return {"created": 0, "skipped": skipped, "duplicates": duplicates,
                    "needs_confirmation": True}

        created = 0
        for it, canonical, rlow_c, rhigh_c, flag, qualifier, text, item_date in prepared:
            cur = conn.execute(
                """INSERT INTO results
                   (member_id, test_type_id, document_id, taken_at, value, unit, value_canonical,
                    value_text, ref_low, ref_high, ref_low_canonical, ref_high_canonical,
                    flag, qualifier, note)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    req.member_id, it.test_type_id, req.document_id, item_date,
                    it.value, it.unit, canonical, text, it.ref_low, it.ref_high,
                    rlow_c, rhigh_c, flag, qualifier, it.note,
                ),
            )
            result_id = cur.lastrowid
            created += 1
            
            # If from a document_items, update its status
            if it.document_item_id:
                conn.execute(
                    "UPDATE document_items SET status = 'imported', result_id = ? WHERE id = ?",
                    (result_id, it.document_item_id)
                )

        if req.document_id:
            # Update skipped items
            for item_id, reason in skipped_item_ids.items():
                conn.execute(
                    "UPDATE document_items SET status = 'skipped', error_reason = ? WHERE id = ?",
                    (reason, item_id)
                )
                
            # If the user didn't submit some of the document items, mark them as skipped/not selected
            conn.execute(
                """UPDATE document_items SET status = 'skipped', error_reason = 'Not selected for import'
                   WHERE document_id = ? AND status = 'needs_review'""",
                (req.document_id,)
            )
            
            conn.execute(
                "UPDATE documents SET member_id = COALESCE(member_id, ?) WHERE id = ?",
                (req.member_id, req.document_id),
            )
            recompute_doc_status(conn, req.document_id)

        if created > 0:
            conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (req.member_id,))

        conn.commit()
        return {"created": created, "skipped": skipped, "duplicates": duplicates}
    finally:
        conn.close()


class ItemImportReq(BaseModel):
    member_id: int
    taken_at: str
    item: CommitItem


@app.post("/api/documents/{doc_id}/items/{item_id}/import")
def import_document_item(doc_id: int, item_id: int, req: ItemImportReq, request: Request):
    conn = get_db()
    try:
        # Guard both ends: the destination member AND the source document. Without
        # the second check a locked device could touch a private member's
        # extracted rows if it ever learned the id.
        _require_member(conn, request, req.member_id)
        _require_doc(conn, request, doc_id)

        # Verify document and item exist
        doc = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not doc:
            raise HTTPException(404, "Document not found")
        item_row = conn.execute("SELECT * FROM document_items WHERE id = ? AND document_id = ?", (item_id, doc_id)).fetchone()
        if not item_row:
            raise HTTPException(404, "Document item not found")
            
        types = {t["id"]: t for t in _test_types(conn)}
        tt = types.get(req.item.test_type_id)
        if not tt:
            raise HTTPException(400, "Unknown test type")
            
        member = conn.execute("SELECT * FROM members WHERE id = ?", (req.member_id,)).fetchone()
        m_sex = member["sex"] if member else None
        m_age = age_at(member["dob"], req.taken_at) if member else None
        
        # Validation
        text = (req.item.value_text or "").strip()
        if req.item.value is None and text:
            q_flag = req.item.flag if req.item.flag in ("H", "L") else None
            canonical = None
            rlow_c, rhigh_c = None, None
            flag = q_flag
            qualifier = None
        else:
            if req.item.value is None:
                raise HTTPException(400, "No value reported")
                
            canonical = to_canonical(req.item.value, req.item.unit, tt["canonical_unit"], tt["conversions"])
            if canonical is None:
                if not (req.item.unit or "").strip():
                    reason = f"No unit reported (expected {tt['canonical_unit']})"
                else:
                    reason = f"Unit '{req.item.unit}' cannot convert to {tt['canonical_unit']}"
                raise HTTPException(400, reason)
                
            rlow_c = to_canonical(req.item.ref_low, req.item.unit, tt["canonical_unit"], tt["conversions"]) if req.item.ref_low is not None else None
            rhigh_c = to_canonical(req.item.ref_high, req.item.unit, tt["canonical_unit"], tt["conversions"]) if req.item.ref_high is not None else None
            
            if rlow_c is not None or rhigh_c is not None:
                eff_low, eff_high = rlow_c, rhigh_c
            else:
                eff_low, eff_high = resolve_range(tt["slug"], tt["ref_low"], tt["ref_high"], m_sex, m_age)
                
            qualifier = req.item.qualifier if req.item.qualifier in ("<", ">") else None
            flag = compute_flag(canonical, eff_low, eff_high, qualifier)
            
        # Insert result
        cur = conn.execute(
            """INSERT INTO results
               (member_id, test_type_id, document_id, taken_at, value, unit, value_canonical,
                value_text, ref_low, ref_high, ref_low_canonical, ref_high_canonical,
                flag, qualifier, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                req.member_id, req.item.test_type_id, doc_id, req.taken_at,
                req.item.value, req.item.unit, canonical, text if text else None,
                req.item.ref_low, req.item.ref_high, rlow_c, rhigh_c, flag, qualifier, req.item.note,
            ),
        )
        result_id = cur.lastrowid
        
        # Update document_item
        conn.execute(
            """UPDATE document_items 
               SET status = 'imported', result_id = ?, test_type_id = ?
               WHERE id = ?""",
            (result_id, req.item.test_type_id, item_id)
        )
        
        conn.execute(
            "UPDATE documents SET member_id = COALESCE(member_id, ?) WHERE id = ?",
            (req.member_id, doc_id),
        )
        new_status = recompute_doc_status(conn, doc_id)

        conn.commit()
        return {"ok": True, "result_id": result_id, "document_status": new_status}
    finally:
        conn.close()


# ---------------- reading results / trends ----------------

@app.get("/api/members/{member_id}/markers/{tt_id}/provenance")
def marker_provenance(member_id: int, tt_id: int, request: Request):
    """Every reading of one marker with the document it was imported from.

    The analysis speaks in dates ("elevated in January 2025"), but a date is an
    inference: on import every row inherits the ONE report_date the AI read off
    the PDF, so a single misread date relabels an entire report. Without a way
    back to the source there is no way to tell a real result from a mis-dated
    one. This is that way back.
    """
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        tt = conn.execute("SELECT id, name, canonical_unit FROM test_types WHERE id = ?", (tt_id,)).fetchone()
        if not tt:
            raise HTTPException(404, "Unknown test")
        rows = conn.execute(
            """SELECT r.id, r.taken_at, r.value, r.unit, r.value_canonical, r.value_text,
                      r.flag, r.qualifier, r.created_at,
                      d.id AS document_id, d.filename, d.report_date, d.lab_name,
                      di.page_number, di.auto_imported
               FROM results r
               LEFT JOIN documents d ON d.id = r.document_id
               LEFT JOIN document_items di ON di.result_id = r.id
               WHERE r.member_id = ? AND r.test_type_id = ?
               ORDER BY r.taken_at DESC""",
            (member_id, tt_id),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            # The date on the result vs the date on the source document. They
            # normally match — when they don't, the reading was edited or
            # re-dated by hand, and that is worth seeing.
            d["date_matches_document"] = (
                str(d["report_date"] or "")[:10] == str(d["taken_at"] or "")[:10]
                if d["report_date"] else None
            )
            d["auto_imported"] = bool(d["auto_imported"])
            out.append(d)
        return {"test_type_id": tt["id"], "name": tt["name"],
                "canonical_unit": tt["canonical_unit"], "readings": out}
    finally:
        conn.close()


@app.get("/api/results")
def get_results(request: Request, member_id: Optional[int] = None, test_type_id: Optional[int] = None):
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        q = """SELECT r.*, t.name AS test_name, t.slug AS test_slug, t.canonical_unit,
                      t.category, t.ref_low AS cat_ref_low, t.ref_high AS cat_ref_high,
                      m.name AS member_name, m.sex AS member_sex, m.dob AS member_dob
               FROM results r
               JOIN test_types t ON t.id = r.test_type_id
               JOIN members m ON m.id = r.member_id
               WHERE 1=1"""
        params = []
        # Unfiltered queries must never spill a private member's rows.
        vis = _visible(conn, request)
        if vis:
            q += f" AND r.member_id IN ({','.join('?' * len(vis))})"
            params.extend(sorted(vis))
        else:
            return []
        if member_id is not None:
            q += " AND r.member_id = ?"
            params.append(member_id)
        if test_type_id is not None:
            q += " AND r.test_type_id = ?"
            params.append(test_type_id)
        q += " ORDER BY r.taken_at"
        rows = conn.execute(q, params).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            # Same reconciliation as the summary, per result: the report's own
            # range wins whole; otherwise the catalog range for this member's sex
            # and age *at that draw*. Never a blend of the two.
            if d["ref_low_canonical"] is not None or d["ref_high_canonical"] is not None:
                d["eff_ref_low"], d["eff_ref_high"] = d["ref_low_canonical"], d["ref_high_canonical"]
                d["ref_source"] = "report"
            else:
                d["eff_ref_low"], d["eff_ref_high"] = resolve_range(
                    d["test_slug"], d["cat_ref_low"], d["cat_ref_high"],
                    d["member_sex"], age_at(d["member_dob"], d["taken_at"]),
                )
                d["ref_source"] = "catalog"
            out.append(d)
        return out
    finally:
        conn.close()


def _summary_for(conn, member_id: int) -> list:
    """One row per test type the member has data for, with latest value + count."""
    rows = conn.execute(
            """SELECT t.id AS test_type_id, t.name, t.slug, t.category, t.canonical_unit,
                      t.ref_low, t.ref_high, t.zones, COUNT(*) AS n,
                      MAX(r.taken_at) AS latest_at,
                      SUM(CASE WHEN r.flag IS NOT NULL THEN 1 ELSE 0 END) AS flagged
               FROM results r JOIN test_types t ON t.id = r.test_type_id
               WHERE r.member_id = ?
               GROUP BY t.id ORDER BY t.category, t.name""",
        (member_id,),
    ).fetchall()
    # Pull every point in one query so the client needs no per-row fetch for
    # the inline sparkline (a member can have 100+ test types).
    pts = conn.execute(
        """SELECT test_type_id, value_canonical, value_text, flag, qualifier, taken_at, value, unit,
                  ref_low_canonical, ref_high_canonical
           FROM results WHERE member_id = ? ORDER BY test_type_id, taken_at""",
        (member_id,),
    ).fetchall()
    series = {}
    for p in pts:
        series.setdefault(p["test_type_id"], []).append(dict(p))

    member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
    m_sex = member["sex"] if member else None
    out = []
    for r in rows:
        s = series.get(r["test_type_id"], [])
        d = row_to_dict(r)
        d["flagged"] = int(r["flagged"] or 0)
        latest = s[-1] if s else None
        d["latest"] = latest
        # Qualitative points have no number — keep them out of the sparkline.
        d["spark"] = [p["value_canonical"] for p in s if p["value_canonical"] is not None]
        # Resolve ONE authoritative range per marker so the client never has to
        # (and never gets to) blend the report's range with the catalog's.
        m_age = age_at(member["dob"], latest["taken_at"]) if member and latest else None
        lo = latest["ref_low_canonical"] if latest else None
        hi = latest["ref_high_canonical"] if latest else None
        if lo is not None or hi is not None:
            d["ref_low"], d["ref_high"] = lo, hi
            d["ref_source"] = "report"
        else:
            d["ref_low"], d["ref_high"] = resolve_range(r["slug"], r["ref_low"], r["ref_high"], m_sex, m_age)
            d["ref_source"] = "catalog"
        out.append(d)
    return out


@app.get("/api/members/{member_id}/summary")
def member_summary(member_id: int, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        return _summary_for(conn, member_id)
    finally:
        conn.close()


# ---------------- whole-member AI health analysis ----------------

def _analysis_inputs(conn, member_id: int):
    """Build the full-history prompt body and a hash of the underlying data.

    The hash lets the client tell when a cached analysis has gone stale because
    new results arrived. No member name is included — the model gets age and sex
    only, per the privacy rule.
    """
    member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
    # Same formatter the per-biomarker guide uses, so the two AI features can
    # never describe the same reading in two different shapes.
    lines, by_id = _marker_history_lines(conn, member_id, None, include_category=True)
    if not lines:
        return None, None, None

    age = age_at(member["dob"]) if member and member["dob"] else None
    sex = (member["sex"] if member else None) or "not specified"
    age_str = f"{age} years old" if age is not None else "age not specified"
    
    extra_details = []
    if member and member["medical_info"] and member["medical_info"].strip():
        extra_details.append(f"Relevant Medical Information: {member['medical_info'].strip()}")
    if member and member["medications"] and member["medications"].strip():
        extra_details.append(f"Current Medications: {member['medications'].strip()}")
    extra_str = "\n".join(extra_details) + "\n\n" if extra_details else ""

    # Draw dates with a marker count each. Two markers only describe the same
    # moment in the body if they were drawn from the same blood; comparing a
    # 2021 ferritin against a 2026 haemoglobin is not a finding. Listing which
    # dates carry a full panel tells the model where a cross-marker comparison
    # is actually valid — and which markers are too stale to reason from.
    draw_rows = conn.execute(
        """SELECT substr(taken_at, 1, 10) AS d, COUNT(*) AS n
           FROM results WHERE member_id = ?
           GROUP BY d ORDER BY d""",
        (member_id,),
    ).fetchall()
    draws = ", ".join(f"{r['d']} ({r['n']})" for r in draw_rows)
    draw_str = (
        "Collection dates, with how many markers were drawn on each. Only "
        "markers sharing a date describe the same moment — do not correlate "
        "values drawn years apart:\n" + draws + "\n\n"
    ) if draw_rows else ""

    body = (
        f"Patient: {age_str}, sex {sex}. {len(by_id)} biomarkers tracked.\n"
        f"{extra_str}"
        f"{draw_str}"
        "Complete lab history. For each marker the LATEST reading (the current "
        "state) is marked first, then the full history oldest→newest so you can "
        "read short-term vs long-term trend. Where a marker has moved "
        "substantially across its own reference range without ever crossing a "
        "bound, that movement is marked WITHIN-RANGE DRIFT — it was never "
        "flagged by the lab:\n\n"
        + "\n".join(lines)
    )
    # Reuse the one fingerprint definition so a cached analysis can never look
    # stale merely because two code paths hashed the same rows in a different
    # order.
    h, _ = _results_fingerprint(conn, member_id)
    return body, h, len(by_id)


def _fingerprint_parts(rows) -> list:
    """One string per result row — the values that mean 'the data changed'."""
    return [
        f"{r['test_type_id']}:{r['taken_at']}:{r['value_canonical']}:{r['value_text']}"
        for r in rows
    ]


def _results_fingerprint(conn, member_id: int):
    """(hash, marker_count) for a member's results — the cheap half of
    _analysis_inputs. Staleness only needs to know whether the data changed, so
    this skips building the multi-KB AI prompt string that the full builder
    produces (that was being done on every overview page load just to derive a
    boolean).

    The parts are sorted in Python, NOT by SQL, so the hash depends only on the
    set of rows and never on the order they came back in. That matters twice
    over: `ORDER BY test_type_id, taken_at` is not a total order — this member
    has results sharing a marker and a date but holding different values, so
    tied rows could hash either way — and a previous version ordered by
    category/name instead, which silently changed every hash. Sorting here means
    no index, query plan, or future reordering can ever fake a data change.
    """
    import hashlib

    rows = conn.execute(
        """SELECT test_type_id, taken_at, value_canonical, value_text
           FROM results WHERE member_id = ?""",
        (member_id,),
    ).fetchall()
    member = conn.execute("SELECT medical_info, medications FROM members WHERE id = ?", (member_id,)).fetchone()
    if not rows and not member:
        return None, 0
    
    parts = sorted(_fingerprint_parts(rows)) if rows else []
    med_info = member["medical_info"] or "" if member else ""
    meds = member["medications"] or "" if member else ""
    parts.append(f"med_info:{med_info}")
    parts.append(f"meds:{meds}")
    
    h = hashlib.sha256("|".join(parts).encode()).hexdigest()
    return h, len({r["test_type_id"] for r in rows}) if rows else 0


def _legacy_results_fingerprint(conn, member_id: int):
    """The pre-c4c5d93 hash: same per-row expression, but rows in category/name
    order and unsorted. Recomputing it lets a stored hash from that era be
    recognised as 'same data, old scheme' instead of being reported to the user
    as new results that were never added."""
    import hashlib

    rows = conn.execute(
        """SELECT r.test_type_id, r.taken_at, r.value_canonical, r.value_text
           FROM results r JOIN test_types t ON t.id = r.test_type_id
           WHERE r.member_id = ?
           ORDER BY t.category, t.name, r.taken_at""",
        (member_id,),
    ).fetchall()
    if not rows:
        return None
    return hashlib.sha256("|".join(_fingerprint_parts(rows)).encode()).hexdigest()


def _stored_analysis(conn, member_id: int):
    row = conn.execute(
        "SELECT analysis, results_hash, generated_at FROM member_analyses WHERE member_id = ?",
        (member_id,),
    ).fetchone()
    if not row:
        return None
    try:
        analysis = json.loads(row["analysis"])
    except (ValueError, TypeError):
        return None
    return {"analysis": analysis, "results_hash": row["results_hash"], "generated_at": row["generated_at"]}


@app.get("/api/members/analyses/counts")
def list_analyses_counts(request: Request):
    conn = get_db()
    try:
        vis = _visible(conn, request)
        if not vis:
            return {}
        vis_list = list(vis)
        placeholders = ",".join("?" for _ in vis_list)
        rows = conn.execute(
            f"SELECT member_id, analysis FROM member_analyses WHERE member_id IN ({placeholders})",
            vis_list
        ).fetchall()
        
        out = {}
        for r in rows:
            mid = r["member_id"]
            try:
                data = json.loads(r["analysis"])
                problems = data.get("problem_areas", [])
                urgent = sum(1 for p in problems if p.get("severity") == "urgent")
                monitor = sum(1 for p in problems if p.get("severity") == "monitor")
                minor = sum(1 for p in problems if p.get("severity") == "minor")
                out[str(mid)] = {"urgent": urgent, "monitor": monitor, "minor": minor}
            except Exception:
                out[str(mid)] = {"urgent": 0, "monitor": 0, "minor": 0}
        
        for mid in vis_list:
            if str(mid) not in out:
                out[str(mid)] = {"urgent": 0, "monitor": 0, "minor": 0}
                
        return out
    finally:
        conn.close()


@app.get("/api/members/{member_id}/analysis")
def get_member_analysis(member_id: int, request: Request):
    """Return the cached whole-member analysis, flagged stale if results changed
    since it was generated. Never triggers an AI call on its own."""
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        stored = _stored_analysis(conn, member_id)
        if not stored:
            # Cheap existence check — no need to load or format the full summary.
            _, n_markers = _results_fingerprint(conn, member_id)
            return {"analysis": None, "generated_at": None, "stale": False,
                    "has_data": n_markers > 0, "marker_count": n_markers}
        cur_hash, marker_count = _results_fingerprint(conn, member_id)
        stored_hash = stored["results_hash"]

        # "New results have been added" is a factual claim shown to the user, so
        # only make it when the data really did change. Two cases where the
        # hashes differ but nothing was added:
        #
        #  - the hash was stored under the older category/name-ordered scheme.
        #    If recomputing that scheme reproduces it, the rows are provably
        #    identical; upgrade the stored hash in place so the check is cheap
        #    from then on, and no AI call is spent re-generating.
        #  - the hash predates the column existing at all (NULL). We cannot
        #    tell either way, and asserting a change we cannot show is worse
        #    than staying quiet — Regenerate is always available.
        stale = cur_hash is not None and cur_hash != stored_hash
        if stale and stored_hash:
            if stored_hash == _legacy_results_fingerprint(conn, member_id):
                conn.execute(
                    "UPDATE member_analyses SET results_hash = ? WHERE member_id = ?",
                    (cur_hash, member_id),
                )
                conn.commit()
                stale = False
        elif stale and not stored_hash:
            stale = False

        return {
            "analysis": stored["analysis"],
            "generated_at": stored["generated_at"],
            "stale": stale,
            "has_data": True,
            "marker_count": marker_count,
        }
    finally:
        conn.close()


def _build_member_analysis(conn, member_id: int):
    """Generate the whole-member analysis and cache it. Returns the payload.

    Raises ValueError when there is nothing to analyse, and lets AI errors
    propagate so callers can decide what to do — the endpoint turns them into
    HTTP errors, the background caller swallows them.
    """
    body, results_hash, marker_count = _analysis_inputs(conn, member_id)
    if not body:
        raise ValueError("No results to analyze yet")
    provider, model, key = _ai_config(conn)
    system_prompt = _get_setting(conn, "prompt_health_analysis", ai.HEALTH_ANALYSIS_SYSTEM)
    text = ai.chat(provider, model, key, system_prompt, body)
    analysis = ai._extract_json(text)
    conn.execute(
        """INSERT INTO member_analyses (member_id, analysis, results_hash, generated_at)
           VALUES (?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(member_id) DO UPDATE SET
             analysis = excluded.analysis, results_hash = excluded.results_hash,
             generated_at = excluded.generated_at""",
        (member_id, json.dumps(analysis), results_hash),
    )
    conn.commit()
    row = conn.execute("SELECT generated_at FROM member_analyses WHERE member_id = ?", (member_id,)).fetchone()
    return {"analysis": analysis, "generated_at": row["generated_at"],
            "stale": False, "marker_count": marker_count}


@app.post("/api/members/{member_id}/analysis")
def generate_member_analysis(member_id: int, request: Request):
    """Generate (or regenerate) the whole-member analysis and cache it."""
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        try:
            return _build_member_analysis(conn, member_id)
        except ValueError as e:
            raise HTTPException(400, str(e))
        except ai.AIError as e:
            raise HTTPException(400, str(e))
        except KeyError as e:
            raise HTTPException(400, f"Could not parse AI analysis: {e}")
    finally:
        conn.close()


# ---------------- export ----------------

@app.get("/api/members/{member_id}/export.csv")
def export_member_csv(member_id: int, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, member_id)
        member = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        if not member:
            raise HTTPException(404, "Member not found")
        rows = conn.execute(
            """SELECT r.taken_at, t.name AS test_name, t.category, r.value, r.unit,
                      r.value_canonical, t.canonical_unit, r.ref_low, r.ref_high,
                      r.flag, r.note, d.lab_name, d.filename
               FROM results r
               JOIN test_types t ON t.id = r.test_type_id
               LEFT JOIN documents d ON d.id = r.document_id
               WHERE r.member_id = ?
               ORDER BY t.category, t.name, r.taken_at""",
            (member_id,),
        ).fetchall()
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["date", "test", "category", "value", "unit", "value_canonical",
                    "canonical_unit", "ref_low", "ref_high", "flag", "note", "lab", "source_file"])
        for r in rows:
            w.writerow([r["taken_at"], r["test_name"], r["category"], r["value"], r["unit"],
                        r["value_canonical"], r["canonical_unit"], r["ref_low"], r["ref_high"],
                        r["flag"], r["note"], r["lab_name"], r["filename"]])
        safe = re.sub(r"[^A-Za-z0-9_-]+", "-", member["name"]).strip("-") or "member"
        return Response(
            buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{safe}-lab-results.csv"'},
        )
    finally:
        conn.close()


@app.delete("/api/results/{result_id}")
def delete_result(result_id: int, request: Request):
    conn = get_db()
    try:
        row = conn.execute("SELECT member_id FROM results WHERE id = ?", (result_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Not found")
        _require_member(conn, request, row["member_id"])
        conn.execute("DELETE FROM results WHERE id = ?", (result_id,))
        # Drop the cached analysis so it regenerates, consistent with every other
        # path that mutates results (member/document delete, reassign, commit).
        # The staleness fingerprint would catch this on next view regardless, but
        # this keeps the delete path from being the lone exception.
        conn.execute("DELETE FROM member_analyses WHERE member_id = ?", (row["member_id"],))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ---------------- settings ----------------

class SettingsIn(BaseModel):
    ai_provider: Optional[str] = None
    ai_key_anthropic: Optional[str] = None
    ai_key_openai: Optional[str] = None
    ai_key_gemini: Optional[str] = None
    ai_model_anthropic: Optional[str] = None
    ai_model_openai: Optional[str] = None
    ai_model_gemini: Optional[str] = None
    prompt_extraction_system: Optional[str] = None
    prompt_qa_system: Optional[str] = None
    prompt_biomarker_personalized: Optional[str] = None
    prompt_biomarker_standard: Optional[str] = None
    prompt_health_analysis: Optional[str] = None


@app.get("/api/settings")
def get_settings(request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        out = {r["key"]: r["value"] for r in rows}
        # never leak raw keys; report presence only
        for p in ("anthropic", "openai", "gemini"):
            k = f"ai_key_{p}"
            out[f"has_key_{p}"] = bool(out.pop(k, None))
        
        # Which prompts are genuinely overridden in the database, recorded BEFORE
        # the defaults are filled in — afterwards the two are indistinguishable.
        # This matters more than it looks: a saved prompt permanently shadows the
        # one in code, so improvements shipped in an update silently never reach
        # a prompt someone once edited. The UI surfaces this.
        prompt_keys = ("prompt_extraction_system", "prompt_qa_system",
                       "prompt_biomarker_personalized", "prompt_biomarker_standard",
                       "prompt_health_analysis")
        out["prompts_customised"] = [k for k in prompt_keys if (out.get(k) or "").strip()]

        # default prompts fallback if not configured in settings
        out.setdefault("prompt_extraction_system", ai.EXTRACTION_SYSTEM)
        out.setdefault("prompt_qa_system", ai.QA_SYSTEM)
        out.setdefault("prompt_biomarker_personalized", ai.BIOMARKER_PERSONALIZED_SYSTEM)
        out.setdefault("prompt_biomarker_standard", ai.BIOMARKER_STANDARD_SYSTEM)
        out.setdefault("prompt_health_analysis", ai.HEALTH_ANALYSIS_SYSTEM)
        
        # Add commit SHA
        import os
        commit_sha = os.environ.get("COMMIT_SHA", "")
        if not commit_sha:
            try:
                if os.path.exists("/app/commit_sha.txt"):
                    with open("/app/commit_sha.txt", "r") as f:
                        commit_sha = f.read().strip()
            except Exception:
                pass
        if not commit_sha:
            try:
                import subprocess
                commit_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], stderr=subprocess.DEVNULL).decode("utf-8").strip()
            except Exception:
                pass
        out["commit_sha"] = commit_sha
        
        return out
    finally:
        conn.close()



@app.put("/api/settings")
def put_settings(s: SettingsIn, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        for key, value in s.model_dump().items():
            if value is None:
                continue
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


CATEGORIZATION_SYSTEM_PROMPT = """You are a medical lab data categorization assistant.
You are given a list of test names. For each test name, choose the single most appropriate category from the following allowed list:
- Heavy Metals
- Urine
- Heart
- Liver
- Kidney
- Thyroid
- Metabolic
- Iron
- Bone Health
- Minerals
- Vitamins
- Hormones
- Inflammation
- Blood
- Other

Return ONLY a valid JSON object matching this schema:
{
  "suggestions": [
    {
      "test_name": "string",
      "category": "string (one of the allowed category values above)"
    }
  ]
}
Do not include any prose or markdown fences outside the JSON object."""


class BatchCategorizeReq(BaseModel):
    test_names: list[str]


class CategoryOverrideReq(BaseModel):
    test_type_id: int
    category: str


@app.get("/api/settings/defaults")
def get_settings_defaults(request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        return {
            "prompt_extraction_system": ai.EXTRACTION_SYSTEM,
            "prompt_qa_system": ai.QA_SYSTEM,
            "prompt_biomarker_personalized": ai.BIOMARKER_PERSONALIZED_SYSTEM,
            "prompt_biomarker_standard": ai.BIOMARKER_STANDARD_SYSTEM,
            "prompt_health_analysis": ai.HEALTH_ANALYSIS_SYSTEM
        }
    finally:
        conn.close()


@app.post("/api/test-types/batch-categorize")
def batch_categorize_tests(req: BatchCategorizeReq, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        if not req.test_names:
            return {"suggestions": []}
            
        provider, model, key = _ai_config(conn)
        prompt = f"Categorize these tests:\n" + "\n".join(f"- {name}" for name in req.test_names)
        
        try:
            import json
            text = ai.chat(provider, model, key, CATEGORIZATION_SYSTEM_PROMPT, prompt).strip()
            if text.startswith("```"):
                lines = text.split("\n")
                if lines[0].startswith("```json"):
                    text = "\n".join(lines[1:-1])
                elif lines[0].startswith("```"):
                    text = "\n".join(lines[1:-1])
            parsed = json.loads(text)
            return parsed
        except Exception as e:
            raise HTTPException(400, f"AI categorization failed: {str(e)}")
    finally:
        conn.close()


@app.post("/api/test-types/override-category")
def override_test_type_category(req: CategoryOverrideReq, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        conn.execute(
            "UPDATE test_types SET category = ?, category_override = ? WHERE id = ?",
            (req.category, req.category, req.test_type_id)
        )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@app.get("/api/categories")
def list_categories():
    """The canonical panel list, for the manual-categorization dropdown. Static
    label names, no member data — safe to read without unlock."""
    return {"categories": CATEGORIES}


# ---------------- AI Q&A ----------------

class AskReq(BaseModel):
    member_id: int
    test_type_ids: Optional[list[int]] = None
    question: str
    provider: Optional[str] = None
    model: Optional[str] = None


@app.post("/api/ask")
def ask(req: AskReq, request: Request):
    conn = get_db()
    try:
        _require_member(conn, request, req.member_id)
        member = conn.execute("SELECT * FROM members WHERE id = ?", (req.member_id,)).fetchone()
        if not member:
            raise HTTPException(404, "Member not found")
        age = age_at(member["dob"])
        who = ["Patient"]
        if age is not None:
            who.append(f"{age}y")
        if member["sex"]:
            who.append(str(member["sex"]))
        lines = [" · ".join(who)]
        
        extra_info = []
        if member["medical_info"] and member["medical_info"].strip():
            extra_info.append(f"Medical Info: {member['medical_info'].strip()}")
        if member["medications"] and member["medications"].strip():
            extra_info.append(f"Medications: {member['medications'].strip()}")
        if extra_info:
            lines.append(" · ".join(extra_info))

        # Determine cutoff date for 1-year context window
        one_year_ago = (date.today() - timedelta(days=365)).isoformat()
        recent_count = conn.execute(
            "SELECT COUNT(*) FROM results WHERE member_id = ? AND taken_at >= ?",
            (req.member_id, one_year_ago)
        ).fetchone()[0]

        if recent_count > 0:
            cutoff_date = one_year_ago
        else:
            max_date_row = conn.execute("SELECT MAX(taken_at) FROM results WHERE member_id = ?", (req.member_id,)).fetchone()
            max_date_str = max_date_row[0] if max_date_row and max_date_row[0] else None
            if max_date_str:
                try:
                    max_d = date.fromisoformat(max_date_str[:10])
                    cutoff_date = (max_d - timedelta(days=365)).isoformat()
                except Exception:
                    cutoff_date = "1970-01-01"
            else:
                cutoff_date = "1970-01-01"

        if req.test_type_ids and len(req.test_type_ids) > 0:
            placeholders = ",".join("?" * len(req.test_type_ids))
            tt_rows = conn.execute(
                f"SELECT * FROM test_types WHERE id IN ({placeholders}) ORDER BY category, name",
                req.test_type_ids
            ).fetchall()
            filter_cutoff = "1970-01-01"
        else:
            tt_rows = conn.execute(
                """SELECT DISTINCT tt.* FROM test_types tt
                   JOIN results r ON r.test_type_id = tt.id
                   WHERE r.member_id = ? AND r.taken_at >= ?
                   ORDER BY tt.category, tt.name""",
                (req.member_id, cutoff_date)
            ).fetchall()
            filter_cutoff = cutoff_date

        for tt in tt_rows:
            rows = conn.execute(
                """SELECT taken_at, value, unit, value_canonical, value_text, flag FROM results
                   WHERE member_id = ? AND test_type_id = ? AND taken_at >= ? ORDER BY taken_at""",
                (req.member_id, tt["id"], filter_cutoff),
            ).fetchall()
            if not rows:
                continue
            ref = []
            if tt["ref_low"] is not None:
                ref.append(f"low {tt['ref_low']}")
            if tt["ref_high"] is not None:
                ref.append(f"high {tt['ref_high']}")
            lines.append(f"\n## {tt['name']} (canonical unit {tt['canonical_unit']}; reference {', '.join(ref) or 'n/a'})")
            for r in rows:
                if r['value_canonical'] is not None:
                    orig = f"{r['value']} {r['unit']}"
                    canon = f"{round(r['value_canonical'], 3)} {tt['canonical_unit']}"
                    flag = f" [{r['flag']}]" if r["flag"] else ""
                    extra = f" (reported as {orig})" if orig.replace(" ", "") != canon.replace(" ", "") else ""
                    lines.append(f"- {r['taken_at']}: {canon}{flag}{extra}")
                else:
                    flag = f" [{r['flag']}]" if r["flag"] else ""
                    lines.append(f"- {r['taken_at']}: {r['value_text'] or r['value']}{flag}")
        history = "\n".join(lines)
        prompt = f"Historical lab data:\n{history}\n\nQuestion: {req.question}"
        provider, model, key = _ai_config(conn, req.provider, req.model)
        qa_sys = _get_setting(conn, "prompt_qa_system", ai.QA_SYSTEM)
        try:
            answer = ai.chat(provider, model, key, qa_sys, prompt)
        except ai.AIError as e:
            raise HTTPException(400, str(e))
            
        # Log to qa_logs
        try:
            conn.execute(
                "INSERT INTO qa_logs (member_id, question, context, answer, provider, model) VALUES (?, ?, ?, ?, ?, ?)",
                (req.member_id, req.question, history, answer, provider, model)
            )
            conn.commit()
        except Exception as log_err:
            print("Failed to log QA:", log_err)
            
        return {"answer": answer, "provider": provider, "model": model, "context": history}
    finally:
        conn.close()


class AddCaseReq(BaseModel):
    name: str
    task_type: str
    input_id: Optional[int] = None
    input_text: Optional[str] = None
    ground_truth: str


class StartRunReq(BaseModel):
    baseline_provider: str
    baseline_model: str
    candidate_provider: str
    candidate_model: str


# --- Evaluation endpoints ---

@app.get("/api/eval/cases/history")
def get_eval_history(request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        # Fetch documents
        docs_rows = conn.execute(
            "SELECT id, filename, mime, report_date, extraction FROM documents ORDER BY created_at DESC"
        ).fetchall()
        docs = []
        for r in docs_rows:
            docs.append({
                "id": r["id"],
                "filename": r["filename"],
                "mime": r["mime"],
                "report_date": r["report_date"],
                "has_extraction": bool(r["extraction"])
            })
            
        # Fetch Q&A logs
        qa_rows = conn.execute(
            """SELECT q.id, m.name as member_name, q.question, q.context, q.answer, q.created_at
               FROM qa_logs q JOIN members m ON q.member_id = m.id
               ORDER BY q.created_at DESC"""
        ).fetchall()
        qas = []
        for r in qa_rows:
            qas.append({
                "id": r["id"],
                "member_name": r["member_name"],
                "question": r["question"],
                "context": r["context"][:200] + "..." if len(r["context"]) > 200 else r["context"],
                "answer": r["answer"][:100] + "..." if len(r["answer"]) > 100 else r["answer"],
                "created_at": r["created_at"]
            })
            
        return {"documents": docs, "qas": qas}
    finally:
        conn.close()


@app.get("/api/eval/cases")
def list_eval_cases(request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        rows = conn.execute("SELECT * FROM eval_cases ORDER BY created_at DESC").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@app.post("/api/eval/cases")
def add_eval_case(req: AddCaseReq, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        
        # Auto-resolving extraction document ground truth
        if req.task_type == "extraction" and req.input_id and not req.ground_truth:
            doc = conn.execute("SELECT * FROM documents WHERE id = ?", (req.input_id,)).fetchone()
            if not doc:
                raise HTTPException(404, "Document not found")
                
            results = conn.execute(
                """SELECT r.*, tt.name as test_name FROM results r
                   JOIN test_types tt ON r.test_type_id = tt.id
                   WHERE r.document_id = ?""",
                (req.input_id,)
            ).fetchall()
            
            res_list = []
            for r in results:
                res_list.append({
                    "test_name": r["test_name"],
                    "value": r["value"],
                    "value_text": r["value_text"],
                    "unit": r["unit"],
                    "qualifier": r["qualifier"],
                    "ref_low": r["ref_low"],
                    "ref_high": r["ref_high"]
                })
                
            # If there are no committed results, check if raw items exist, or fallback to raw extraction JSON
            if not res_list:
                # Let's try raw document_items
                items = conn.execute("SELECT * FROM document_items WHERE document_id = ?", (req.input_id,)).fetchall()
                for item in items:
                    res_list.append({
                        "test_name": item["raw_name"],
                        "value": item["raw_value"],
                        "value_text": item["raw_value_text"],
                        "unit": item["raw_unit"],
                        "qualifier": item["raw_qualifier"],
                        "ref_low": item["raw_ref_low"],
                        "ref_high": item["raw_ref_high"]
                    })
                    
            if not res_list and doc["extraction"]:
                try:
                    res_list = json.loads(doc["extraction"]).get("results", [])
                except Exception:
                    pass
                    
            gt_data = {
                "report_date": doc["report_date"],
                "lab_name": doc["lab_name"],
                "results": res_list
            }
            req.ground_truth = json.dumps(gt_data)
            
        # Auto-resolving Q&A log details
        if req.task_type == "qa" and req.input_id and not req.input_text:
            log = conn.execute("SELECT * FROM qa_logs WHERE id = ?", (req.input_id,)).fetchone()
            if not log:
                raise HTTPException(404, "Q&A log not found")
            req.input_text = json.dumps({
                "question": log["question"],
                "context": log["context"]
            })
            if not req.ground_truth:
                req.ground_truth = log["answer"]
                
        conn.execute(
            """INSERT INTO eval_cases (name, task_type, input_id, input_text, ground_truth)
               VALUES (?, ?, ?, ?, ?)""",
            (req.name, req.task_type, req.input_id, req.input_text, req.ground_truth)
        )
        conn.commit()
        return {"status": "success"}
    finally:
        conn.close()


@app.delete("/api/eval/cases/{case_id}")
def delete_eval_case(case_id: int, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        conn.execute("DELETE FROM eval_cases WHERE id = ?", (case_id,))
        conn.commit()
        return {"status": "success"}
    finally:
        conn.close()


@app.get("/api/eval/runs")
def list_eval_runs(request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        rows = conn.execute("SELECT * FROM eval_runs ORDER BY created_at DESC LIMIT 50").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@app.post("/api/eval/runs")
def start_eval_run(req: StartRunReq, request: Request, bg_tasks: BackgroundTasks):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        
        # Verify there are test cases
        n_cases = conn.execute("SELECT COUNT(*) FROM eval_cases").fetchone()[0]
        if n_cases == 0:
            raise HTTPException(400, "No test cases configured. Please add some test cases first.")
            
        cur = conn.execute(
            """INSERT INTO eval_runs (baseline_provider, baseline_model, candidate_provider, candidate_model, status)
               VALUES (?, ?, ?, ?, 'running')""",
            (req.baseline_provider, req.baseline_model, req.candidate_provider, req.candidate_model)
        )
        run_id = cur.lastrowid
        conn.commit()
        
        from .eval import run_evaluation_task
        bg_tasks.add_task(run_evaluation_task, run_id)
        
        return {"run_id": run_id, "status": "running"}
    finally:
        conn.close()


@app.get("/api/eval/runs/{run_id}")
def get_eval_run_details(run_id: int, request: Request):
    conn = get_db()
    try:
        _require_unlocked(conn, request)
        run = conn.execute("SELECT * FROM eval_runs WHERE id = ?", (run_id,)).fetchone()
        if not run:
            raise HTTPException(404, "Run not found")
            
        results_rows = conn.execute(
            """SELECT err.*, ec.name as case_name, ec.task_type, ec.ground_truth
               FROM eval_run_results err JOIN eval_cases ec ON err.case_id = ec.id
               WHERE err.run_id = ?""",
            (run_id,)
        ).fetchall()
        
        results = [dict(r) for r in results_rows]
        
        # Compute aggregate metrics
        total_cases = len(results)
        completed_cases = sum(1 for r in results if not r["baseline_error"] and not r["candidate_error"])
        
        b_avg_score = 0.0
        c_avg_score = 0.0
        b_total_tokens = 0
        c_total_tokens = 0
        b_avg_latency = 0.0
        c_avg_latency = 0.0
        
        scored_cases = 0
        for r in results:
            if r["baseline_score"] is not None and r["candidate_score"] is not None and not r["baseline_error"] and not r["candidate_error"]:
                b_avg_score += r["baseline_score"]
                c_avg_score += r["candidate_score"]
                scored_cases += 1
                
            b_total_tokens += (r["baseline_tokens_in"] or 0) + (r["baseline_tokens_out"] or 0)
            c_total_tokens += (r["candidate_tokens_in"] or 0) + (r["candidate_tokens_out"] or 0)
            b_avg_latency += r["baseline_latency_ms"] or 0
            c_avg_latency += r["candidate_latency_ms"] or 0
            
        if scored_cases > 0:
            b_avg_score /= scored_cases
            c_avg_score /= scored_cases
        if total_cases > 0:
            b_avg_latency /= total_cases
            c_avg_latency /= total_cases
            
        summary = {
            "total_cases": total_cases,
            "completed_cases": completed_cases,
            "baseline_avg_score": round(b_avg_score, 2),
            "candidate_avg_score": round(c_avg_score, 2),
            "baseline_total_tokens": b_total_tokens,
            "candidate_total_tokens": c_total_tokens,
            "baseline_avg_latency_ms": int(b_avg_latency),
            "candidate_avg_latency_ms": int(c_avg_latency)
        }
        
        return {"run": dict(run), "summary": summary, "results": results}
    finally:
        conn.close()


# ---------------- static frontend ----------------

_FRONTEND = Path(__file__).parent.parent / "static"
if _FRONTEND.exists():
    app.mount("/", StaticFiles(directory=_FRONTEND, html=True), name="static")
