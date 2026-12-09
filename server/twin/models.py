"""Pydantic models for the Digital Twin API."""
from typing import Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field


class SiteCaps(BaseModel):
    port: bool = False
    airfield: bool = False


class SiteMeta(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    tz: str
    kind: Literal["warehouse", "factory"] = "warehouse"
    demo: bool = False  # True for the invented factories: the UI labels them as demo data
    country: Optional[str] = None
    caps: SiteCaps = Field(default_factory=SiteCaps)
    truck_group: Optional[str] = None
    categories: List[str] = Field(default_factory=list)
    # The campus the site belongs to (a city groups sites; a lone site is its own city)
    city: Optional[str] = None
    city_name: Optional[str] = None


class RackState(BaseModel):
    id: str
    # None for filler racks: they only make the floor look like a real warehouse
    sku: Optional[str]
    kind: Literal["sku", "filler"]
    x: float
    z: float
    level: int
    qty_live: int
    reorder_point: int
    status: Literal["ok", "low", "critical"]


class DockState(BaseModel):
    id: str
    kind: Literal["inbound", "outbound"]
    x: float
    z: float


class Layout(BaseModel):
    kind: Literal["warehouse"] = "warehouse"
    aisles: int
    bays: int
    racks: List[RackState]
    docks: List[DockState]


class SiteKpis(BaseModel):
    open_orders: int
    in_transit: int
    low_stock_count: int
    utilisation_pct: float
    trucks_docked: int


class VehicleState(BaseModel):
    id: str
    kind: Literal["forklift", "agv", "operator", "technician", "packer"]
    x: float
    z: float
    heading: float = 0.0
    task: Optional[str] = None


class TruckState(BaseModel):
    id: str
    dock_id: str
    phase: Literal["arriving", "docked", "unloading", "loading", "departing"]
    kind: Literal["inbound", "outbound"] = "outbound"
    label: Optional[str] = None  # customer (outbound) or the item being delivered (inbound)
    order_number: Optional[str] = None


class Rect(BaseModel):
    x: float
    z: float
    w: float
    d: float


class FactoryArea(BaseModel):
    id: str  # the ISA-95 node id
    name: str
    category: Optional[str] = None
    rect: Rect


class FactoryLine(BaseModel):
    id: str
    name: str
    area_id: str
    category: Optional[str] = None
    rect: Rect


class FactoryCell(BaseModel):
    id: str
    name: str
    cls: str
    line_id: str
    rect: Rect
    order: int
    robot: bool = False
    static: bool = False


class Conveyor(BaseModel):
    line_id: str
    from_cell: str
    to_cell: str
    x0: float
    x1: float
    z: float


class Pad(BaseModel):
    """A berth (ships) or an apron (planes) outside the building."""
    x: float
    z: float
    w: float
    d: float
    heading: float


class WalkGraph(BaseModel):
    nodes: Dict[str, List[float]]
    edges: List[List[str]]


class FactoryLayout(BaseModel):
    kind: Literal["factory"] = "factory"
    width: float
    depth: float
    areas: List[FactoryArea]
    lines: List[FactoryLine]
    cells: List[FactoryCell]
    conveyors: List[Conveyor]
    docks: List[DockState]
    berth: Optional[Pad] = None
    apron: Optional[Pad] = None
    graph: WalkGraph
    bench: Optional[List[float]] = None


class FactoryCellState(BaseModel):
    state: int  # 0 running, 1 idle, 2 starved, 3 blocked, 4 down, 5 changeover
    since: float
    reason: Optional[str] = None


class FactoryLineKpi(BaseModel):
    oee: float
    a: float
    p: float
    q: float
    uph: float
    good: int
    scrap: int


class FactoryKpis(BaseModel):
    lines_running: int
    avg_oee: float
    down_cells: int
    running_cells: int
    pallets_shipped: int


class FactoryBlock(BaseModel):
    cells: Dict[str, FactoryCellState]
    lines: Dict[str, FactoryLineKpi]
    workers: List[VehicleState] = Field(default_factory=list)
    kpis: FactoryKpis


class SiteSnapshot(SiteMeta):
    layout: Union[Layout, FactoryLayout] = Field(discriminator="kind")
    factory: Optional[FactoryBlock] = None  # factory sites only
    kpis: SiteKpis
    vehicles: List[VehicleState] = Field(default_factory=list)
    trucks: List[TruckState] = Field(default_factory=list)


class TwinEvent(BaseModel):
    seq: int
    t: str
    site: str
    type: str
    severity: Literal["info", "warn", "alert"]
    # Translation key plus parameters; the client renders the text so it follows the language switch
    text_key: str
    params: Dict[str, Any] = Field(default_factory=dict)


class InFlight(BaseModel):
    from_site: str
    to_site: str
    order_number: Optional[str] = None
    progress: float


class ShipmentSku(BaseModel):
    sku: str
    name: str


class ShipmentCargo(BaseModel):
    category: Optional[str] = None
    skus: List[ShipmentSku] = Field(default_factory=list)
    units: int = 0
    pallets: int = 0
    order_id: Optional[str] = None  # the RST-nnnn restocking order, when there is one
    supplier: Optional[str] = None
    label: str = ""


class Shipment(BaseModel):
    id: str
    mode: Literal["truck", "ship", "plane"]
    from_site: str
    to_site: str
    source: Literal["production", "restocking", "transfer"]
    status: Literal["loading", "in_transit", "waiting", "berthed", "arrived"]
    depart: float  # simulated seconds
    duration: float  # simulated seconds (the demo clock)
    progress: float
    route: List[List[float]]  # [lat, lng] waypoints
    cargo: ShipmentCargo
    urgency: Literal["high", "normal", "low"]
    real_days: float  # what the trip would take outside the demo clock


class ShipmentList(BaseModel):
    active: List[Shipment]
    recent: List[Shipment]


class TwinSnapshot(BaseModel):
    seq: int
    sim_time: str
    sites: List[SiteSnapshot]
    recent_events: List[TwinEvent] = Field(default_factory=list)
    in_flight: List[InFlight] = Field(default_factory=list)
    shipments: List[Shipment] = Field(default_factory=list)


# ----------------------------------------------------------------- ISA-95 hierarchy

class NodeGeo(BaseModel):
    lat: float
    lng: float


class NodeRect(BaseModel):
    """Footprint of an in-site node in the scene's origin-centred frame (metres)."""
    x: float
    z: float
    w: float
    d: float


class NodeSku(BaseModel):
    sku: str
    name: str
    category: str


class NodeKpi(BaseModel):
    type: str
    id: str


class HierarchyNode(BaseModel):
    id: str
    level: Literal["enterprise", "site", "area", "line", "cell"]
    name: str  # English display name; the client localises it from `cls` and city keys
    cls: Optional[str] = None
    ordinal: Optional[int] = None
    parent: Optional[str] = None
    path: List[str]
    path_ids: List[str]
    site_id: Optional[str] = None
    kind: Optional[Literal["warehouse", "factory"]] = None
    demo: bool = False
    geo: Optional[NodeGeo] = None
    local: Optional[NodeRect] = None
    tags: List[str] = Field(default_factory=list)
    skus: List[NodeSku] = Field(default_factory=list)
    categories: List[str] = Field(default_factory=list)
    caps: Optional[SiteCaps] = None
    city: Optional[str] = None  # site nodes only
    city_name: Optional[str] = None
    kpi: NodeKpi


class HierarchyEnterprise(BaseModel):
    id: str
    name: str
    demo: bool = True


class CityMeta(BaseModel):
    id: str
    name: str
    lat: float
    lng: float
    kind_counts: Dict[str, int]
    caps: SiteCaps  # OR of the buildings' caps
    site_ids: List[str]


class Hierarchy(BaseModel):
    enterprise: HierarchyEnterprise
    demo_notice: str
    levels: List[str]
    nodes: List[HierarchyNode]
