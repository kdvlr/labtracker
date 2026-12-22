"""Match an extracted test name to a known test_type by name/alias.

Matching is deliberately conservative: a wrong auto-merge silently corrupts a
series (e.g. "NON-HDL CHOLESTEROL" landing in the "HDL Cholesterol" chart), which
is far worse than tracking an unrecognised test on its own. So we only merge when
we are confident, and anything ambiguous falls through to "track as new".
"""
import re
from typing import Optional

from .reference import categorize
from .units import (
    ABSOLUTE_CELL_UNITS,
    HPF_UNITS,
    LPF_UNITS,
    THOUSANDS_UNITS,
    _normalize as _norm_unit,
    to_canonical,
)

# Method / specimen modifiers that don't change *what* is measured — dropped
# before comparing, so "HDL CHOLESTEROL - DIRECT" still matches "HDL Cholesterol"
# and "calc globulin" still matches "Globulin". ("direct" is preserved when
# paired with "bilirubin", where Direct vs Indirect vs Total are distinct tests.)
_STOP = {
    "s", "se", "sr", "serum", "plasma", "blood", "whole",
    "level", "levels", "test", "direct", "measured",
    "calc", "calculated", "estimated", "estim", "est",
    "fasting", "quantitative", "quant", "assay",
    "count", "counts",
}

# Tokens that mark a *derived / composite / negated / different-compartment*
# analyte. Their presence means the row is a distinct test that must never be
# folded into a single-analyte catalog type via fuzzy subset containment —
# both sides must carry the same qualifying tokens.
_DISQUALIFY = {
    "non", "ratio", "index", "vldl", "nucleated",
    "urine", "urinary", "morphology", "smear",
    "dihydroxy", "calcitriol",
}

_PERCENT = {"percent", "percentage", "pct"}
_ABSOLUTE = {"absolute", "abs"}

# Common clinical abbreviations, British/US spellings, and plural stems folded
# during tokenization so "calc LDL chol", "BUN/crea", "alb/glob", "egfrnew",
# and "immature granulocytes %" align deterministically with catalog entries.
_TOKEN_FOLD = {
    "chol": "cholesterol",
    "cholesterols": "cholesterol",
    "crea": "creatinine",
    "creat": "creatinine",
    "alb": "albumin",
    "albumins": "albumin",
    "glob": "globulin",
    "globulins": "globulin",
    "trig": "triglyceride",
    "triglycerides": "triglyceride",
    "hdlc": "hdl",
    "ldlc": "ldl",
    "vldlc": "vldl",
    "rbcs": "rbc",
    "wbcs": "wbc",
    "nrbcs": "nrbc",
    "platelets": "platelet",
    "granulocytes": "granulocyte",
    "neutrophils": "neutrophil",
    "lymphocytes": "lymphocyte",
    "monocytes": "monocyte",
    "eosinophils": "eosinophil",
    "basophils": "basophil",
    "reticulocytes": "reticulocyte",
    "cells": "cell",
    "leukocytes": "leukocyte",
    "leucocytes": "leukocyte",
    "leucocyte": "leukocyte",
    "casts": "cast",
    "crystals": "crystal",
    "ketones": "ketone",
    "nitrites": "nitrite",
    "vitamins": "vitamin",
    "folates": "folate",
    "phosphorous": "phosphorus",
    "haemoglobin": "hemoglobin",
    "heamoglobin": "hemoglobin",
    "hemo": "hemoglobin",
    "haemo": "hemoglobin",
    "heamo": "hemoglobin",
    "haematocrit": "hematocrit",
    "corp": "corpuscular",
    "conc": "concentration",
    "uri": "urine",
    "urinary": "urine",
    "oestradiol": "estradiol",
    "oestrogen": "estrogen",
    "egfrnew": "egfr",
}

_COUNT_UNITS = THOUSANDS_UNITS | ABSOLUTE_CELL_UNITS
_URINE_FIELD_UNITS = HPF_UNITS | LPF_UNITS

