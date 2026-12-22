"""Categorization, sex/age reference ranges, and multi-zone bands for biomarkers.

`categorize` maps a test name to a panel/category by keyword. `ZONES` holds
ordered interpretation bands (in canonical units) for well-known markers that
have more than a simple in/out range — e.g. HbA1c's normal / pre-diabetic /
diabetic. Each zone: {"to": upper_bound_or_null, "c": "green|amber|red", "label"}.
Zones are ascending; the last has "to": null meaning +infinity.
"""
import re

# Infectious / non-panel assay phrases that contain metal/chemistry words (e.g.
# "QuantiFERON-TB Gold Plus") and must resolve to "Other" rather than misfiring
# on "gold".
_OTHER_OVERRIDES = re.compile(
    r"(?<![a-z0-9])(?:quantiferon|tb\s+gold)(?![a-z0-9])",
    re.IGNORECASE,
)

# First keyword hit wins — order matters (specific panels before generic ones).
# Each keyword is matched on alphanumeric word boundaries (`(?<![a-z0-9])...(?![a-z0-9])`),
# so short tokens like "tin", "gold", "ast", "alt", "lh" never match inside
# unrelated words ("creatinine", "ferritin", "fasting", "cystatin", "biotin",
# "nicotinic", "casts", "yeast"). Vitamins precedes Heavy Metals and Bone Health
# so "Vitamin B6 / Pyridoxal-5-Phosphate", "Biotin", and "Nicotinic Acid" always
# classify under Vitamins.
_RAW_RULES = [
    ("Vitamins", [
        r"vitamins?", r"folates?", r"folic", r"cobalamin", r"cyanocobalamin",
        r"methylcobalamin", r"b-?12", r"b-?1", r"b-?2", r"b-?3", r"b-?5",
        r"b-?6", r"b-?7", r"b-?9", r"25[\s-]oh", r"25[\s-]hydroxy(?:vitamin)?",
        r"1,25[\s-]dihydroxy", r"cholecalciferol", r"ergocalciferol",
        r"calcitriol", r"thiamine?", r"riboflavin", r"niacin", r"nicotinic",
        r"pantothenic", r"pyridoxal", r"pyridoxine", r"biotin", r"retinol",
        r"tocopherols?", r"alpha-tocopherol", r"ascorbic\s+acid",
        r"phylloquinone", r"menaquinone",
    ]),
    ("Heavy Metals", [
        r"lead", r"mercury", r"arsenic", r"cadmium", r"chromium", r"cobalt",
        r"nickel", r"aluminium", r"aluminum", r"manganese", r"selenium",
        r"zinc", r"copper", r"antimony", r"barium", r"bismuth", r"caesium",
        r"cesium", r"thallium", r"uranium", r"strontium", r"molybdenum",
        r"silver", r"vanadium", r"beryllium", r"tin", r"gadolinium", r"gold",
        r"platinum", r"tungsten", r"boron",
    ]),
    ("Urine", [
        r"urine", r"urinary", r"uri(?=\s*\.)", r"urinalysis", r"urobilinogen", r"epithelial",
        r"pus\s+cells?", r"specific\s+gravity", r"sp\.\s*gravity",
        r"microalbumin(?:uria)?", r"albumin\s*/\s*creatinine", r"uacr",
        r"leukocyte\s+esterase", r"leucocyte\s+esterase", r"nitrites?",
        r"casts?", r"hyaline", r"crystals?", r"yeasts?", r"squamous",
    ]),
    ("Heart", [
        r"cholesterols?", r"chol", r"hdl(?:-c|c)?", r"ldl(?:-c|c)?",
        r"vldl(?:-c|c)?", r"triglycerides?", r"trig", r"lipoproteins?",
        r"lp\s*\(a\)", r"lpa", r"apolipoproteins?", r"apo[\s-]*b",
        r"apo[\s-]*a-?1?", r"apob", r"apoa1?", r"homocysteine", r"troponins?",
        r"non[\s-]hdl", r"tc\s*/\s*hdl", r"trig\s*/\s*hdl", r"tg\s*/\s*hdl",
        r"nt-probnp", r"bnp", r"ck-mb", r"cardiac\s+risk",
    ]),
    ("Liver", [
        r"alt", r"sgpt", r"ast", r"sgot", r"ggt", r"ggtp",
        r"gamma[\s-]glutamyl", r"gamma-gt", r"bilirubins?",
        r"alkaline\s+phosphatase", r"alk\.?\s+phos(?:phatase)?", r"alp",
        r"albumins?", r"globulins?", r"total\s+protein",
        r"protein[\s,\-]+total", r"a\s*/\s*g\s*ratio",
        r"alb(?:umin)?\s*/\s*glob(?:ulin)?", r"alanine", r"aspartate",
        r"transaminases?", r"aminotransferases?", r"ldh",
        r"lactate\s+dehydrogenase", r"de\s+ritis",
    ]),
    ("Kidney", [
        r"creatinine", r"creat", r"urea", r"bun", r"egfr", r"egfrnew",
        r"glomerular", r"uric\s+acid", r"urate", r"cystatin",
    ]),
    ("Thyroid", [
        r"tsh", r"thyroid", r"triiodothyronine", r"thyroxine", r"t3", r"t4",
        r"ft3", r"ft4", r"tpo", r"anti-tpo", r"thyroglobulin",
    ]),
    ("Metabolic", [
        r"glucose", r"hba1c", r"a1c", r"glycated", r"glycosylated", r"eag",
        r"insulin", r"homa-ir", r"c-peptide", r"c\s+peptide", r"fructosamine",
        r"blood\s+sugar", r"abg", r"amylase", r"lipase",
    ]),
    ("Iron", [
        r"iron", r"ferritin", r"transferrin", r"tibc", r"uibc", r"tsat",
    ]),
    ("Bone Health", [
        r"calcium", r"phosphorus", r"phosphorous", r"phosphates?", r"bone",
        r"pth", r"parathyroid", r"osteocalcin",
    ]),
    ("Minerals", [
        r"sodium", r"potassium", r"chloride", r"magnesium", r"bicarbonate",
        r"carbon\s+dioxide", r"co2", r"hco3", r"anion\s+gap", r"osmolality",
    ]),
    ("Hormones", [
        r"testosterone", r"o?estrogens?", r"o?estradiol", r"progesterone",
        r"cortisol", r"dhea(?:-s|s)?", r"fsh", r"lh", r"luteinizing",
        r"follicle\s+stimulating", r"prolactin", r"shbg", r"psa",
        r"igf-?1", r"acth", r"aldosterone", r"renin", r"amh",
    ]),
    ("Inflammation", [
        r"c[\s-]reactive", r"hs[\s-]crp", r"hscrp", r"crp", r"esr",
        r"sedimentation", r"sed\s+rate", r"procalcitonin", r"rheumatoid\s+factor",
    ]),
    ("Blood", [
        r"ha?emoglobins?", r"hgb", r"hb", r"ha?ematocrits?", r"hct",
        r"rbcs?", r"wbcs?", r"platelets?", r"plt", r"thrombocytes?",
        r"erythrocytes?", r"mcv", r"mch", r"mchc", r"rdw(?:-cv|-sd)?",
        r"neutrophils?", r"anc", r"polymorphs?", r"lymphocytes?",
        r"lymphocytosis", r"alc", r"monocytes?", r"eosinophils?", r"aec",
        r"basophils?", r"granulocytes?", r"ig\s*[%#]", r"nrbcs?",
        r"nucleated", r"leucocytes?", r"leukocytes?", r"tlc", r"pcv",
        r"mpv", r"pdw", r"plcr", r"p-lcr", r"plateletcrit", r"pct",
        r"red\s+cells?", r"red\s+blood", r"white\s+cells?", r"white\s+blood",
        r"distribution\s+width", r"corpuscular", r"mentzer",
        r"reticulocytes?", r"immature", r"morphology",
    ]),
]

