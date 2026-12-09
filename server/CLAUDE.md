# CLAUDE.md - Server

This file provides guidance to Claude Code (claude.ai/code) when working with the FastAPI backend.

## Running the Server

```bash
# From server directory
uv run python main.py
# Server runs on http://localhost:8001
# API docs at http://localhost:8001/docs
```

## Development Best Practices

### API Design Principles

**RESTful Design:**
- Use appropriate HTTP methods (GET for retrieval, POST for creation, etc.)
- Return proper status codes (200, 201, 404, 400, 500)
- Use plural nouns for resource endpoints (`/api/orders`, not `/api/order`)
- Keep URLs simple and predictable

**Request/Response:**
- Always validate input with Pydantic models
- Return consistent response structure
- Include error details in error responses
- Use ISO 8601 for dates (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS)

### Adding New Endpoints

**Process:**
1. Define Pydantic model for data validation
2. Create endpoint function with clear name
3. Add route decorator with explicit path
4. Implement business logic
5. Handle errors appropriately
6. Write tests in `tests/backend/`

**Example Pattern:**
```python
class MyModel(BaseModel):
    id: str
    name: str
    value: float

@app.get("/api/resource", response_model=List[MyModel])
def get_resources(
    filter_param: Optional[str] = None,
    category: Optional[str] = None
):
    """Get resources with optional filtering."""
    results = all_resources

    if filter_param and filter_param != 'all':
        results = [r for r in results if r['field'] == filter_param]

    if category and category != 'all':
        results = [r for r in results if r['category'].lower() == category.lower()]

    return results
```

### Data Model Best Practices

**Pydantic Models:**
- Define once, use everywhere
- Make optional fields explicitly `Optional[Type]`
- Use descriptive field names
- Add default values where appropriate
- Keep models close to their usage

**Model Updates:**
- When adding fields to JSON data, update Pydantic models
- When removing fields, mark as Optional first, then remove
- Consider backwards compatibility
- Update tests when models change

### Filtering Best Practices

**Standard Pattern:**
- Accept filter parameters as optional query params
- Check for 'all' value and skip that filter
- Use lowercase comparison for case-insensitive matching
- Apply filters sequentially for code clarity
- Don't mutate original data - filter on copies

**Filter Implementation:**
```python
def filter_data(data, warehouse=None, category=None):
    """Filter data by multiple criteria."""
    filtered = data

    if warehouse and warehouse != 'all':
        filtered = [item for item in filtered
                   if item.get('warehouse') == warehouse]

    if category and category != 'all':
        filtered = [item for item in filtered
                   if item.get('category', '').lower() == category.lower()]

    return filtered
```

**Date/Time Filtering:**
- Support both direct month match (2025-01) and quarters (Q1-2025)
- Parse date strings safely
- Handle missing/null dates gracefully
- Consider timezone if adding real database

### Error Handling

**Use HTTPException:**
```python
from fastapi import HTTPException

@app.get("/api/item/{item_id}")
def get_item(item_id: str):
    item = find_item(item_id)
    if not item:
        raise HTTPException(
            status_code=404,
            detail=f"Item {item_id} not found"
        )
    return item
```

**Best Practices:**
- Return 404 for "not found" errors
- Return 400 for bad input/validation errors
- Return 500 for server errors (let FastAPI handle these)
- Include helpful error messages
- Log errors for debugging

### Mock Data Management

**Pattern:**
- Load all data from JSON files at startup
- Data lives in memory during server runtime
- Changes don't persist (restart reloads from files)
- Keep JSON files well-formatted and validated

**Adding New Data:**
1. Update JSON file in `server/data/`
2. Update Pydantic model if structure changed
3. Restart server to reload data
4. Verify with API docs (/docs endpoint)

**Data Consistency:**
- Ensure SKUs in orders reference valid inventory items
- Keep category names consistent across data files
- Use same date format everywhere
- Validate JSON structure before committing

### CORS Configuration

**Development:**
- Allow all origins during development (`allow_origins=["*"]`)
- Useful for frontend dev server on different port

**Production:**
- Restrict to specific origins only
- Example: `allow_origins=["https://yourdomain.com"]`
- Never use wildcard (*) in production
- Configure based on deployment environment

### Testing API Endpoints

**Using FastAPI Docs:**
1. Start server
2. Navigate to http://localhost:8001/docs
3. Click endpoint to expand
4. Click "Try it out"
5. Fill in parameters
6. Execute and verify response

**Using pytest:**
```python
def test_endpoint(client):
    response = client.get("/api/endpoint?param=value")
    assert response.status_code == 200
    data = response.json()
    assert isinstance(data, list)
    assert len(data) > 0
```

**What to Test:**
- Successful requests return 200
- Invalid IDs return 404
- Filters work correctly
- Response structure matches model
- Calculations are accurate
- Edge cases (empty results, invalid input)

### Performance Considerations

**In-Memory Data:**
- Fast reads (no database queries)
- No indexing needed for demo
- All filtering happens in Python
- Reasonable for small datasets (<10K items)