# Strip "w/reflex to ...", "with reflex to ...", "reflex to ..." suffixes so
# "TSH reflex to free T4" and "TSH W/REFLEX TO FT4" match "TSH" rather than
# colliding with "Free T4" via subset containment.
_REFLEX_RE = re.compile(
    r"\s*(?:\(\s*)?\b(?:w\s*/\s*|with\s+)?reflex(?:\s+to\b.*)?$",
    re.IGNORECASE,
)
_LIPID_C_RE = re.compile(r"\b(hdl|ldl|vldl)\s*-\s*c\b", re.IGNORECASE)
_AG_SLASH_RE = re.compile(r"\ba\s*/\s*g\b", re.IGNORECASE)


def _strip_reflex(s: str) -> str:
    return _REFLEX_RE.sub("", s or "").strip()


def _preclean(s: str) -> str:
    s = _strip_reflex(s).lower()
    s = _LIPID_C_RE.sub(r"\1", s)
    s = _AG_SLASH_RE.sub("albumin / globulin", s)
    s = s.replace("%", " percent ").replace("#", " absolute ")
    return s


def _fold_token(t: str) -> str:
    if t in _PERCENT:
        return "percent"
    if t in _ABSOLUTE:
        return "absolute"
    return _TOKEN_FOLD.get(t, t)


def _tokens(s: str) -> list:
    s = _preclean(s)
    return [_fold_token(t) for t in re.split(r"[^a-z0-9]+", s) if t]


def _norm(s: str) -> str:
    return "".join(_tokens(s))


def _sig_from_tokens(toks: list) -> set:
    keep_direct = "bilirubin" in toks
    out = set()
    for t in toks:
        if t == "direct" and keep_direct:
            out.add(t)
        elif t not in _STOP:
            out.add(t)
    return out


def _sig(s: str) -> set:
    return _sig_from_tokens(_tokens(s))


def _has_slash(s: str) -> bool:
    return "/" in _preclean(s)


def _slash_parts_sig(s: str) -> list:
    """Ordered per-side significant token sets around '/', preserving numerator
    vs denominator direction so 'LDL/HDL' never matches 'HDL/LDL'."""
    cleaned = _preclean(s)
    parts = cleaned.split("/")
    out = []
    for p in parts:
        toks = [_fold_token(t) for t in re.split(r"[^a-z0-9]+", p) if t]
        psig = _sig_from_tokens(toks) - {"ratio", "risk"}
        # Normalize "TC" -> {"cholesterol"} and "LDL Cholesterol" -> {"ldl"} on
        # ratio sides so "TC/HDL", "CHOL/HDLC", and "Total Cholesterol/HDL" unify
        # without ever swapping numerator and denominator.
        if psig == {"tc"} or psig == {"total", "cholesterol"}:
            psig = {"cholesterol"}
        elif "cholesterol" in psig and (psig & {"hdl", "ldl", "vldl"}):
            psig = psig - {"cholesterol"}
        out.append(psig)
    return out


def _tt_category(tt: dict) -> str:
    cat = tt.get("category")
    if cat:
        return str(cat).strip()
    return categorize(tt.get("name") or "")


def _incompatible(tt: dict, is_qualitative: bool) -> bool:
    """True when a qualitative row cannot be this (numeric) catalog test.

    Blood/serum numeric tests (e.g. Fasting Glucose in mg/dL, Blood WBC in
    10^3/uL) reject qualitative text ("NEGATIVE", "0-5") so dipstick/microscopy
    strings never corrupt numeric blood trend lines. Urine-category tests allow
    both numeric and qualitative/range readings ("NEGATIVE", "Nil", "0-5").
    """
    if not is_qualitative:
        return False
    if _tt_category(tt).lower() == "urine":
        return False
    return bool((tt.get("canonical_unit") or "").strip())


def _parity_ok(
    in_has_pct: bool,
    in_has_abs: bool,
    in_unit_is_count: bool,
    tt: dict,
    cand_toks: list,
) -> bool:
    """Enforce % vs #/Absolute parity across name tokens and canonical units."""
    tt_cu = _norm_unit(tt.get("canonical_unit") or "")
    cand_has_pct = ("percent" in cand_toks) or (tt_cu == "%")
    cand_has_abs = ("absolute" in cand_toks) or (tt_cu in _COUNT_UNITS)

    if in_has_pct and cand_has_abs:
        return False
    if in_has_abs and cand_has_pct:
        return False
    if in_unit_is_count and cand_has_pct:
        return False
    return True


