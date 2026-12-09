"""The demo enterprise: invented factories (seven, in four cities) that feed the real warehouses.

DEMO DATA. The factories, their cities and their equipment are invented for illustration
(see `_demo_notice` in data/enterprise.json). They are loaded and validated here once;
the warehouses are NOT in this file, they are derived from the real inventory.
"""
import json
import os
from functools import lru_cache
from typing import Dict, List, Optional

from pydantic import BaseModel, field_validator, model_validator

DATA_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "enterprise.json")

# Equipment classes. `ct` is the ideal cycle time per lot in seconds, `mtbf` the mean time
# between failures in simulated seconds, `scrap` the chance a lot is rejected there, `robot`
# whether the client draws an animated arm (packing cells are quick so packing never throttles
# the production lines feeding it), `static` whether it takes no part in production
# (stores, chargers, benches). `tags` are search synonyms.
CLASSES: Dict[str, dict] = {
    "board_loader": {"ct": 4, "mtbf": 600, "scrap": 0.0, "robot": False, "tags": ["loader", "conveyor", "smt"]},
    "stencil_printer": {"ct": 6, "mtbf": 420, "scrap": 0.0, "robot": False, "tags": ["printer", "solder paste", "smt"]},
    "spi": {"ct": 5, "mtbf": 500, "scrap": 0.005, "robot": False, "tags": ["inspection", "solder paste", "spi"]},
    "pick_and_place": {"ct": 8, "mtbf": 300, "scrap": 0.0, "robot": False, "tags": ["placement", "pnp", "smt", "gantry"]},
    "reflow_oven": {"ct": 7, "mtbf": 480, "scrap": 0.0, "robot": False, "tags": ["reflow", "solder oven", "smt"]},
    "aoi": {"ct": 5, "mtbf": 540, "scrap": 0.02, "robot": False, "tags": ["inspection", "optical", "automated optical inspection"]},
    "dispenser": {"ct": 5, "mtbf": 400, "scrap": 0.0, "robot": False, "tags": ["glue", "dispensing"]},
    "die_attach_robot": {"ct": 6, "mtbf": 360, "scrap": 0.0, "robot": True, "tags": ["robot", "die attach"]},
    "calibration_station": {"ct": 7, "mtbf": 480, "scrap": 0.01, "robot": False, "tags": ["calibration", "sensor"]},
    "functional_test": {"ct": 6, "mtbf": 500, "scrap": 0.015, "robot": False, "tags": ["test", "fct", "quality"]},
    "laser_marker": {"ct": 3, "mtbf": 600, "scrap": 0.0, "robot": False, "tags": ["laser", "marking", "engraving"]},
    "case_packer": {"ct": 2, "mtbf": 420, "scrap": 0.0, "robot": False, "tags": ["packing", "boxes"]},
    "palletizer": {"ct": 2.5, "mtbf": 360, "scrap": 0.0, "robot": True, "tags": ["robot", "pallet", "packing"]},
    "dock_staging": {"ct": 1.5, "mtbf": 900, "scrap": 0.0, "robot": False, "tags": ["staging", "shipping", "dock"]},
    "firmware_flash": {"ct": 5, "mtbf": 540, "scrap": 0.005, "robot": False, "tags": ["flashing", "programming", "firmware"]},
    "conformal_coating": {"ct": 7, "mtbf": 420, "scrap": 0.0, "robot": False, "tags": ["coating", "spray"]},
    "assembly_robot": {"ct": 6, "mtbf": 360, "scrap": 0.0, "robot": True, "tags": ["robot", "assembly", "cobot"]},
    "final_labeler": {"ct": 3, "mtbf": 600, "scrap": 0.0, "robot": False, "tags": ["label", "labelling"]},
    "coil_winder": {"ct": 6, "mtbf": 400, "scrap": 0.005, "robot": False, "tags": ["winding", "coil", "transformer"]},
    "component_insertion": {"ct": 7, "mtbf": 360, "scrap": 0.0, "robot": False, "tags": ["through-hole", "insertion"]},
    "wave_solder": {"ct": 6, "mtbf": 480, "scrap": 0.0, "robot": False, "tags": ["soldering", "wave"]},
    "burn_in_chamber": {"ct": 8, "mtbf": 540, "scrap": 0.01, "robot": False, "tags": ["burn-in", "aging", "stress test"]},
    "hipot_test": {"ct": 5, "mtbf": 540, "scrap": 0.01, "robot": False, "tags": ["high potential", "safety test", "hi-pot"]},
    "bar_feeder": {"ct": 4, "mtbf": 600, "scrap": 0.0, "robot": False, "tags": ["bar stock", "feeder"]},
    "cnc_lathe": {"ct": 8, "mtbf": 420, "scrap": 0.005, "robot": False, "tags": ["cnc", "turning", "machining"]},
    "cnc_mill": {"ct": 9, "mtbf": 400, "scrap": 0.005, "robot": False, "tags": ["cnc", "milling", "machining"]},
    "deburr_station": {"ct": 4, "mtbf": 600, "scrap": 0.0, "robot": False, "tags": ["deburring", "finishing"]},
    "cmm_inspection": {"ct": 6, "mtbf": 540, "scrap": 0.02, "robot": False, "tags": ["measurement", "cmm", "inspection"]},
    "magnet_insertion_robot": {"ct": 6, "mtbf": 360, "scrap": 0.0, "robot": True, "tags": ["robot", "magnet"]},
    "eol_test": {"ct": 6, "mtbf": 500, "scrap": 0.015, "robot": False, "tags": ["end of line", "eol", "test"]},
    "reel_rack": {"ct": 0, "mtbf": 0, "scrap": 0.0, "robot": False, "static": True, "tags": ["reels", "components", "storage"]},
    "agv_charger": {"ct": 0, "mtbf": 0, "scrap": 0.0, "robot": False, "static": True, "tags": ["charging", "agv", "battery"]},
    "maintenance_bench": {"ct": 0, "mtbf": 0, "scrap": 0.0, "robot": False, "static": True, "tags": ["maintenance", "repair", "technician"]},
}