**If Scaling:**
- Add database (PostgreSQL, MongoDB)
- Implement pagination
- Add caching layer (Redis)
- Use database indexes for common filters
- Consider async database queries

### Code Organization

**When to Extract:**
- Filtering logic used in multiple endpoints → Extract to utility function
- Complex business logic → Move to separate module
- Data validation beyond Pydantic → Create custom validators
- Repeated calculations → Extract to helper functions

**Module Structure for Growth:**
```
server/
├── main.py           # API endpoints only
├── models.py         # Pydantic models
├── services/         # Business logic
│   ├── inventory.py
│   └── orders.py
├── utils/            # Helper functions
│   └── filters.py
└── data/             # JSON data files
```

### Common Pitfalls

**Avoid:**
- ❌ Mutating global data (filter on copies)
- ❌ Missing Pydantic model updates when JSON changes
- ❌ Inconsistent filter parameter names across endpoints
- ❌ Returning raw dict instead of Pydantic model
- ❌ Not handling None/null values in data

**Do:**
- ✅ Validate all input with Pydantic
- ✅ Return typed responses (response_model)
- ✅ Handle optional parameters gracefully
- ✅ Keep endpoints focused and simple
- ✅ Write tests for new endpoints

### Debugging

**Techniques:**
- Use FastAPI's automatic docs for quick testing
- Print statements in endpoint functions (shows in terminal)
- Check Pydantic validation errors in response
- Use Python debugger (`import pdb; pdb.set_trace()`)
- Review JSON data files for structure issues

**Common Issues:**
- Data not loading → Check JSON file path
- Validation errors → Verify Pydantic model matches data
- Empty results → Check filter logic and data
- 404 errors → Verify route path and HTTP method

### Security Notes

**For Production:**
- Add authentication/authorization
- Validate and sanitize all input
- Use HTTPS only
- Implement rate limiting
- Add input size limits
- Use environment variables for sensitive config
- Never commit secrets to git

**Current State:**
- No authentication (demo only)
- CORS allows all origins
- No rate limiting
- No input validation beyond types
- Suitable for local development only

## Digital Twin

A seeded, read-only simulation behind the "Digital Twin" tab. It lives in `server/twin/` and is mounted by `main.py` under `/api/twin`.

**Package layout**

- `sites.py`: the 3 real warehouses (`SITES`), `all_sites()` (warehouses + factories), `cities()` (sites grouped by city), `build_layout()` (racks/docks derived from the real inventory)
- `enterprise.py` + `data/enterprise.json`: the 7 DEMO factories (invented cities, lines, equipment; loaded and validated once). The first 3 (`sz`, `wro`, `tij`) are single-plant cities; `sz2`, `sz3` (Shenzhen), `wro2` (Wroclaw) and `tij2` (Tijuana) were APPENDED so order and ids never move. Append-only: new plants must not make Actuators (only `tij` does; the validator needs every category covered by the union and a test removes `tij` to prove it), set `"restock_origin": false`, and reuse existing equipment classes
- `hierarchy.py`: ISA-95 tree (Enterprise > Site > Area > Line > Cell) as a flat node list, built at request time
- `factory_layout.py`: deterministic floor plan (areas, lines, cells, conveyors, docks, `berth`/`apron` pads)
- `factory_sim.py`: per-factory cell state machine, failures/repair, OEE, workers/AGVs
- `shipments.py` + `routes.py`: `ShipmentBook` (modes, durations, pad loading, queue), baked ship/truck waypoints
- `simulator.py`: `TwinSimulator` owns the warehouses, factories and the book; `step(dt)` returns `(events, state_frame)`
- `stream.py`: `EventHub` (one shared simulation, SSE fan-out, replay ring); `router.py`: the endpoints; `models.py`: Pydantic models

**Cities**: a city groups sites (the buildings of one campus). `city` (id) and `city_name` are optional fields on `FactoryDef` (default: the factory's own id and name), on warehouses (their own id and name), and are exposed on `SiteMeta` / `SiteSnapshot` and the hierarchy site nodes (`city`, `city_name`; null on other levels). ISA-95 keeps 5 levels: a city is a grouping of sites, not a level. Added plants sit ~0.02 deg from their city and share its `truck_group`. A city's caps are the OR of its buildings' caps (`GET /api/twin/cities`). Current campuses: `sz` = sz, sz2 (airfield only), sz3 (test hub, no caps); `wro` = wro, wro2; `tij` = tij, tij2; `sf`, `lon`, `tyo` = their one warehouse.

**Endpoints** (`/api/twin/...`): `sites`, `cities` (`[{id, name, lat, lng, kind_counts, caps, site_ids}]`), `hierarchy`, `snapshot?site=all|enterprise|<id or name>`, `shipments` (active + last 20 arrived), `stream` (SSE; `?max_events=` and `?last_id=` / `Last-Event-ID`). `snapshot?site=enterprise` is every site (10).

**Stream frames**: `hello`, `state` (about 4 per second, coalesced: a slow client keeps only the newest), `event` (never dropped silently; each has an SSE `id` = its `seq`, replayed from a ring of `RING_SIZE` = 400 on reconnect), `reset` (client too far behind: refetch the snapshot) and `: hb` heartbeats. A `state` frame carries `sites` (`v` vehicles, `k` trucks, `r` changed racks per warehouse), `fac` (per factory: `v` people, `c` changed cells, `l` line KPIs every 4th frame), `sh` (`[id, progress, status code]` of active shipments; codes 0 loading, 1 in_transit, 4 arrived) and `sn` (new shipment records). Event types: `truck.*`, `order.*`, `receipt.unloaded`, `stock.low|critical|recovered`, `shipment.loading|departed|arrived`, `cell.down|repair_started|recovered`, `line.changeover|starved|blocked|oee_low|oee_recovered`, `production.pallet_ready`. Event params carry ids and codes, never UI text (`text_key` = `twin.events.<type>`; the client translates).

**Env vars**: `TWIN_SEED` (default 42) seeds the simulation; `TWIN_AUTOSTART=0` stops the background task from starting (tests set it in `tests/backend/conftest.py` and drive `hub.tick()` by hand).

**Rules**

- *Determinism*: no wall clock, threads or I/O inside `step()`. Same seed, same history. Randomness comes from per-site / per-cell generators seeded from the simulation seed. Simulated time starts at 2025-10-01 08:00 and plays at real-time speed; the tick only runs while at least one browser is subscribed (an idle server does no work).
- *Demo clock for shipments*: 1 real day = 15 simulated seconds, duration clamped to 75-480 s (a transoceanic ship takes 4-7 minutes, ~0.4 deg/s on the globe; a plane about 75 s, ~1.1 deg/s; was 6 s per day, 20-150 s: ship ~1 deg/s, plane ~4 deg/s). A ship or plane leaving a factory with a berth/apron first sits at the pad `loading` for 60 s (the approach included; one vehicle per pad; the pad stays reserved for `PAD_CLEAR_SECONDS` = 36 s ship / 12 s plane after it left, so the next one never overlaps; others wait in the queue up to 600 s, then leave without loading). Trucks leave at once. Warehouse trucks take 8 s to drive in / out of a dock (`TRUCK_SLIDE_SECONDS`, was 4 s). The client's slide times (`padProps.js` `SLIDE_MS`, `liveActors.js` `TRUCK_SLIDE_MS`) and loading time must stay in step with these constants.
- *Campus shipments*: the transport mode is chosen with the caps of the whole city (a plant without a port, like `sz3`, ships by sea through its city's port and still leaves from its own id, loading at a pad only if it has its own); baked sea/road routes are keyed by city, so a plant shares its city's lane and anything else falls back to the straight great circle. Intra-city legs are not special-cased (no factory shares a city with a warehouse; a zero-length leg is a valid truck trip clamped to `MIN_DURATION`). With 7 plants the 24-shipment cap binds harder: about 55% of finished pallets leave within 40 simulated minutes (the rest wait on the dock).
- *Bounds*: 24 active shipments, launch queue 100, 20 recent arrivals, ring of 400 events, 20 stream subscribers (503 beyond), `pending_inbound` of 20 per warehouse, at most 4 restocking shipments per order.
- *Read-only overlay*: never mutate `mock_data`. Stock changes are a clamped delta on top of the real quantity; arrivals feed that overlay only. A test asserts `mock_data` is unchanged.
- *Restocking -> shipments*: `TwinSimulator._launch_restocking()` walks `mock_data.submitted_orders` with a cursor (`_order_cursor`, reset if the list was cleared in place), at most 4 orders per step. Lines are grouped by `supplier_name` (max 4 groups); the real `lead_time_days` (max of the group) sets urgency and real ETA; the origin factory is `crc32(supplier) % len(pool)` where the pool is the plants with `restock_origin` true in `enterprise.json` (the original 3: adding plants must not move origins, so seeded runs stay comparable; added plants still run their sims and ship their own pallets); the destination is the warehouse with the lowest stock ratio for those SKUs. `main.py`'s order endpoint is not involved.
- Update the Pydantic models in `models.py` whenever a frame or snapshot shape changes (the client trusts them).

**Tests** (`tests/backend/`): `test_twin_api.py`, `test_twin_hierarchy.py`, `test_twin_layout.py`, `test_twin_factory.py`, `test_twin_factory_sim.py`, `test_twin_campus.py`, `test_twin_shipments.py`, `test_twin_simulator.py`, `test_twin_stream.py`.

## Quick Reference

**Start server:** `uv run python main.py`
**API docs:** http://localhost:8001/docs
**Run tests:** `cd ../tests && uv run pytest backend/ -v`
**Add endpoint:** Define model → Add route → Write tests
**Add filter:** Add query param → Check 'all' value → Filter data