def _unit_compat_score(tt: dict, raw_unit: str, is_qualitative: bool) -> int:
    """1 if raw_unit converts cleanly to tt's canonical_unit, 0 otherwise."""
    if is_qualitative or not (raw_unit or "").strip():
        return 0
    cu = tt.get("canonical_unit") or ""
    conv = tt.get("conversions") or {}
    return 1 if to_canonical(1.0, raw_unit, cu, conv) is not None else 0


def _match_core(
    cleaned_name: str,
    test_types: list,
    *,
    is_qualitative: bool,
    raw_unit: str,
    is_urine_ctx: bool,
    extra_token: Optional[str] = None,
) -> Optional[dict]:
    in_toks = _tokens(cleaned_name)
    if extra_token and extra_token not in in_toks:
        in_toks = [*in_toks, extra_token]
    if not in_toks:
        return None

    norm_unit = _norm_unit(raw_unit)
    in_has_pct = ("percent" in in_toks) or (norm_unit == "%")
    in_has_abs = "absolute" in in_toks
    in_unit_is_count = norm_unit in _COUNT_UNITS

    # When unit is "%" and name omits "%" (e.g. "immature granulocytes" with
    # unit="%"), fold "percent" into effective tokens so %-suffixed catalog
    # entries match deterministically while still allowing non-suffixed "%"
    # tests like Hematocrit or HbA1c to match via raw_in_toks.
    in_tok_variants = [in_toks]
    if norm_unit == "%" and "percent" not in in_toks:
        in_tok_variants.append([*in_toks, "percent"])

    in_slash = _has_slash(cleaned_name)
    in_slash_parts = _slash_parts_sig(cleaned_name) if in_slash else None

    def rank_key(tt: dict, extra: tuple = ()) -> tuple:
        u_ok = _unit_compat_score(tt, raw_unit, is_qualitative)
        has_cu = 1 if (not is_qualitative and norm_unit and (tt.get("canonical_unit") or "").strip()) else 0
        is_u = _tt_category(tt).lower() == "urine"
        ctx_ok = 1 if (is_u == is_urine_ctx) else 0
        return (*extra, u_ok, has_cu, ctx_ok)

    # 1) Tier 1: exact normalized token sequence on name or alias
    tier1_hits = []
    targets = {"".join(v) for v in in_tok_variants}
    for t in test_types:
        if _incompatible(t, is_qualitative):
            continue
        for c in [t["name"], *t.get("aliases", [])]:
            ctoks = _tokens(c)
            if not ctoks:
                continue
            if "".join(ctoks) in targets and _parity_ok(
                in_has_pct, in_has_abs, in_unit_is_count, t, ctoks
            ):
                if in_slash == _has_slash(c):
                    tier1_hits.append((rank_key(t), t))
                    break
    if tier1_hits:
        tier1_hits.sort(key=lambda pair: pair[0], reverse=True)
        return tier1_hits[0][1]

    # 2) Tier 2: post-stopword exact token-set equality (len >= 1), respecting
    #    '/' direction, _DISQUALIFY parity, and %/absolute parity.
    tier2_hits = []
    sig_variants = [_sig_from_tokens(v) for v in in_tok_variants]
    sig_variants = [sv for sv in sig_variants if sv]
    if not sig_variants:
        return None

    for t in test_types:
        if _incompatible(t, is_qualitative):
            continue
        for c in [t["name"], *t.get("aliases", [])]:
            ctoks = _tokens(c)
            if not ctoks or not _parity_ok(in_has_pct, in_has_abs, in_unit_is_count, t, ctoks):
                continue
            c_slash = _has_slash(c)
            if in_slash != c_slash:
                continue
            if in_slash:
                c_parts = _slash_parts_sig(c)
                if (
                    len(in_slash_parts) == len(c_parts) >= 2
                    and all(p for p in in_slash_parts)
                    and in_slash_parts == c_parts
                ):
                    tier2_hits.append((rank_key(t), t))
                    break
            else:
                csig = _sig_from_tokens(ctoks)
                if not csig:
                    continue
                for sv in sig_variants:
                    if sv == csig and (sv & _DISQUALIFY) == (csig & _DISQUALIFY):
                        tier2_hits.append((rank_key(t), t))
                        break
                else:
                    continue
                break
    if tier2_hits:
        tier2_hits.sort(key=lambda pair: pair[0], reverse=True)
        return tier2_hits[0][1]

    # 3) Tier 3: fuzzy token-subset containment among simple (non-derived) names.
    #    Symmetric '/' and _DISQUALIFY guard: neither input nor candidate may
    #    carry '/' or any disqualifying modifier token. Requires >= 2 aligned
    #    significant tokens and breaks ties by unit compatibility, panel context,
    #    and smallest candidate token count.
    if in_slash or any(tok in _DISQUALIFY for tok in in_toks):
        return None

    tier3_hits = []
    for t in test_types:
        if _incompatible(t, is_qualitative):
            continue
        for c in [t["name"], *t.get("aliases", [])]:
            if _has_slash(c):
                continue
            ctoks = _tokens(c)
            if not ctoks or any(tok in _DISQUALIFY for tok in ctoks):
                continue
            if not _parity_ok(in_has_pct, in_has_abs, in_unit_is_count, t, ctoks):
                continue
            csig = _sig_from_tokens(ctoks)
            if not csig:
                continue
            for sv in sig_variants:
                if sv <= csig or csig <= sv:
                    overlap = len(sv & csig)
                    smaller = min(len(sv), len(csig))
                    if overlap == smaller and overlap >= 2:
                        score = rank_key(
                            t,
                            extra=(overlap, -len(csig), -abs(len(csig) - len(sv))),
                        )
                        tier3_hits.append((score, t))
    if tier3_hits:
        tier3_hits.sort(key=lambda pair: pair[0], reverse=True)
        return tier3_hits[0][1]

    return None


