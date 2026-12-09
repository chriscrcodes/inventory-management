"""Static warehouse metadata and the rack layout derived from real inventory data."""
import re
import zlib
from random import Random
from typing import Dict, List, Optional, Tuple

# Illustrative city-level coordinates: the data has no geography, so these are the
# cities the warehouses are named after, not surveyed sites.
_ALL_CATEGORIES = ["Circuit Boards", "Sensors", "Actuators", "Controllers", "Power Supplies"]
_WAREHOUSE_FIELDS = {
    "kind": "warehouse", "demo": False, "country": None,
    "caps": {"port": True, "airfield": True},  # illustrative: all three sit at major port cities
    "categories": _ALL_CATEGORIES,
}

# Illustrative city-level coordinates: the data has no geography, so these are the
# cities the warehouses are named after, not surveyed sites.
SITES: List[dict] = [
    {"id": "sf", "name": "San Francisco", "lat": 37.62, "lng": -122.38, "tz": "America/Los_Angeles",
     "truck_group": "na", **_WAREHOUSE_FIELDS},
    {"id": "lon", "name": "London", "lat": 51.50, "lng": -0.35, "tz": "Europe/London",
     "truck_group": "eu", **_WAREHOUSE_FIELDS},
    {"id": "tyo", "name": "Tokyo", "lat": 35.55, "lng": 139.78, "tz": "Asia/Tokyo",
     "truck_group": "asia-jp", **_WAREHOUSE_FIELDS},
]


# A warehouse is the only building of its own city: the city id and name are the site's
for _site in SITES:
    _site["city"], _site["city_name"] = _site["id"], _site["name"]


def all_sites() -> List[dict]:
    """Every site of the enterprise: the 3 real warehouses, then the demo factories.

    SITES itself stays warehouses-only: the layout and simulator code is built around it.
    """
    from .enterprise import factory_sites  # imported here to avoid a cycle

    return SITES + factory_sites()


AISLE_PITCH = 6.0  # metres between aisle centre lines
BAY_PITCH = 2.8  # metres between bays along an aisle
BAYS_PER_AISLE = 4
DOCK_OFFSET = 8.0  # how far the docks sit beyond the outermost racks

_LOCATION = re.compile(r"^Warehouse\s+([A-Z])-(\d+)$")


def cities() -> List[dict]:
    """Sites grouped by city (a city is the campus the globe opens): one record per city.

    Ordered by the first site of each city. The city position is that first site's (the
    other buildings sit ~0.02 deg away), and its caps are the OR of its buildings': the
    campus has a quay / apron when any of its buildings has a port / airfield.
    """
    grouped: Dict[str, List[dict]] = {}
    for site in all_sites():
        grouped.setdefault(site["city"], []).append(site)
    out = []
    for cid, members in grouped.items():
        first = members[0]
        out.append({
            "id": cid, "name": first["city_name"], "lat": first["lat"], "lng": first["lng"],
            "kind_counts": {k: sum(1 for m in members if m["kind"] == k) for k in ("warehouse", "factory")},
            "caps": {"port": any(m["caps"]["port"] for m in members),
                     "airfield": any(m["caps"]["airfield"] for m in members)},
            "site_ids": [m["id"] for m in members],
        })
    return out


def find_site(key: str) -> Optional[dict]:
    """Look a site (warehouse or demo factory) up by id or by (case-insensitive) name."""
    key = key.strip().lower()
    for site in all_sites():
        if key in (site["id"], site["name"].lower()):
            return site
    return None


def parse_location(location: str) -> Optional[Tuple[str, int]]:
    """'Warehouse A-12' -> ('A', 12). None when the code does not match."""
    match = _LOCATION.match(location or "")
    if not match:
        return None
    return match.group(1), int(match.group(2))


def rack_status(qty: int, reorder_point: int) -> str:
    """Stock health of a rack: critical at or below half the reorder point."""
    if qty <= reorder_point * 0.5:
        return "critical"
    if qty <= reorder_point:
        return "low"
    return "ok"


def build_layout(site: dict, inventory: List[dict]) -> dict:
    """Rack and dock layout for one site, derived from the real location codes.

    The slot number NN in 'Warehouse A-NN' picks the aisle ((NN-1)//4) and the bay
    ((NN-1)%4). Two SKUs that share a slot are stacked as levels of the same rack.
    A few filler racks (no SKU) fill the empty grid cells so the floor is not sparse.
    Everything is deterministic: the same data always gives the same layout.
    """
    items = sorted(
        (i for i in inventory if i.get("warehouse") == site["name"]),
        key=lambda i: (parse_location(i.get("location", "")) or ("~", 0), i["sku"]),
    )

    slots: Dict[Tuple[int, int], int] = {}  # (aisle, bay) -> next free level
    racks: List[dict] = []
    for item in items:
        parsed = parse_location(item.get("location", ""))
        if parsed is None:
            continue
        letter, number = parsed
        aisle, bay = (number - 1) // BAYS_PER_AISLE, (number - 1) % BAYS_PER_AISLE
        level = slots.get((aisle, bay), 0)
        slots[(aisle, bay)] = level + 1
        qty, rop = item["quantity_on_hand"], item["reorder_point"]
        racks.append({
            "id": f"{site['id']}-{letter}{number:02d}-L{level}",
            "sku": item["sku"],
            "kind": "sku",
            "aisle": aisle,
            "bay": bay,
            "level": level,
            "qty_live": qty,
            "reorder_point": rop,
            "status": rack_status(qty, rop),
        })

    aisles = [r["aisle"] for r in racks] or [0]
    amin, amax = min(aisles), max(aisles)

    # Fillers go in grid cells no SKU uses, with one extra aisle of margin on each side
    # (the SKU grid alone can be nearly full); seeded per site so the layout never changes
    free = [(a, b) for a in range(amin - 1, amax + 2) for b in range(BAYS_PER_AISLE) if (a, b) not in slots]
    rng = Random(zlib.crc32(site["id"].encode()))
    count = min(len(free), 6 + rng.randrange(3))
    for n, (aisle, bay) in enumerate(sorted(rng.sample(free, count))):
        racks.append({
            "id": f"{site['id']}-F{n:02d}", "sku": None, "kind": "filler",
            "aisle": aisle, "bay": bay, "level": 0,
            "qty_live": 0, "reorder_point": 0, "status": "ok",
        })

    # Centre the whole floor (fillers included) on the origin so the camera can orbit (0, 0)
    amin, amax = min(r["aisle"] for r in racks), max(r["aisle"] for r in racks)
    cx = (amin + amax) / 2 * AISLE_PITCH
    cz = (BAYS_PER_AISLE - 1) / 2 * BAY_PITCH
    for rack in racks:
        rack["x"] = round(rack["aisle"] * AISLE_PITCH - cx, 2)
        rack["z"] = round(rack["bay"] * BAY_PITCH - cz, 2)
        del rack["aisle"], rack["bay"]

    half_width = max((amax - amin) / 2 * AISLE_PITCH, AISLE_PITCH)
    z_in = round((BAYS_PER_AISLE - 1) / 2 * BAY_PITCH + DOCK_OFFSET, 2)
    docks = [
        {"id": f"{site['id']}-in{n + 1}", "kind": "inbound",
         "x": round(-half_width + n * half_width, 2), "z": z_in}
        for n in range(3)
    ] + [
        {"id": f"{site['id']}-out{n + 1}", "kind": "outbound",
         "x": round(-half_width / 2 + n * half_width, 2), "z": -z_in}
        for n in range(2)
    ]
    return {"aisles": amax - amin + 1, "bays": BAYS_PER_AISLE, "racks": racks, "docks": docks}