_COMPILED_RULES = [
    (
        cat,
        re.compile(
            r"(?<![a-z0-9])(?:" + "|".join(patterns) + r")(?![a-z0-9])",
            re.IGNORECASE,
        ),
    )
    for cat, patterns in _RAW_RULES
]


# The canonical set of panels, in a sensible display order. Derived from the
# keyword rules so the manual-categorization dropdown and the AI categorizer can
# never disagree about what a valid category is. "Other" is the catch-all.
CATEGORIES = [cat for cat, _ in _RAW_RULES] + ["Other"]


def categorize(name: str) -> str:
    n = (name or "").strip()
    if not n:
        return "Other"
    if _OTHER_OVERRIDES.search(n):
        return "Other"
    for cat, rx in _COMPILED_RULES:
        if rx.search(n):
            return cat
    return "Other"


# ---------------------------------------------------------------------------
# Sex/age-specific fallback reference ranges (canonical units).
#
# Used ONLY when a report prints no range of its own. Several common markers are
# strongly sex-dimorphic and age-dependent, so a single adult-male default would
# mis-flag women and children — the exact failure a family tracker must avoid.
#
# Each variant: sex ("female"/"male"/None=any), age_min/age_max in years
# (inclusive lower, exclusive upper, None=unbounded), low/high (None=unbounded).
# These are widely-used adult/pediatric defaults, not medical advice.
# ---------------------------------------------------------------------------
REF_VARIANTS = {
    "hemoglobin": [
        {"age_min": None, "age_max": 1, "low": 10.5, "high": 13.5},
        {"age_min": 1, "age_max": 6, "low": 11.0, "high": 14.0},
        {"age_min": 6, "age_max": 12, "low": 11.5, "high": 15.5},
        {"sex": "female", "age_min": 12, "age_max": 18, "low": 12.0, "high": 16.0},
        {"sex": "male", "age_min": 12, "age_max": 18, "low": 13.0, "high": 16.0},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 12.0, "high": 15.5},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 13.5, "high": 17.5},
    ],
    "rbc": [
        {"age_min": None, "age_max": 1, "low": 3.5, "high": 5.2},
        {"age_min": 1, "age_max": 12, "low": 3.9, "high": 5.3},
        {"sex": "female", "age_min": 12, "age_max": 18, "low": 4.0, "high": 5.2},
        {"sex": "male", "age_min": 12, "age_max": 18, "low": 4.4, "high": 5.7},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 3.8, "high": 5.1},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 4.3, "high": 5.8},
    ],
    "hematocrit": [
        {"age_min": None, "age_max": 1, "low": 31.0, "high": 41.0},
        {"age_min": 1, "age_max": 6, "low": 33.0, "high": 41.0},
        {"age_min": 6, "age_max": 12, "low": 35.0, "high": 45.0},
        {"sex": "female", "age_min": 12, "age_max": 18, "low": 36.0, "high": 46.0},
        {"sex": "male", "age_min": 12, "age_max": 18, "low": 37.0, "high": 49.0},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 36.0, "high": 46.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 41.0, "high": 50.0},
    ],
    "wbc": [
        {"age_min": None, "age_max": 2, "low": 6.0, "high": 17.0},
        {"age_min": 2, "age_max": 6, "low": 5.0, "high": 15.5},
        {"age_min": 6, "age_max": 12, "low": 4.5, "high": 13.5},
        {"age_min": 12, "age_max": 18, "low": 4.5, "high": 13.0},
        {"age_min": 18, "age_max": None, "low": 3.8, "high": 10.8},
    ],
    "ferritin": [
        {"age_min": None, "age_max": 18, "low": 10, "high": 140},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 15, "high": 150},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 30, "high": 400},
    ],
    "iron": [
        {"age_min": None, "age_max": 18, "low": 50.0, "high": 120.0},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 50.0, "high": 170.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 65.0, "high": 175.0},
    ],
    "creatinine": [
        {"age_min": None, "age_max": 3, "low": 0.2, "high": 0.5},
        {"age_min": 3, "age_max": 18, "low": 0.3, "high": 0.9},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 0.59, "high": 1.04},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 0.74, "high": 1.35},
    ],
    "uric-acid": [
        {"age_min": None, "age_max": 18, "low": 2.0, "high": 5.5},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 2.4, "high": 6.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 3.4, "high": 7.0},
    ],
    "hdl": [
        {"sex": "female", "age_min": 18, "age_max": None, "low": 50, "high": None},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 40, "high": None},
    ],
    "alt": [
        {"sex": "female", "age_min": 18, "age_max": None, "low": None, "high": 33},
        {"sex": "male", "age_min": 18, "age_max": None, "low": None, "high": 41},
    ],
    "ast": [
        {"sex": "female", "age_min": 18, "age_max": None, "low": None, "high": 32},
        {"sex": "male", "age_min": 18, "age_max": None, "low": None, "high": 40},
    ],
    "alkaline-phosphatase": [
        {"age_min": None, "age_max": 12, "low": 100.0, "high": 350.0},
        {"sex": "female", "age_min": 12, "age_max": 18, "low": 50.0, "high": 180.0},
        {"sex": "male", "age_min": 12, "age_max": 18, "low": 75.0, "high": 390.0},
        {"sex": "female", "age_min": 18, "age_max": None, "low": 35.0, "high": 104.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 40.0, "high": 129.0},
    ],
    "ggt": [
        {"sex": "female", "age_min": 18, "age_max": None, "low": None, "high": 38.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": None, "high": 55.0},
    ],
    "esr": [
        {"age_min": None, "age_max": 18, "low": 0.0, "high": 10.0},
        {"sex": "female", "age_min": 18, "age_max": 50, "low": 0.0, "high": 20.0},
        {"sex": "female", "age_min": 50, "age_max": None, "low": 0.0, "high": 30.0},
        {"sex": "male", "age_min": 18, "age_max": 50, "low": 0.0, "high": 15.0},
        {"sex": "male", "age_min": 50, "age_max": None, "low": 0.0, "high": 20.0},
    ],
    "testosterone-total": [
        {"sex": "female", "age_min": 18, "age_max": None, "low": 15.0, "high": 70.0},
        {"sex": "male", "age_min": 18, "age_max": None, "low": 264.0, "high": 916.0},
    ],
    "psa": [
        {"sex": "male", "age_min": 18, "age_max": 50, "low": None, "high": 2.5},
        {"sex": "male", "age_min": 50, "age_max": 60, "low": None, "high": 3.5},
        {"sex": "male", "age_min": 60, "age_max": 70, "low": None, "high": 4.5},
        {"sex": "male", "age_min": 70, "age_max": None, "low": None, "high": 6.5},
    ],
}


