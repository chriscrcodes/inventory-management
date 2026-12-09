"""HTTP endpoints for the Digital Twin."""
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

import mock_data
from .hierarchy import build_hierarchy
from .models import CityMeta, Hierarchy, ShipmentList, SiteMeta, TwinSnapshot
from .sites import SITES, all_sites, cities, find_site
from .stream import TooManySubscribers, event_stream, hub

router = APIRouter(prefix="/api/twin", tags=["digital-twin"])


def _base_kpis(site_name: str) -> dict:
    """Order counts come straight from the real orders; the simulator adds stock-based KPIs."""
    orders = [o for o in mock_data.orders if o.get("warehouse") == site_name]
    return {
        "open_orders": sum(1 for o in orders if o["status"] in ("Processing", "Backordered")),
        "in_transit": sum(1 for o in orders if o["status"] == "Shipped"),
    }


@router.get("/sites", response_model=List[SiteMeta])
def get_sites():
    """Static metadata of every site: the 3 real warehouses and the demo factories, each with its city"""
    return all_sites()


@router.get("/cities", response_model=List[CityMeta])
def get_cities():
    """Sites grouped by city: the campuses the globe opens (position, OR of the caps, site ids)"""
    return cities()


@router.get("/hierarchy", response_model=Hierarchy)
def get_hierarchy():
    """The ISA-95 tree (Enterprise > Site > Area > Line > Cell) as a flat node list with parent links"""
    return build_hierarchy(mock_data.inventory_items)


@router.get("/snapshot", response_model=TwinSnapshot)
def get_snapshot(site: str = "all"):
    """Layout, KPIs and live state for one site (by id or name).

    `all` is the 3 warehouses (what the globe table and racks need); `enterprise` is every
    site. A factory is requested by its own id or name, which keeps the payload small:
    the client asks for a factory's floor plan only when it enters it.
    """
    key = site.strip().lower()
    if key == "all":
        selected = SITES
    elif key == "enterprise":
        selected = all_sites()
    else:
        found = find_site(site)
        if found is None:
            raise HTTPException(status_code=404, detail=f"Unknown site: {site}")
        selected = [found]

    sim = hub.sim
    sites = []
    for m in selected:
        if m["kind"] == "factory":
            sites.append(sim.factory_snapshot(m["id"], _base_kpis(m["name"])))
        else:
            sites.append(sim.site_snapshot(sim.sites[m["id"]], _base_kpis(m["name"])))
    return {
        "seq": sim.seq,
        "sim_time": sim.sim_time,
        "sites": sites,
        "recent_events": list(sim.events)[-50:],
        "in_flight": [
            {"from_site": x["from_site"], "to_site": x["to_site"], "order_number": x["cargo"]["order_id"], "progress": x["progress"]}
            for x in sim.book.active
        ],
        "shipments": sim.shipments_snapshot(),
    }


@router.get("/shipments", response_model=ShipmentList)
def get_shipments():
    """Shipments in flight and the last few arrivals"""
    return hub.sim.book.listing()


@router.get("/stream")
async def stream(request: Request, max_events: int = 0, last_id: Optional[int] = None):
    """Live Server-Sent Events: `state` frames, `event` frames, `hello`, `reset` and heartbeats.

    `max_events` ends the stream after that many event frames (a documented hook for
    tests and demos, so a finite stream can be consumed). Resume with the standard
    `Last-Event-ID` header, or `?last_id=` for a manual reconnect.
    """
    header = request.headers.get("last-event-id")
    try:
        last = int(header) if header is not None else last_id
    except ValueError:
        last = last_id
    try:
        sub = hub.subscribe()
    except TooManySubscribers:
        raise HTTPException(status_code=503, detail="Too many live viewers")
    return StreamingResponse(
        event_stream(sub, last, max_events, request.is_disconnected),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )
