# CLAUDE.md - Client

This file provides guidance to Claude Code (claude.ai/code) when working with the Vue 3 frontend.

## Running the Client

```bash
# From client directory
npm run dev
# Runs on http://localhost:3000
```

## Development Best Practices

### Vue 3 Composition API Patterns

**Component Structure:**
```vue
<template>
  <!-- Template: Keep clean and declarative -->
</template>

<script>
import { ref, computed, watch, onMounted } from 'vue'

export default {
  name: 'ComponentName',
  props: {
    // Define props with types and defaults
  },
  setup(props) {
    // Reactive state
    const data = ref([])
    const loading = ref(false)

    // Computed properties
    const filteredData = computed(() => {
      return data.value.filter(/* logic */)
    })

    // Methods
    const loadData = async () => {
      // Implementation
    }

    // Lifecycle
    onMounted(() => {
      loadData()
    })

    // Return everything used in template
    return {
      data,
      loading,
      filteredData,
      loadData
    }
  }
}
</script>

<style scoped>
  /* Scoped styles */
</style>
```

**Why Composition API:**
- Better code organization by feature
- Easier to extract and reuse logic
- TypeScript support
- Smaller bundle size
- More flexible than Options API

### Reactive Data Best Practices

**refs vs computed:**
- Use `ref()` for values that change via assignment
- Use `computed()` for values derived from other reactive data
- computed properties are cached until dependencies change
- Never mutate computed properties

**Example:**
```javascript
// refs - mutable state
const searchQuery = ref('')
const items = ref([])

// computed - derived from refs
const filteredItems = computed(() => {
  if (!searchQuery.value) return items.value
  return items.value.filter(item =>
    item.name.toLowerCase().includes(searchQuery.value.toLowerCase())
  )
})
```

**Accessing ref values:**
- In `<script>`: Use `.value` (e.g., `count.value++`)
- In `<template>`: No `.value` needed (automatic unwrapping)

### Data Loading Pattern

**Standard Approach:**
```javascript
const loading = ref(true)
const error = ref(null)
const data = ref([])

const loadData = async () => {
  try {
    loading.value = true
    error.value = null
    data.value = await api.getData(filters)
  } catch (err) {
    error.value = 'Failed to load data'
    console.error('Load error:', err)
  } finally {
    loading.value = false
  }
}
```

**Display states in template:**
```vue
<div v-if="loading">Loading...</div>
<div v-else-if="error">{{ error }}</div>
<div v-else>
  <!-- Show data -->
</div>
```

### Filter Management with Composables

**Pattern:**
1. Create composable for shared state
2. Export refs for UI binding
3. Provide helper functions
4. Watch for changes to trigger effects

**Example composable:**
```javascript
// composables/useFilters.js
import { ref, computed } from 'vue'

const selectedCategory = ref('all')
const selectedWarehouse = ref('all')

export function useFilters() {
  const hasActiveFilters = computed(() => {
    return selectedCategory.value !== 'all' ||
           selectedWarehouse.value !== 'all'
  })

  const resetFilters = () => {
    selectedCategory.value = 'all'
    selectedWarehouse.value = 'all'
  }

  const getCurrentFilters = () => {
    return {
      category: selectedCategory.value,
      warehouse: selectedWarehouse.value
    }
  }

  return {
    selectedCategory,
    selectedWarehouse,
    hasActiveFilters,
    resetFilters,
    getCurrentFilters
  }
}
```

### Reactivity Best Practices

**v-for keys:**
```vue
<!-- ❌ Bad - using index -->
<div v-for="(item, index) in items" :key="index">

<!-- ✅ Good - using unique ID -->
<div v-for="item in items" :key="item.id">
```

**Why:** Using index as key causes Vue to reuse DOM elements incorrectly when list changes.

**Prop mutation:**
```javascript
// ❌ Bad - mutating props
props.user.name = 'New Name'

// ✅ Good - emit event to parent
emit('update:user', { ...props.user, name: 'New Name' })
```

**Date handling:**
```javascript
// ❌ Bad - no validation
const month = new Date(order.date).getMonth()

// ✅ Good - validate first
const date = new Date(order.date)
if (!isNaN(date.getTime())) {
  const month = date.getMonth()
}
```

### Component Communication

**Props Down, Events Up:**
```javascript
// Parent component
<ChildComponent
  :data="items"
  @update="handleUpdate"
/>

// Child component
props: {
  data: {
    type: Array,
    required: true
  }
},
setup(props, { emit }) {
  const update = () => {
    emit('update', newValue)
  }
}
```