def match_test_type(
    name: str,
    test_types: list,
    is_qualitative: bool = False,
    *,
    raw_unit: str = "",
    raw_ref_low: Optional[float] = None,
    raw_ref_high: Optional[float] = None,
    panel_context: Optional[str] = None,
) -> Optional[dict]:
    """Match `name` against `test_types` (dicts with keys name, slug, aliases).

    Maintains 100% backward compatibility with 2-positional + `is_qualitative`
    callers while accepting optional `raw_unit`, `raw_ref_low`, `raw_ref_high`,
    and `panel_context` (e.g. `"urine"`) for unit/specimen disambiguation.
    """
    cleaned = _strip_reflex(name)
    if not _norm(cleaned):
        return None

    norm_unit = _norm_unit(raw_unit)
    is_urine_ctx = (
        str(panel_context or "").strip().lower() == "urine"
        or norm_unit in _URINE_FIELD_UNITS
    )

    # Inside a urinalysis panel (or when unit is cells/HPF or casts/LPF), route
    # generic analyte labels ("glucose", "protein", "white blood cells",
    # "red blood cells", "epithelial cells", "bilirubin", "ketones", "blood")
    # to Urine-category catalog tests first.
    if is_urine_ctx:
        urine_types = [t for t in test_types if _tt_category(t).lower() == "urine"]
        if urine_types:
            in_toks = _tokens(cleaned)
            if "urine" not in in_toks and "urinary" not in in_toks:
                for prefix in ("urine ", "urinary "):
                    hit = _match_core(
                        prefix + cleaned,
                        urine_types,
                        is_qualitative=is_qualitative,
                        raw_unit=raw_unit,
                        is_urine_ctx=True,
                    )
                    if hit is not None:
                        return hit
            hit = _match_core(
                cleaned,
                urine_types,
                is_qualitative=is_qualitative,
                raw_unit=raw_unit,
                is_urine_ctx=True,
            )
            if hit is not None:
                return hit

    hit = _match_core(
        cleaned,
        test_types,
        is_qualitative=is_qualitative,
        raw_unit=raw_unit,
        is_urine_ctx=is_urine_ctx,
    )
    if hit is not None:
        return hit

    # Secondary count-unit disambiguation: if a differential/NRBC row omits
    # "abs"/"#" in its label (e.g. "Nucleated Red Blood Cells" or "Neutrophils")
    # but carries an explicit cell-count unit ("10^3/uL", "K/uL", "X 10³ / µL"),
    # retry with "absolute" token so it resolves to the absolute count series.
    if norm_unit in _COUNT_UNITS:
        in_toks = _tokens(cleaned)
        if "absolute" not in in_toks and "percent" not in in_toks:
            return _match_core(
                cleaned,
                test_types,
                is_qualitative=is_qualitative,
                raw_unit=raw_unit,
                is_urine_ctx=is_urine_ctx,
                extra_token="absolute",
            )

    return None
