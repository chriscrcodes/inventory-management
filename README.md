# Factory Inventory Management System

A full-stack demo application for a Claude Code workshop — inventory management, order tracking, demand forecasting, and analytics for factory operations.

![Dashboard](docs/dashboard-screenshot.png)

## Tech Stack

- **Frontend**: Vue 3 + Vite (port 3000)
- **Backend**: Python FastAPI (port 8001)
- **Data**: In-memory mock data (no database)

## Features

- Dashboard with interactive filtering and key metrics
- Inventory tracking across multiple warehouses
- Order management with status tracking
- Demand forecasting with trend analysis
- Backlog monitoring
- Spending analytics
- Digital Twin: live 3D globe, ISA-95 search and demo factories (see below)

## Quick Start

**One-command startup:**
```bash
./scripts/start.sh
# Starts both backend and frontend
# Backend: http://localhost:8001
# Frontend: http://localhost:3000
# API Docs: http://localhost:8001/docs
```

**Manual startup:**

Backend:
```bash
cd server
uv venv && uv sync
uv run python main.py
```

Frontend:
```bash
cd client
npm install
npm run dev
```

## API Endpoints

All endpoints support optional filtering via query params: `warehouse`, `category`, `status`, `month`

- `GET /api/inventory` - Inventory items
- `GET /api/orders` - Orders
- `GET /api/demand` - Demand forecasts
- `GET /api/backlog` - Backlog items
- `GET /api/dashboard/summary` - Summary statistics
- `GET /api/spending/*` - Spending data
- `GET /api/twin/*` - Digital Twin (sites, cities, hierarchy, snapshot, shipments, stream), see [Digital Twin](#digital-twin)

## Digital Twin

The **Digital Twin** tab (`/digital-twin`) is a live 3D model of the supply network.

**What it shows**

- A dotted globe with the 3 real warehouses (San Francisco, London, Tokyo) and 7 demo factories in 3 cities (Shenzhen: Shenzhen Plant 1, Shenzhen Plant 2, Shenzhen Test Hub; Wroclaw: Wroclaw Plant 1, Wroclaw Plant 2; Tijuana: Tijuana Plant 1, Tijuana Plant 2; the first plant of a city is named after the city in the API data and shown as "Plant 1" in the UI). A city groups its sites (`city` and `city_name` on every site and hierarchy site node; `GET /api/twin/cities` lists the groups); the ISA-95 tree keeps its 5 levels. The globe has one marker per city. Clicking it (or searching for the city) opens its **campus**: the city's buildings (factories, warehouses) with the quay and apron its buildings need, drawn as simplified procedural volumes with a status beacon per building (red while a machine is down). Clicking a building selects it (outline, Properties); the floor is entered with the Enter button in Properties, the Enter key or a double-click on the building. Esc steps back one layer at a time: node focus, the building's home view, the campus, the globe. Single-building cities (San Francisco, London, Tokyo) open a campus with their one warehouse so the flow is the same everywhere; the 2D view shows one card per city holding its building cards with the same select and Enter behaviour.
- The **ISA-95 hierarchy** Enterprise > Site > Area > Line > Cell, as a search box (`/` to focus), a tree and a 5-level breadcrumb. Every level can be flown to; the inspector shows the live data of the selected node (stock per slot, OEE and cell state, KPIs).
- **Shipments** by plane, ship and truck between factories and warehouses, with a list panel, a detail card and an event feed. A restocking order placed in the Restocking tab launches shipments from the supplier's factory to the warehouse that needs the stock most (the link "Track its shipments in the Digital Twin" on that page opens the tab). Ships and planes of a factory take about a minute at its quay or apron: the ship ties up bow in and backs out stern first, the plane rolls to its stand and turns round; trips last 75 seconds to 8 minutes of wall time (a transoceanic ship takes several minutes, a plane about a minute).
- **Live warehouses**: racks coloured by stock status, forklifts and AGVs picking real orders, trucks docking. **Live demo factories**: machine cells with state lamps, robot arms, conveyors, workers, AGVs, OEE per line, machine breakdowns with a technician repairing them.
- **Procedural models, no downloaded assets**: every ship, plane, truck, machine and worker is generated in code (lofted hulls and fuselages, merged vertex-coloured meshes, a few small canvas-drawn textures, the ship's hull paint, name and draught marks included). A container or tanker ship lies in a water slip beside a quay with a gantry crane and a container yard; a jet stands on an apron with ground equipment. On the globe the vehicles have recognisable silhouettes and switch to a simpler level of detail with the camera distance.
- **Quality tiers** (status bar: Auto, High, Medium, Low): High adds ambient occlusion, bloom, soft shadows and the full model detail; Medium drops ambient occlusion and simplifies the ships and planes; Low uses blob shadows and the simplest models. Auto picks a tier from the device and steps down if the frame rate drops.
- Light, Dark and Mission Control themes, English and Japanese, a 2D fallback (no WebGL) with the same data, and a "Pause live view" button that freezes the motion while data keeps streaming.

**How it works**: a seeded simulation on the server (`server/twin/`) streams compact state frames and events over Server-Sent Events; the Vue client (`client/src/twin/`, three.js, loaded lazily) renders them. Warehouse stock is a read-only overlay on the real inventory: the simulation never changes the data of the other tabs.

**Demo data notice**: the factories, their cities, the enterprise name ("Catalyst Components") and the mapping of restocking suppliers to factories are invented for illustration. They are not real facilities. The three warehouses and their stock come from the app's real mock inventory.

**Keyboard**: `/` focuses the search; Up/Down/Enter choose a result; `Esc` closes the results, clears the text, deselects a shipment, then steps back one level (node, site, globe). In the tree: Up/Down, Left/Right (collapse/expand), Home/End and `*`.

**Land data**: the globe's land dots come from [Natural Earth](https://www.naturalearthdata.com/) 1:110m land (public domain). `client/public/twin/land-110m.json` is a 1-degree land/water mask baked once by `client/scripts/bake-land.mjs` (instructions in the script header; its dependencies are installed in a temp directory, not in the repo). `client/scripts/check-routes.mjs` checks the baked ship and truck routes against that mask.

**Endpoints**

- `GET /api/twin/sites` - the sites with kind, capabilities, demo flag and city
- `GET /api/twin/cities` - one entry per city: position, capabilities and its site ids
- `GET /api/twin/hierarchy` - the ISA-95 tree as a flat node list
- `GET /api/twin/snapshot?site=all|enterprise|<site>` - layout, KPIs and live state
- `GET /api/twin/shipments` - active shipments and the last arrivals
- `GET /api/twin/stream` - the live SSE stream (state frames, events)

## Demo Data

Mock data includes:
- Inventory items (Circuit Boards, Sensors, Actuators, Controllers)
- Orders spanning 12 months (Delivered, Shipped, Processing, Backordered)
- Demand forecasts with trends
- Backlog items
- Spending transactions

Data files: `server/data/*.json`

## Production Build

```bash
cd client
npm run build  # Output: client/dist/
```

## Platform Notes

**macOS/Linux:** The one-command startup script (`./scripts/start.sh`) and stop script (`./scripts/stop.sh`) work out of the box.

**Windows:** The shell scripts in `scripts/` are macOS/Linux only. Use the manual startup commands instead — run each in a separate terminal:

Backend:
```bash
cd server
uv venv && uv sync
uv run python main.py
```

Frontend:
```bash
cd client
npm install
npm run dev
```

To stop the servers, press Ctrl+C in each terminal window.

---

**Note:** Demo application with in-memory data. Not production-ready without database, authentication, and security implementation.