**When to use composables:**
- State shared across multiple components
- Logic used in multiple places
- Authentication state
- Global filters
- Theme/settings

### Chart Implementation Best Practices

**Use computed properties:**
```javascript
const chartData = computed(() => {
  // Transform raw data for chart
  return rawData.value.map(item => ({
    label: item.month,
    value: item.total
  }))
})
```

**SVG charts:**
- Define viewBox for responsive scaling
- Use percentages for positioning when possible
- Handle empty data gracefully
- Add ARIA labels for accessibility

**Performance:**
- Keep chart calculations in computed properties
- Avoid recalculating on every render
- Use v-show instead of v-if for frequently toggled charts
- Debounce resize handlers

### Styling Best Practices

**Scoped styles:**
```vue
<style scoped>
/* Only affects this component */
.card { }
</style>
```

**Use CSS variables for themes:**
```css
:root {
  --primary-color: #3b82f6;
  --danger-color: #ef4444;
}

.button {
  background: var(--primary-color);
}
```

**Responsive design:**
- Use rem/em units for scalability
- Mobile-first approach
- CSS Grid for layouts
- Flexbox for component arrangement

**Class binding:**
```vue
<div :class="['card', { 'card-active': isActive }]">
<div :class="{ danger: hasError, success: isComplete }">
```

### Performance Considerations

**Computed vs Methods:**
- Computed: Cached until dependencies change (use for calculations)
- Methods: Run every time accessed (use for actions)

**v-show vs v-if:**
- v-show: Toggles CSS display (better for frequent toggles)
- v-if: Adds/removes from DOM (better for rarely shown content)

**Lazy loading:**
```javascript
// Dynamic import for code splitting
const HeavyComponent = defineAsyncComponent(() =>
  import('./components/HeavyComponent.vue')
)
```

**Watch with debounce:**
```javascript
import { watchDebounced } from '@vueuse/core'

watchDebounced(
  searchQuery,
  (newValue) => {
    // API call here
  },
  { debounce: 500 }
)
```

### Common Pitfalls

**Avoid:**
- ❌ Using array index as v-for key
- ❌ Mutating props directly
- ❌ Forgetting to validate dates before parsing
- ❌ Heavy computations in methods instead of computed
- ❌ Not handling loading/error states
- ❌ Mixing Composition API and Options API in same component

**Do:**
- ✅ Use unique IDs for keys
- ✅ Emit events to update parent data
- ✅ Validate all external data
- ✅ Use computed properties for derived data
- ✅ Always show loading and error states
- ✅ Stick to Composition API throughout project

### API Integration

**Centralize API calls:**
```javascript
// api.js
import axios from 'axios'

const API_BASE = 'http://localhost:8001/api'

export const api = {
  async getItems(filters) {
    const params = new URLSearchParams()
    if (filters.category !== 'all') {
      params.append('category', filters.category)
    }
    const response = await axios.get(`${API_BASE}/items?${params}`)
    return response.data
  }
}
```

**Use in component:**
```javascript
import { api } from '@/api'

const loadItems = async () => {
  const filters = getCurrentFilters()
  items.value = await api.getItems(filters)
}
```

### Number Formatting

**Currency:**
```javascript
const formatted = value.toLocaleString('en-US', {
  style: 'currency',
  currency: 'USD'
})
// Output: $1,234.56
```

**Large numbers:**
```javascript
const formatted = value.toLocaleString()
// Output: 1,234,567
```

**Percentages:**
```javascript
const formatted = (value * 100).toFixed(1) + '%'
// Output: 45.2%
```

### Testing Components

**What to test:**
- Component renders correctly
- Props are handled properly
- Events are emitted correctly
- Computed properties calculate correctly
- User interactions work as expected

**Example:**
```javascript
import { mount } from '@vue/test-utils'
import MyComponent from './MyComponent.vue'

describe('MyComponent', () => {
  it('displays data correctly', () => {
    const wrapper = mount(MyComponent, {
      props: { items: mockItems }
    })
    expect(wrapper.text()).toContain('Expected text')
  })
})
```

### Debugging

**Vue DevTools:**
- Install Vue DevTools browser extension
- Inspect component hierarchy
- View reactive state in real-time
- Track events and performance

**Console logging:**
```javascript
// In setup()
console.log('Data:', data.value)

// Watch for changes
watch(data, (newVal) => {
  console.log('Data changed:', newVal)
})
```

**Common issues:**
- Reactivity not working → Forgot `.value` in script
- Computed not updating → Dependency not reactive
- Props not reactive → Destructured props in setup
- v-for not updating → Using wrong key

### Code Organization

**When to extract component:**
- Template is >100 lines
- Logic is >150 lines
- Component is reused in multiple places
- Component has distinct responsibility

**When to create composable:**
- State shared across components
- Reusable logic pattern
- Complex logic that can be isolated
- API interaction patterns

**File structure:**
```
src/
├── views/           # Page-level components
├── components/      # Reusable UI components
├── composables/     # Shared logic
├── api.js          # API client
└── main.js         # App entry
```

## Digital Twin

The `/digital-twin` view (`views/DigitalTwin.vue`) is a three.js scene fed by a server simulation. The route and the engine are lazy chunks (the 2D fallback never downloads three.js).

**Module map**

- `src/twin/`: `engine.js` (renderer, picking, scene swap, pause, DEV hook), `cameraRig.js` (all camera moves, `goTo(node)`; modes globe / region / campus / site), `campusScene.js` (the city campus, see below), `globe.js` + `landMask.js` + `geo.js` (dotted globe, ONE marker per city: sites sharing a city collapse into it, the marker id is the city id), `shipments.js` + `routes.js` (cargo vehicles and lanes on the globe), `warehouseScene.js` + `warehouseModels.js` + `liveActors.js` (warehouse floor; models: rack bays with pallet loads in three stock slices, dock houses with striped levelers, wall panels, forklift / AGV / truck / dock worker, all merged vertex-coloured prototypes, one `InstancedMesh` each; racks are picked through invisible per-bay proxy boxes, so `instanceId` is still the index into `skuRacks`; stock status = pallet load + a lamp on the bay tag, a hover/flash outline frame, never a rack tint), `factoryScene.js` + `factoryModels.js` + `actorTracks.js` + `padProps.js` (factory floor; `factoryModels.js` holds one procedural model per equipment class, the roller conveyor, the six robot-arm joints and the andon tower; machines, conveyors and the dock houses are baked into ONE merged vertex-coloured static mesh (the trucks are NOT baked: `dockFleet.js` moves them, see below) and cells are picked through invisible per-cell proxy boxes, so `instanceId` is still the cell index; hover is a faint translucent volume, never a tint; the arm is base / turret / upper arm / forearm / wrist / gripper, one `InstancedMesh` each, driven by `armPose` yaw/tilt/bend with elbow and wrist derived from them; AGVs reuse the warehouse prototype, one worker mesh per role (articulated worker of `workerModel.js`, see below); the quay, the berthed ship, the apron and the plane come from `padProps.js`: ONE group of 10 draw calls (water, baked statics, hull, deck, mooring lines [only while the ship lies at the quay], instanced containers [yard + ship load], instanced lamps [nav lights, strobes, masts], wake, plane body, plane gear); ships and planes are built per tier on first need and rebuilt on a tier change; the plane pivots to face out at the end of its roll in, the gear retracts once airborne; the ship ties up BOW IN (toward the closing wall of the slip, shifted 0.9 m seaward), arrives bow first and backs out stern first (no room to turn in a dead-end slip), the foam wake is modelled behind the stern in the hull's frame, never mirrored, follows the ship's speed and shows only the prop wash while backing out; speeds, v6: ship 36 m in 36 s (avg 1.0, peak 1.5 m/s), plane 36 m in 12 s (peak ~6 m/s), warehouse trucks 24 m in 8 s (avg 3 m/s), and the server keeps a pad reserved for the same time after a departure), `shapes.js` (vehicle geometry toolkit: `Mesher` collects primitives, tubes and lofted surfaces with one colour per quad into ONE vertex-coloured geometry; `loftAirfoil`, `lathe`), `shipModels.js` (container ship + tanker: 35-row lofted hull with flared bow, bulbous bow, transom and sheer; below 1.85 m the paint (antifouling, boot-top, dark topside) is in the hull TEXTURE (vertex colour white there), so the name, draught marks, load line, bow thruster grille, scuffs and rust streaks are painted in; deck with walkway lines, hatch covers with coamings and seams, lashing bridges and cell-guide posts, deck cranes, stacked instanced container slots, a stern house with framed window quads on four tiers, bridge wings, a radar mast with a platform and scanners, a funnel with a cowl, lifeboats, life rafts and a boat deck, winches, bitts, fairleads, capstans, hawse holes with stowed anchors, a rudder and propeller behind the transom, rails, mooring lines in their own mesh; flat decals (windows, doors, seams) are 2-triangle quads; LODs high ~9.6k (container; tanker ~10.9k with no instanced load) / mid ~5.3k / low ~3.9-4.2k / far ~300 triangles), `planeModels.js` (narrow-body jet: lathe fuselage with livery, windows, doors, airfoil wings with panel lines, winglets, nacelles with fan, tail planes, gear, nav lights; LODs high ~7k / mid ~3.7k / low ~2.2k / far ~250), `quayModels.js` (quay slip: kerbs, fenders, bollards, hazard paint, light masts, ship-to-shore crane, container yard; apron: paint, ground power unit, air stairs, baggage tug and carts, cargo loader, fuel truck, cones; baked in world space into one geometry), `vehicleTextures.js` (shared canvas textures: the container atlas [side with wordmark and castings, door end, roof], the hull paint per variant [4096 x 512 on High, 2048 x 512 below; the left half is the -X side and the right half the +X side so the name reads correctly from outside on both], foam, water), `globeVehicles.js` (near / far geometries of the globe ships, planes and trucks: lifted colours and baked light for the unlit marker material), `labels.js` (HTML label placement), `renderPipeline.js` (studio render: tone mapping, in-scene backgrounds, IBL, light rig, shadow map, post-processing tiers, governor), `studioPalette.js` (theme-independent colours, PBR table, lamp gains), `protoKit.js` (building blocks for models, see below), `themeBridge.js` (CSS variables to three.js colours: DOM chrome and the six `--state-*` colours only), `twinStream.js` (SSE client), `webgl.js`
- `src/components/twin/`: chrome: `TwinToolbar` (44 px, role=toolbar), `TwinKpiStrip` (28 px, the only place KPIs live), `TwinStatusBar` (28 px: live pill, sim time, the single "Demo data" chip, quality, pause, legend), `TwinLegend`, `TwinDock` (shell of the Stage and Properties docks; bottom sheet under 768 px), `TwinShortcuts`, `TwinImmersiveChip`, `TwinIcon`/`TwinIconButton`; content: `TwinSearch` (command palette), `TwinTree` (Stage), `TwinBreadcrumb` (inline in the toolbar), `TwinInspector` / `TwinShipmentCard` (Properties tab, one subject), `TwinFeed`, `TwinShipments` (tabs), `TwinFallback` (2D viewport only), `ModeGlyph`
- `src/composables/`: `useTwin` (data, stream, throttled reactive summaries), `useHierarchy` (tree, search index, localised names), `useShipmentText`, `useFactoryText`, `usePanels` (dock/popover/immersive/quality state, persisted as `twin.*`; only written from user events, never from the render loop), `useFocusTrap`

**Dock trucks** (`dockFleet.js`, shared by the factory floor and the campus). Root cause of "the trucks never move": the factory floor and the campus had trailers BAKED INTO their static meshes as scenery (two per building, at fixed docks), the factory stream carries no truck data, and the warehouse's moving trucks have no cargo. Now every truck is a *visit*, a timeline that is a pure function of the clock (no per-frame state: pause / seek / the DEV hooks are exact): the truck drives in along a yard lane (heading west on the factory floor, from the gate on the campus), pulls past its dock, stops 1.2 s, REVERSES in a curve until the trailer's rear meets the dock sill, the leveler plate folds down into a ramp, a dock shuttle (the warehouse AGV model) carries pallets between trailer and building (outbound: staging pad -> ramp -> trailer, inbound: trailer -> ramp -> store; 1.3 s hand-over at each end), the plate stows, the truck pulls forward out of the dock into the other lane and leaves. A dock worker (articulated, mode "guide" while the truck reverses, then "inspect") stands by the door. Trucks use a cutaway trailer (`buildTruck(body, { open: true })`: deck, 1 m side boards, headboard, no roof) so the pallets in them read from above; blue trailer = inbound dock, steel = outbound (legend). Speeds follow the warehouse slide (`TRUCK_SLIDE_DISTANCE` 24 m / `TRUCK_SLIDE_MS` 8 s = 3 m/s average; 5.1 on the lane, 2.25 reversing). Pallets: `buildLoad` instances (carton stacks), counted sequentially each frame (one `InstancedMesh`, no fixed slots), delivered inbound pallets stay at the store ~26 s and fade (the lines use them).
- Factory (`factoryScene.js`): bays are the layout's south docks. Outbound docks are EVENT-DRIVEN: a live `production.pallet_ready` event of the entered factory (`useTwin.onEvent` -> `engine.noteEvent` -> `scene.queuePallet()`) puts a finished pallet on the staging pad (3 places south of the `dock_staging` cell, shown while it waits) and calls a truck for the waiting pallets (>= 6 s apart, a free bay, the next may come once the last starts to pull out); pallets already waiting when the floor opens are seeded from the real pallet count (`sceneBlock().kpis.pallets_shipped` > 0 -> 2). The inbound dock is a regular delivery (`INBOUND_PERIOD` 110 s, 3 pallets to the store beside the dock lane). The south wall is cut open 3 m at each dock, the dock houses have no wall behind their opening (`buildDock(color, { open: true })`), the yard plate grows to carry the two lanes. If a layout has no staging cell the outbound docks become periodic too.
- Campus (`campusScene.js`): two bays per building (its 2nd and last dock; the first is behind the office), all periodic and deterministic (`CAMPUS_PERIOD` 130 s, phases spread evenly so some trucks are mid-visit when the campus opens and two never reach a lane together), AGV and pallets vanish behind the facade (`hideZ`), cars no longer park in the lanes. Trucks are not collision-aware beyond that spacing.
- Debug: `__twin.dock()` (visits with their timeline: arrive / work0 / depart / end seconds, bays, trucks / agvs / pallets drawn), `dockCall(bayId | 'inbound' | 'outbound')` forces a visit now, `dockSeek(bayId, seconds)` jumps the newest visit of a bay to that time (repeatable time sequences), `dockPallet()` queues a pallet like a live event.
- Cost (measured, wro, 1280x900): the fleet adds five instanced meshes (truck in, truck out, leveler, shuttle, pallets). `factoryMeshes` 26 -> 28 and campus meshes 7 -> 11 (campus 6 in a 3-building city); factory High 126.4k -> 121.5k triangles at the home camera (-2 baked trailers, +trucks, +heavier workers; 155k with a truck at each dock and the docks in view), bench High 6.56 -> 6.54 ms, Medium 2.57 -> 2.92, Low 0.87 -> 1.12; campus High 30.2k -> 36.1k triangles, 6.12 -> 6.30 ms, Medium 14.7k -> 17.7k, Low 14.7k -> 17.6k.

**Worker** (`workerModel.js`): a procedural 1.75 m person (~7.5 heads, 0.48 m wide): smooth-shaded overlapping ellipsoids and tapered capsules (thigh, shin, upper arm, forearm), a lathe torso (chest wide, waist narrow, sloping shoulders) with a hi-vis vest shell and reflective bands, boots with soles, gloves with finger hints, ID badge, hard hat / cap, ear defenders, safety glasses, tool belt (technician). ~2.6k triangles on High / Medium and ~1.3k on Low (`buildWorkerGeometry(look, detail)`, two detail geometries swapped on a tier change). Animation is on the GPU, no skinning and no extra draw calls: every vertex carries a joint id (`aJoint` = joint + 16 * kind) and the vertex shader (patched into the standard material and into a custom depth material so the SHADOW follows the pose too, see `createWorkerRig`) bends legs (hip + knee), arms (shoulder + elbow), torso (bob, twist, lean) and head from ONE per-instance vec4 `aAnim` = (walk phase, walk amount, idle mode, seed). Walk phase advances with the interpolated ground speed (`actorTracks` now reports `pose.speed`; one cycle = 1.4 m) so feet do not skate; idle modes: stand (breathing, weight shift, head look), inspect (lean in, look down, hold a part), type (forearms level, fingers tapping: a technician standing at a down machine), guide (right arm waves; the dock worker while a truck reverses). Skin and hair tones are picked per person from the seed in the shader (6 tones each); colours stay role-based (operator dark workwear + white hat + ear defenders, packer green vest + cap, technician safety-yellow coverall + hat + tool belt, warehouse dock worker lime vest). Worker meshes are `userData.noAO` (the animated pose is not in the GTAO gbuffer). Ids, headings, tracks, slots and picking are unchanged (people are not picked).

**City campus** (`campusScene.js`, third scene kind next to the warehouse and factory floors). The city is a UI grouping between the enterprise and its sites, NOT an ISA-95 level: hierarchy and server keep 5 levels; `useHierarchy` builds synthetic `city:<id>` nodes from `GET /api/twin/cities` (search, tree row for multi-building cities, city crumb in the breadcrumb only when the city has several buildings, Properties city branch).