def age_at(dob: str, on_date: str = None):
    """Whole years between `dob` and `on_date` (both YYYY-MM-DD), or None."""
    from datetime import date

    if not dob:
        return None
    try:
        born = date.fromisoformat(str(dob)[:10])
    except ValueError:
        return None
    try:
        ref = date.fromisoformat(str(on_date)[:10]) if on_date else date.today()
    except (ValueError, TypeError):
        ref = date.today()
    years = ref.year - born.year - ((ref.month, ref.day) < (born.month, born.day))
    return years if years >= 0 else None


def _sex_ok(variant, sex):
    want = variant.get("sex")
    return want is None or sex is None or str(sex).lower() == want


def _age_ok(variant, age):
    if age is None:
        return True  # unknown age matches every band; we widen below
    lo, hi = variant.get("age_min"), variant.get("age_max")
    if lo is not None and age < lo:
        return False
    if hi is not None and age >= hi:
        return False
    return True


def resolve_range(slug, base_low, base_high, sex=None, age=None):
    """Pick the fallback reference range for a member.

    With an exact sex+age match, use that band. When sex or age is unknown the
    match is ambiguous, so we return the *union* of the candidate bands (widest
    low/high) — a range that never flags something as abnormal just because we
    had to guess. Falls back to the catalog range when the marker has no
    variants.
    """
    variants = REF_VARIANTS.get(slug)
    if not variants:
        return base_low, base_high
    candidates = [v for v in variants if _sex_ok(v, sex) and _age_ok(v, age)]
    if not candidates:
        return base_low, base_high
    if len(candidates) == 1:
        return candidates[0].get("low"), candidates[0].get("high")
    lows = [v.get("low") for v in candidates]
    highs = [v.get("high") for v in candidates]
    low = None if any(x is None for x in lows) else min(lows)
    high = None if any(x is None for x in highs) else max(highs)
    return low, high


ZONES = {
    "hba1c": [
        {"to": 5.7, "c": "green", "label": "Normal"},
        {"to": 6.5, "c": "amber", "label": "Pre-diabetic"},
        {"to": None, "c": "red", "label": "Diabetic"},
    ],
    "glucose-fasting": [
        {"to": 70, "c": "red", "label": "Low"},
        {"to": 100, "c": "green", "label": "Normal"},
        {"to": 126, "c": "amber", "label": "Pre-diabetic"},
        {"to": None, "c": "red", "label": "Diabetic"},
    ],
}
