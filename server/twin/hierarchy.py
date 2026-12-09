"""ISA-95 equipment hierarchy: Enterprise > Site > Area > Line > Cell.

ISA-95 Part 2 calls these Enterprise, Site, Area, Work Center (a production line or storage
zone) and Work Unit (a cell, machine or storage unit). The UI says "Line" and "Cell".

- Warehouse nodes are DERIVED from the real inventory on every call, with the same
  arithmetic as `sites.build_layout` (slot NN of 'Warehouse A-NN' sits in aisle (NN-1)//4,
  bay (NN-1)%4), so the tree can never drift from the data.
- Factory nodes come from the demo file (see enterprise.py).
The tree is served flat, with parent links; the client builds the nested view and the
search index from it.
"""
from typing import Dict, List, Optional

from . import enterprise
from .factory_layout import build_factory_layout
from .sites import BAYS_PER_AISLE, SITES, build_layout, parse_location

LEVELS = ["enterprise", "site", "area", "line", "cell"]

RACK_W, RACK_D = 1.1, 2.4  # a rack footprint in metres (x by z), as drawn by the warehouse scene
DOCK_W, DOCK_D = 4.0, 3.0


def _bbox(rects: List[dict]) -> Optional[dict]:
    """Smallest centre-based rectangle covering all `rects` (each {x, z, w, d})."""
    rects = [r for r in rects if r]
    if not rects:
        return None
    x0 = min(r["x"] - r["w"] / 2 for r in rects)
    x1 = max(r["x"] + r["w"] / 2 for r in rects)
    z0 = min(r["z"] - r["d"] / 2 for r in rects)
    z1 = max(r["z"] + r["d"] / 2 for r in rects)
    return {"x": round((x0 + x1) / 2, 2), "z": round((z0 + z1) / 2, 2), "w": round(x1 - x0, 2), "d": round(z1 - z0, 2)}


class _Builder:
    def __init__(self, enterprise_id: str, enterprise_name: str):
        self.nodes: List[dict] = []
        self.by_id: Dict[str, dict] = {}
        self.add({
            "id": enterprise_id, "level": "enterprise", "name": enterprise_name, "parent": None,
            "demo": True, "tags": ["company", "enterprise"],
        })

    def add(self, node: dict) -> dict:
        parent = self.by_id.get(node["parent"]) if node.get("parent") else None
        node.setdefault("cls", None)
        node.setdefault("ordinal", None)
        node.setdefault("kind", None)
        node.setdefault("demo", False)
        node.setdefault("geo", None)
        node.setdefault("local", None)
        node.setdefault("tags", [])
        node.setdefault("skus", [])
        node.setdefault("categories", [])
        node.setdefault("caps", None)
        node.setdefault("city", None)
        node.setdefault("city_name", None)
        node["path"] = (parent["path"] if parent else []) + [node["name"]]
        node["path_ids"] = (parent["path_ids"] if parent else []) + [node["id"]]
        node["site_id"] = node["id"] if node["level"] == "site" else (parent["site_id"] if parent else None)
        node["kpi"] = {"type": node["level"], "id": node["id"]}
        if node["id"] in self.by_id:
            raise ValueError(f"duplicate hierarchy id: {node['id']}")
        self.nodes.append(node)
        self.by_id[node["id"]] = node
        return node

    def roll_up_local(self, node_id: str) -> None:
        """Give a node the bounding box of its children's footprints."""
        children = [n for n in self.nodes if n["parent"] == node_id]
        self.by_id[node_id]["local"] = _bbox([c["local"] for c in children])


