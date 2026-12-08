"""Deterministic floor plan of a (demo) factory, derived from its ISA-95 definition.

Everything is in metres in an origin-centred frame, x to the east and z to the south, like the
warehouse floors. The plan is a 64 x 44 m floor:

    x: -32 .. -23   materials column (store and maintenance shop, cells stacked along z)
    x: -21 ..  32   production areas stacked from the north wall, packing band at the south
    z:  11 ..  22   packing and shipping (the docks are on the south wall)

Lines are horizontal runs of machine cells with conveyors between them; operators walk the
aisle just south of each line. The walkway graph joins every aisle to a north-south spine at
x = -22 so workers and technicians can reach any cell.
"""
from typing import Dict, List, Optional, Tuple

from . import enterprise

FLOOR_W, FLOOR_D = 64.0, 44.0
X0, X1, Z0, Z1 = -32.0, 32.0, -22.0, 22.0
CELL_W, CELL_D = 4.0, 3.0
LINE_PITCH = 7.0
AREA_PAD = 2.0
MAT_W = 9.0
SPINE_X = -22.0
PROD_X0 = -21.0
PACK_Z0 = 11.0
WALK_OFFSET = 3.0  # an operator aisle runs this far south of a line's centre line


def _rect(x0: float, z0: float, x1: float, z1: float) -> dict:
    return {"x": round((x0 + x1) / 2, 2), "z": round((z0 + z1) / 2, 2), "w": round(x1 - x0, 2), "d": round(z1 - z0, 2)}


def build_factory_layout(factory: enterprise.FactoryDef) -> dict:
    fid = factory.id
    areas: List[dict] = []
    lines: List[dict] = []
    cells: List[dict] = []
    conveyors: List[dict] = []
    nodes: Dict[str, List[float]] = {}
    edges: List[List[str]] = []
    spine_zs: List[float] = []

    def cell_record(line_node: str, line_id: str, cell, order: int, x: float, z: float) -> dict:
        spec = enterprise.CLASSES[cell.cls]
        return {
            "id": f"{line_node}/{cell.id}", "name": cell.name, "cls": cell.cls, "line_id": line_node,
            "rect": {"x": round(x, 2), "z": round(z, 2), "w": CELL_W, "d": CELL_D},
            "order": order, "robot": bool(spec.get("robot")), "static": bool(spec.get("static")),
        }

    production = [a for a in factory.areas if a.id not in ("mat", "pack")]
    pack = next((a for a in factory.areas if a.id == "pack"), None)
    mat = next((a for a in factory.areas if a.id == "mat"), None)

    def lay_rows(area, z_top: float, z_bottom: float) -> None:
        """Lines as horizontal rows of cells inside the band [z_top, z_bottom]."""
        area_node = f"{fid}/{area.id}"
        areas.append({"id": area_node, "name": area.name, "category": area.category,
                      "rect": _rect(PROD_X0, z_top, X1, z_bottom)})
        cx = (PROD_X0 + X1) / 2
        for i, line in enumerate(area.lines):
            line_node = f"{area_node}/{line.id}"
            z = z_top + AREA_PAD + LINE_PITCH * (i + 0.5)
            n = len(line.cells)
            pitch = min(7.5, (X1 - PROD_X0 - 6.0) / max(n - 1, 1)) if n > 1 else 0.0
            start = cx - pitch * (n - 1) / 2
            built = [cell_record(line_node, line.id, c, k, start + pitch * k, z) for k, c in enumerate(line.cells)]
            cells.extend(built)
            xs = [c["rect"]["x"] for c in built]
            lines.append({"id": line_node, "name": line.name, "area_id": area_node, "category": area.category,
                          "rect": _rect(min(xs) - CELL_W / 2, z - CELL_D / 2, max(xs) + CELL_W / 2, z + CELL_D / 2)})
            for a, b in zip(built, built[1:]):
                if not (a["static"] or b["static"]):
                    conveyors.append({"line_id": line_node, "from_cell": a["id"], "to_cell": b["id"],
                                      "x0": round(a["rect"]["x"] + CELL_W / 2, 2),
                                      "x1": round(b["rect"]["x"] - CELL_W / 2, 2), "z": round(z, 2)})
            # The operator aisle for this line, with a node under every cell
            walk_z = round(z + WALK_OFFSET, 2)
            prev = None
            for c in built:
                nid = f"{c['id']}#walk"
                nodes[nid] = [c["rect"]["x"], walk_z]
                if prev:
                    edges.append([prev, nid])
                prev = nid
            spine_zs.append(walk_z)
            first = f"{built[0]['id']}#walk"
            edges.append([first, f"spine@{walk_z}"])

    # Production areas stacked from the north wall
    z = Z0
    for area in production:
        height = len(area.lines) * LINE_PITCH + 2 * AREA_PAD
        lay_rows(area, z, z + height)
        z += height
    if pack:
        lay_rows(pack, PACK_Z0, Z1)

    # Materials column: two vertical columns of stacked cells, reachable from the spine
    if mat:
        area_node = f"{fid}/{mat.id}"
        areas.append({"id": area_node, "name": mat.name, "category": None, "rect": _rect(X0, Z0, X0 + MAT_W, Z1)})
        for i, line in enumerate(mat.lines):
            line_node = f"{area_node}/{line.id}"
            x = X0 + 2.5 + 4.5 * i
            n = len(line.cells)
            built = [cell_record(line_node, line.id, c, k, x, (k - (n - 1) / 2) * 6.0) for k, c in enumerate(line.cells)]
            cells.extend(built)
            lines.append({"id": line_node, "name": line.name, "area_id": area_node, "category": None,
                          "rect": _rect(x - CELL_W / 2, min(c["rect"]["z"] for c in built) - CELL_D / 2,
                                        x + CELL_W / 2, max(c["rect"]["z"] for c in built) + CELL_D / 2)})
            for c in built:
                nid = f"{c['id']}#walk"
                nodes[nid] = [SPINE_X, c["rect"]["z"]]
                spine_zs.append(c["rect"]["z"])
                edges.append([nid, f"spine@{c['rect']['z']}"])

    # The north-south spine joins every aisle
    for sz in sorted(set(spine_zs)):
        nodes[f"spine@{sz}"] = [SPINE_X, sz]
    ordered = sorted(set(spine_zs))
    for a, b in zip(ordered, ordered[1:]):
        edges.append([f"spine@{a}", f"spine@{b}"])

    bench = next((c for c in cells if c["cls"] == "maintenance_bench"), None)
    docks = [
        {"id": f"{fid}-in1", "kind": "inbound", "x": -27.0, "z": 24.0},
        {"id": f"{fid}-out1", "kind": "outbound", "x": 8.0, "z": 24.0},
        {"id": f"{fid}-out2", "kind": "outbound", "x": 20.0, "z": 24.0},
    ]
    return {
        "kind": "factory",
        "width": FLOOR_W, "depth": FLOOR_D,
        "areas": areas, "lines": lines, "cells": cells, "conveyors": conveyors, "docks": docks,
        # A quay for ships beside the east wall and an apron for planes north of the building,
        # only where the site really has a port or an airfield
        "berth": {"x": 46.0, "z": 0.0, "w": 16.0, "d": 6.0, "heading": 1.571} if factory.caps.port else None,
        "apron": {"x": 0.0, "z": -34.0, "w": 22.0, "d": 14.0, "heading": 0.0} if factory.caps.airfield else None,
        "graph": {"nodes": nodes, "edges": edges},
        "bench": [bench["rect"]["x"], bench["rect"]["z"]] if bench else None,
    }