- Flow: globe marker (a city) -> campus (`rig.enterCampus`) -> click a building = SELECT only (outline, Properties, no camera move) -> enter with the Enter button in Properties, the Enter key (not when focus is on a control, like Space) or a double-click (two pointer-ups on the same building within 380 ms; a drag in between breaks the pair) -> building floor. Esc steps back one layer: node focus -> site home -> campus -> globe. `selectNode(siteId)` from the tree, search or breadcrumb opens the campus and selects the building (it never enters); `enterBuilding(siteId)` enters. Single-building cities open a campus too. Rig state: `{ mode: 'globe' | 'region' | 'campus' | 'site', siteId, cityId, siteKind, focusId, tweening }` (in campus `siteId` is null).
- Content (all procedural, no downloads): each building is a simplified volume baked into ONE vertex-coloured static mesh with the roads, markings, parking, cars, trailers at the docks, fences, gate and lamp posts (factory: sawtooth hall, stacks, roof plant, dock doors, office, sign; warehouse: ribbed shed with parapet, roof lights, dock doors, office); footprint by cell count (factory) or rack extents (warehouse); rows of up to 2 buildings, docks facing +Z. Quay and apron come from the city caps (OR of its buildings) through `padProps.js` (the same ship and plane as inside a factory; the loading shipments of every plant of the city feed it). Instanced: trees, lamp heads (bloom), one status beacon per building (green running / red down, from `factoryBlocks` via `engine.setCampusStatus`), invisible pick proxies, two outline rings (selected, hovered: floor frame + roof edge, never a body tint), AO decals on Medium / Low. Labels: building (name + kind) and quay / apron, <= 8 at once.
- Camera: `campusHome()` fits the yard from `scene.getFocus('campus')` (width by aspect, depth after foreshortening), framed ~15% of its width east of centre because the docks cover the right of the stage; `CLAMPS.campus` max 340 (`free` max 400, otherwise the orbit controls clamp the fly-in); a portrait phone cannot fit the whole campus and is clamped to 97% of the max. Far plane 1200 in the campus.
- 2D: `TwinFallback` shows one card per city with its building cards; click selects, double-click or Enter on the selected card (or the Properties button / Enter key) opens the building's schematic / heatmap (`enteredSiteId` in the view); Esc closes it.
- Measured (1440x900, High / Medium / Low): bench 6.2-6.6 ms / 2.3-2.7 ms / 0.65-0.83 ms for the six campuses (the factory floor: 6.5 / 2.4 / 1.0); frame triangles 32-66k High, 24-35k Medium, 14-24k Low (factory ~164k / 86k / 85k); campus scene meshes 7-13 (`__twin.info().campusMeshes`); geometries and textures flat over 10 globe -> campus -> building -> campus -> globe cycles.

**Layout and immersive mode**: toolbar / full-bleed viewport / status bar; docks, the KPI strip and popovers overlay the viewport (they never push it). Immersive is the default on this tab: `DigitalTwin.vue` adds `body.twin-immersive` (hides `.top-nav` and `.filters-bar` through rules in `App.vue`, nothing else) and removes it on unmount; a floating chip and the `F` key restore the header. Stage never opens by itself; Properties opens on a selection and collapses again when it was opened automatically. Shortcuts: F, / or Ctrl+K, Space, S, P, L, ?, 2 / 3, Enter (enter the selected building; skipped when focus is on a control), double-click on a building, Esc (topmost layer first, then focus -> site home -> campus -> globe). Panels are opaque (`--tw-panel`, no blur) and follow the app theme. The 2D fallback reuses the same chrome; `TwinFallback` is only its viewport. `engine.resize()` re-measures the host; render quality is applied through `engine.setQuality?.()` / `getQuality?.()` when the engine has them.

**Rules**