CATEGORIES = ["Circuit Boards", "Sensors", "Actuators", "Controllers", "Power Supplies"]


class CellDef(BaseModel):
    id: str
    name: str
    cls: str

    @field_validator("cls")
    @classmethod
    def known_class(cls, value: str) -> str:
        if value not in CLASSES:
            raise ValueError(f"unknown equipment class: {value}")
        return value


class LineDef(BaseModel):
    id: str
    name: str
    cells: List[CellDef]

    @model_validator(mode="after")
    def unique_cells(self):
        ids = [c.id for c in self.cells]
        if len(ids) != len(set(ids)):
            raise ValueError(f"duplicate cell ids in line {self.id}")
        return self


class AreaDef(BaseModel):
    id: str
    name: str
    category: Optional[str] = None
    lines: List[LineDef]

    @field_validator("category")
    @classmethod
    def known_category(cls, value):
        if value is not None and value not in CATEGORIES:
            raise ValueError(f"unknown category: {value}")
        return value


class Caps(BaseModel):
    port: bool
    airfield: bool


class FactoryDef(BaseModel):
    id: str
    name: str
    country: str
    lat: float
    lng: float
    tz: str
    caps: Caps
    truck_group: str
    categories: List[str]
    areas: List[AreaDef]
    # A city groups the sites (buildings of one campus) that stand together on the globe.
    # Both default to the factory itself, so the original single-factory cities need no entry.
    city: Optional[str] = None
    city_name: Optional[str] = None
    # Whether this plant can be the origin of a restocking shipment. `_launch_restocking` hashes the
    # supplier over the plants that have it set, so appending demo plants (set to false) never moves the
    # origins that existing runs already had. A plant without it still ships its own pallets.
    restock_origin: bool = True

    @model_validator(mode="after")
    def default_city(self):
        if self.city is None:
            self.city = self.id
        if self.city_name is None:
            self.city_name = self.name
        return self


class EnterpriseDoc(BaseModel):
    demo_notice: str
    enterprise_id: str
    enterprise_name: str
    factories: List[FactoryDef]

    @model_validator(mode="after")
    def factories_cover_all_categories(self):
        made = {c for f in self.factories for c in f.categories}
        if made != set(CATEGORIES):
            raise ValueError(f"factories must cover all categories, got {sorted(made)}")
        ids = [f.id for f in self.factories]
        if len(ids) != len(set(ids)):
            raise ValueError("duplicate factory ids")
        names: Dict[str, str] = {}
        for f in self.factories:
            # Two buildings of one city must agree on its name (the client labels the city once)
            if names.setdefault(f.city, f.city_name) != f.city_name:
                raise ValueError(f"city {f.city} has two names")
        return self


@lru_cache(maxsize=1)
def load_enterprise() -> EnterpriseDoc:
    with open(DATA_FILE, "r", encoding="utf-8") as f:
        raw = json.load(f)
    return EnterpriseDoc(
        demo_notice=raw["_demo_notice"],
        enterprise_id=raw["enterprise"]["id"],
        enterprise_name=raw["enterprise"]["name"],
        factories=raw["factories"],
    )


def factory_sites() -> List[dict]:
    """Factory site records shaped like the warehouse entries in sites.SITES."""
    return [
        {
            "id": f.id, "name": f.name, "lat": f.lat, "lng": f.lng, "tz": f.tz,
            "kind": "factory", "demo": True, "country": f.country,
            "caps": f.caps.model_dump(), "truck_group": f.truck_group, "categories": list(f.categories),
            "city": f.city, "city_name": f.city_name,
        }
        for f in load_enterprise().factories
    ]