def _warehouse_nodes(b: _Builder, enterprise_id: str, site: dict, inventory: List[dict]) -> None:
    sid = site["id"]
    b.add({
        "id": sid, "level": "site", "name": site["name"], "parent": enterprise_id, "kind": "warehouse",
        "geo": {"lat": site["lat"], "lng": site["lng"]}, "caps": site["caps"],
        "city": site["city"], "city_name": site["city_name"],
        "categories": list(site["categories"]), "tags": ["warehouse", "distribution"],
    })
    layout = build_layout(site, inventory)
    rack_by_sku = {r["sku"]: r for r in layout["racks"] if r["sku"]}
    items = sorted(
        (i for i in inventory if i.get("warehouse") == site["name"] and parse_location(i.get("location", ""))),
        key=lambda i: (parse_location(i["location"]), i["sku"]),
    )

    # Receiving: the inbound docks
    receiving = b.add({"id": f"{sid}/receiving", "level": "area", "name": "Receiving", "parent": sid,
                       "cls": "receiving", "tags": ["inbound", "goods in"]})
    inbound = b.add({"id": f"{sid}/receiving/docks", "level": "line", "name": "Inbound Docks",
                     "parent": receiving["id"], "cls": "dock_row", "tags": ["docks", "inbound"]})
    for n, dock in enumerate(d for d in layout["docks"] if d["kind"] == "inbound"):
        b.add({"id": f"{sid}/receiving/docks/in{n + 1}", "level": "cell", "name": f"Inbound Dock {n + 1}",
               "parent": inbound["id"], "cls": "dock_inbound", "ordinal": n + 1, "tags": ["dock", "inbound", "truck"],
               "local": {"x": dock["x"], "z": dock["z"], "w": DOCK_W, "d": DOCK_D}})
    b.roll_up_local(inbound["id"])
    b.roll_up_local(receiving["id"])

    # Storage: one line per aisle, one cell per occupied slot (shared slots hold several SKUs)
    storage = b.add({"id": f"{sid}/storage", "level": "area", "name": "Storage", "parent": sid,
                     "cls": "storage", "tags": ["racks", "stock", "inventory"]})
    slots: Dict[tuple, List[dict]] = {}
    for item in items:
        letter, number = parse_location(item["location"])
        slots.setdefault(((number - 1) // BAYS_PER_AISLE, (number - 1) % BAYS_PER_AISLE, letter, number), []).append(item)
    aisle_nodes: Dict[int, dict] = {}
    for (aisle, bay, letter, number), group in sorted(slots.items()):
        if aisle not in aisle_nodes:
            aisle_nodes[aisle] = b.add({
                "id": f"{sid}/storage/aisle-{aisle + 1}", "level": "line", "name": f"Aisle {aisle + 1}",
                "parent": storage["id"], "cls": "aisle", "ordinal": aisle + 1, "tags": ["aisle", "racking"]})
        first = rack_by_sku[group[0]["sku"]]
        b.add({
            "id": f"{aisle_nodes[aisle]['id']}/slot-{letter}{number:02d}", "level": "cell",
            "name": f"Slot {letter}-{number:02d}", "parent": aisle_nodes[aisle]["id"], "cls": "storage_slot",
            "tags": ["slot", "rack", "location", f"{letter}-{number:02d}"],
            "skus": [{"sku": g["sku"], "name": g["name"], "category": g["category"]} for g in group],
            "categories": sorted({g["category"] for g in group}),
            "local": {"x": first["x"], "z": first["z"], "w": RACK_W, "d": RACK_D},
        })
    for aisle_node in aisle_nodes.values():
        b.roll_up_local(aisle_node["id"])
    b.roll_up_local(storage["id"])

    # Shipping: the outbound docks
    shipping = b.add({"id": f"{sid}/shipping", "level": "area", "name": "Shipping", "parent": sid,
                      "cls": "shipping", "tags": ["outbound", "goods out", "dispatch"]})
    outbound = b.add({"id": f"{sid}/shipping/docks", "level": "line", "name": "Outbound Docks",
                      "parent": shipping["id"], "cls": "dock_row", "tags": ["docks", "outbound"]})
    for n, dock in enumerate(d for d in layout["docks"] if d["kind"] == "outbound"):
        b.add({"id": f"{sid}/shipping/docks/out{n + 1}", "level": "cell", "name": f"Outbound Dock {n + 1}",
               "parent": outbound["id"], "cls": "dock_outbound", "ordinal": n + 1, "tags": ["dock", "outbound", "truck"],
               "local": {"x": dock["x"], "z": dock["z"], "w": DOCK_W, "d": DOCK_D}})
    b.roll_up_local(outbound["id"])
    b.roll_up_local(shipping["id"])


def _factory_nodes(b: _Builder, enterprise_id: str, factory: enterprise.FactoryDef, inventory: List[dict]) -> None:
    fid = factory.id
    b.add({
        "id": fid, "level": "site", "name": factory.name, "parent": enterprise_id, "kind": "factory", "demo": True,
        "geo": {"lat": factory.lat, "lng": factory.lng}, "caps": factory.caps.model_dump(),
        "city": factory.city, "city_name": factory.city_name,
        "categories": list(factory.categories), "tags": ["factory", "plant", "manufacturing", factory.country.lower()],
    })
    plan = build_factory_layout(factory)
    area_rect = {a["id"]: a["rect"] for a in plan["areas"]}
    cell_rect = {c["id"]: c["rect"] for c in plan["cells"]}
    for area in factory.areas:
        area_node = b.add({
            "id": f"{fid}/{area.id}", "level": "area", "name": area.name, "parent": fid, "cls": f"area_{area.id}",
            "demo": True, "categories": [area.category] if area.category else [],
            "tags": [area.category.lower()] if area.category else [],
            "local": area_rect[f"{fid}/{area.id}"],  # the whole zone, not just its machines
        })
        for line in area.lines:
            # Production lines make one category: carry its real inventory SKUs so a SKU search finds them
            skus = [
                {"sku": i["sku"], "name": i["name"], "category": i["category"]}
                for i in sorted(inventory, key=lambda i: i["sku"]) if area.category and i["category"] == area.category
            ]
            line_node = b.add({
                "id": f"{fid}/{area.id}/{line.id}", "level": "line", "name": line.name, "parent": area_node["id"],
                "cls": "production_line" if area.category else "support_line", "demo": True, "skus": skus,
                "categories": [area.category] if area.category else [],
                "tags": ["line"] + ([area.category.lower()] if area.category else []),
            })
            for cell in line.cells:
                cell_id = f"{line_node['id']}/{cell.id}"
                b.add({
                    "id": cell_id, "level": "cell", "name": cell.name, "parent": line_node["id"],
                    "cls": cell.cls, "demo": True, "tags": list(enterprise.CLASSES[cell.cls]["tags"]),
                    "local": cell_rect[cell_id],
                })
            b.roll_up_local(line_node["id"])


def build_hierarchy(inventory: List[dict]) -> dict:
    """The whole tree as a flat node list with parent links (see the module docstring)."""
    doc = enterprise.load_enterprise()
    b = _Builder(doc.enterprise_id, doc.enterprise_name)
    for site in SITES:
        _warehouse_nodes(b, doc.enterprise_id, site, inventory)
    for factory in doc.factories:
        _factory_nodes(b, doc.enterprise_id, factory, inventory)
    return {
        "enterprise": {"id": doc.enterprise_id, "name": doc.enterprise_name, "demo": True},
        "demo_notice": doc.demo_notice,
        "levels": LEVELS,
        "nodes": b.nodes,
    }