- No per-frame Vue reactivity. State frames (4/s) go straight to the engine; only throttled summaries (<= 1 Hz: KPIs, shipments, factory blocks) and batched events are reactive. Per-frame work is instanced matrix/colour writes only.
- three.js objects live outside Vue: the engine is a plain `let` in the view, never a ref.
- Dispose everything on leave: `engine.dispose()` frees geometries, materials, textures, the WebGL context and every listener; scenes are rebuilt per entry and disposed on exit. Check with `__twin.info()` (geometries/textures/`liveEngines` stay flat over enter/leave cycles). One stream per view: `stop()` closes it on route leave.
- Colours: the 3D viewport is a "studio" render that does NOT follow the app theme (panels do). Scene colours come from `studioPalette.js` constants (never ad-hoc hex in scenes); the only theme-driven colours are the six cell states, read by `themeBridge` from the `--state-*` CSS variables in `App.vue` (same source as the DOM chips and the legend; identical in the three themes). State is shown by the lamp, a base plate (blocked/starved/down/changeover) and the down beacon, never by tinting a whole machine. `applyTheme()` re-tints the state colours. Contrast: muted text must be >= 4.5:1 on its surface in all three themes (use `--text-2` on tinted rows, `color-mix(... var(--text))` for small state colours).
- Andon tower: three lenses per cell (bottom running/idle, middle blocked/starved/changeover, top down); the lit lens carries the `--state-*` colour, the other two a dim version of their own hue. Machine bodies keep neutral paint with a per-class accent that is never a state hue.
- Draw-call budget: globe <= ~60, factory <= ~30 scene meshes (`__twin.info().factoryMeshes`; `drawCalls` is the whole frame incl. shadow, GTAO, bloom). Use InstancedMesh, one per kind. Measured (Phase 5, 1280x900, home camera, a container ship berthed and a plane on the apron): High ~196k triangles / 69 calls / 7.0 ms bench; Medium ~90k / 43 / 2.7 ms; Low ~87k / 30 / 1.2 ms. v6 (ship detail, wide camera, ship + plane): High ~199k / 73 / 6.4-7.6 ms; Medium ~91k / 46 / 3.0 ms; Low ~87k / 33 / 1.2 ms. Globe with 18 injected shipments: High and Medium ~20k triangles far / ~57k zoomed in (near level, 3 draw calls for the vehicles), Low ~20k. Per vehicle at High: ship ~9.6k (container) + ~86 instanced containers, plane ~6.8k, quay + apron statics ~8.0k, worker ~1.1k.
- Vehicle LOD: the ship / plane / truck on the globe have a near level (~1.5-2.5k triangles, camera closer than 2.6 radii) and a far level (~100-300); Low always uses the far level. Globe labels: the selected and hovered site plus the 5 nearest; factory labels: area and line headers, the hovered cell and the selected cell, <= 8 at once.
- Pause (`engine.setPaused`) stops scene motion and ignores incoming positions, but cell states and stock still apply; the camera stays interactive. `prefers-reduced-motion` only makes the control more prominent and turns slides/pulses into cuts; it never auto-pauses.
- 2D fallback parity: everything the 3D view shows must also be readable in `TwinFallback` (cards, line schematic, shipments table incl. the Loading state).
- No emojis; every string via `t()` in both `locales/en.js` and `ja.js`.

**i18n of hierarchy names**: data names stay English in the API (`name`); the client localises them: sites via `twin.city.*` (factory buildings, all 7 ids; the first plant of a city shows as "Plant 1" so it differs from the city name) or `translateWarehouse`, cities via `twin.campus.cityName.*`, areas `twin.area.*`, lines `twin.lineName.*` (+ `{n}`), cell classes `twin.eq.*` (+ `{code}`), categories `categories.*`, products `translateProductName`. Search indexes both the localised label and the English name and is rebuilt on locale change. Events carry ids, never text.

**Render pipeline and quality tiers** (`renderPipeline.js`, owned by the engine)

- Opaque canvas (`alpha:false`); the background is a full-screen gradient mesh inside the scene (studio graphite for sites, radial deep space + additive atmosphere halo for the globe). ACES Filmic tone mapping (`EXPOSURE` in `studioPalette.js`, one constant) and sRGB output. Both render paths tone-map identically: the composer renders linear HDR and `OutputPass` maps once; the direct path maps in the material shaders, which is why the globe's `ShaderMaterial`s include the `tonemapping_fragment` + `colorspace_fragment` chunks (add them to any new shader).
- Lights belong to the pipeline, not to scenes: `RoomEnvironment` IBL (PMREM), a warm key `DirectionalLight` (the only shadow caster), a `HemisphereLight` fill and a rim light. A site scene exposes `bounds` ({minX,maxX,minZ,maxZ,maxY}) so the ONE shadow map is fitted to it, flags `castShadow` on racks/machines/conveyors/props/actors and `receiveShadow` on floors/plates only, and implements `setQualityTier(tier)` (AO decals / blob shadows visibility). Mark translucent or flat overlay meshes `userData.noAO = true` so they stay out of the GTAO gbuffer. `shadowMap.autoUpdate` is false: the map is refreshed at 20 Hz (High) / 10 Hz (Medium) only while not paused, and on site entry / tier change (`pipeline.requestShadowUpdate()` for anything else).
- Tiers: High (composer: RenderPass, half-res GTAO, bloom, OutputPass; shadow 2048; MSAA 4; DPR <= 2; full vehicle detail), Medium (no GTAO; 1024; MSAA 2; DPR <= 1.5; globe density 0.5; AO decals; mid-detail ships and planes, fewer fine parts on the pads), Low (no composer; no shadow map; blob shadows + AO decals; DPR 1; simplest vehicle models, far globe level only). The post-processing modules are `import()`ed on first use (a lazy chunk, never loaded on Low). Auto detects the tier at start (software renderer -> Low; <= 4 cores / <= 4 GB / saveData -> Medium; reduced motion caps at Medium) and a frame-time governor steps down after 30 frames > 50 ms and back up (never above the detected cap) after 5 s < 20 ms with a 30 s cool-down; it is inert after a manual choice. If the composer cannot be created the engine falls back to Low. API: `engine.setQuality(mode)` (auto|high|medium|low, persisted by `usePanels` as `twin.quality`) and `engine.getQuality()` -> `{ mode, tier }`; the status-bar selector drives them.
- Lamps and beacons are unlit materials whose colour is multiplied above 1.0 (`LAMP_GAIN`, `BEACON_GAIN`): only they pass the bloom threshold (0.92). Do not exceed 1.0 on anything else.

