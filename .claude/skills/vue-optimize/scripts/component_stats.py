#!/usr/bin/env python3
"""Static metrics for Vue single-file components.

Usage: component_stats.py <dir-or-file> [<dir-or-file> ...]

Prints a markdown report: per-file size and section split, reactivity counts,
v-for key problems, and function names defined in more than one file (a strong
signal for extraction). Heuristic regexes, not a parser: treat output as
pointers for where to read, not as verdicts.
"""
import re
import sys
from collections import defaultdict
from pathlib import Path

SECTION = re.compile(r"<(template|script|style)\b[^>]*>(.*?)</\1>", re.S)
VFOR_TAG = re.compile(r"<[^<>]*\bv-for=[^<>]*>", re.S)
FUNC_DEF = re.compile(
    r"^\s*(?:async\s+)?(?:const|function)\s+([A-Za-z_]\w*)\s*(?:=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|\()",
    re.M,
)


def find_files(args):
    files = []
    for a in args:
        p = Path(a)
        files += sorted(p.rglob("*.vue")) if p.is_dir() else [p]
    return files


def analyze(path):
    text = path.read_text(encoding="utf-8")
    sections = {m.group(1): m.group(2) for m in SECTION.finditer(text)}
    lines = lambda s: s.count("\n")
    script = sections.get("script", "")
    template = sections.get("template", "")

    vfor_tags = VFOR_TAG.findall(template)
    no_key = [t for t in vfor_tags if ":key" not in t and "v-bind:key" not in t]
    index_key = [t for t in vfor_tags if re.search(r':key="\s*(index|i|idx)\s*"', t)]
    if_with_for = [t for t in vfor_tags if re.search(r"\bv-if=", t)]

    return {
        "path": path,
        "lines": text.count("\n") + 1,
        "template": lines(template),
        "script": lines(script),
        "style": lines(sections.get("style", "")),
        "computed": len(re.findall(r"\bcomputed\(", script)),
        "refs": len(re.findall(r"\b(?:ref|reactive|shallowRef)\(", script)),
        "watch": len(re.findall(r"\bwatch(?:Effect)?\(", script)),
        "deep": len(re.findall(r"deep:\s*true", script)),
        "awaits": len(re.findall(r"\bawait\b", script)),
        "promise_all": len(re.findall(r"Promise\.all", script)),
        "console": len(re.findall(r"console\.log\(", script)),
        "vfor": len(vfor_tags),
        "no_key": len(no_key),
        "index_key": len(index_key),
        "if_with_for": len(if_with_for),
        "funcs": set(FUNC_DEF.findall(script)),
    }


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    results = [analyze(f) for f in find_files(sys.argv[1:])]
    results.sort(key=lambda r: -r["lines"])

    print("## Size and reactivity\n")
    print("| File | Lines | Tmpl | Script | Style | refs | computed | watch | deep | await | Promise.all | console.log |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in results:
        print(f"| {r['path']} | {r['lines']} | {r['template']} | {r['script']} | {r['style']} | "
              f"{r['refs']} | {r['computed']} | {r['watch']} | {r['deep']} | {r['awaits']} | "
              f"{r['promise_all']} | {r['console']} |")

    print("\n## v-for problems\n")
    flagged = [r for r in results if r["no_key"] or r["index_key"] or r["if_with_for"]]
    if not flagged:
        print("None found.")
    for r in flagged:
        print(f"- {r['path']}: {r['vfor']} v-for, {r['no_key']} without :key, "
              f"{r['index_key']} keyed by index, {r['if_with_for']} with v-if on the same element")

    print("\n## Function names defined in more than one file (extraction candidates)\n")
    where = defaultdict(list)
    for r in results:
        for name in r["funcs"]:
            where[name].append(str(r["path"]))
    dups = {n: p for n, p in where.items() if len(p) > 1}
    if not dups:
        print("None found.")
    for name, paths in sorted(dups.items(), key=lambda kv: -len(kv[1])):
        print(f"- `{name}` in {len(paths)} files: {', '.join(paths)}")

    print("\nHeuristic output: read the flagged files before drawing conclusions.")


if __name__ == "__main__":
    main()