**protoKit** (`twin/protoKit.js`, for the model phases)

- `createStudioMaterials()`: PBR materials by class (`paint`, `steel`, `rubber`, `concrete`, `plastic`, `glass`, `make(cls)`, plus `lamp(gain)` and `unlit`); one `dispose()` frees all it made. Classes and values are in `studioPalette.PBR`.
- `mergeColoured([{ geometry, color, matrix? }])`: many geometries into ONE geometry with a vertex `color` attribute (use with `vertexColors: true`); `roundedBox(w, h, d, r)`.
- `buildPrototypes([{ key, geometry, material, count, castShadow, receiveShadow, dynamic }])`: one `InstancedMesh` per prototype with shadow flags set; returns `{ meshes, list, dispose() }`.
- `createTextureSet()`: shared procedural `CanvasTexture`s (`concrete`, `hazard`, `lane`, `gridFade`, `soft('disc'|'square')`), mipmapped, anisotropy 4, cached by name, one `dispose()`. Create per scene entry, dispose with the scene.
- `createFootprintDecals({ texture, capacity })`: one `InstancedMesh` of flat soft quads (AO decals under racks/machines, blob shadows under actors).

**DEV-only `window.__twin`** (only when `import.meta.env.DEV`): `info()` (draw calls of the whole frame, triangles, geometries, textures, liveEngines, `tier`, `mode`, `passes`, `pipeline`), `quality(tier?)` (-> `{ mode, tier }`; with an argument sets the quality), `bench(n, shadows)` (ms/frame, synchronous, not vsync-bound), `pixel(fx, fy)` (mean colour of the last frame at a canvas fraction), `simulateFrames(n, ms)` (feeds the governor), `state()`, `camera()`, `snapshot()` (blank-canvas check: renders over a black clear with the in-scene background hidden, since the canvas is opaque), `goToNode(id, { enter })` (a city id `city:<id>` opens its campus; a site id opens the campus and selects the building unless `enter`), `flyTo(siteId)` (open the campus, then select the building), `flyToCity(cityId)`, `enterBuilding(siteId)` (same path as a double-click), `buildingScreen(siteId)` (client coordinates for a real mouse), `campus()` (buildings, draw calls, pad props), `back()`, `focusPad('berth'|'apron')`, `markerScreen/rackScreen/nodeScreen`, `pickRack/hoverRack`, `racks/vehicles/trucks()`, `factory()` (counts, lamps, people, arms, `padProps`), `injectFactoryFrame(site, fac)`, `injectPadLoading(list)` (pins fake loading shipments on the pads; `null` unpins), `setCamera(pos, target)` (repeatable shots), `injectRacks([[rackId, qty, status]])` (live stock change on the entered warehouse), `injectShipments(n)` (n synthetic globe shipments via the real frame path; `0` removes), `perf(ms)` (avg/p95 frame interval and CPU per tick), `paused()`, `shipments()`, `selected()`, `selectedShipment()`, `hierarchy()`, `stream()`, `feedCount()`, `layout()` (canvas rect, its share of the window, open panels).

## Quick Reference

**Start dev server:** `npm run dev`
**Build for production:** `npm run build`
**Component structure:** Template → Script (Composition API) → Scoped Styles
**Data loading:** loading state → try/catch → finally
**Filters:** Composable → refs → watch for changes
**Keys:** Always use unique IDs, never array index
**API calls:** Centralize in api.js, wrap in try/catch
