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

- `src/twin/`: `engine.js` (renderer, picking, scene swap, pause, DEV hook), `cameraRig.js` (all camera moves, `goTo(node)`), `globe.js` + `landMask.js` + `geo.js` (dotted globe, site markers), `shipments.js` + `routes.js` (cargo vehicles and lanes on the globe), `warehouseScene.js` + `liveActors.js` (warehouse floor, forklifts, trucks), `factoryScene.js` + `actorTracks.js` + `padProps.js` (factory floor: cells, arms, conveyors, workers, quay/apron props), `labels.js` (HTML label placement), `themeBridge.js` (CSS variables to three.js colours), `twinStream.js` (SSE client), `webgl.js`
- `src/components/twin/`: `TwinHud`, `TwinSearch`, `TwinTree`, `TwinBreadcrumb`, `TwinInspector`, `TwinShipments`, `TwinShipmentCard`, `TwinFeed`, `TwinFallback` (2D), `ModeGlyph`
- `src/composables/`: `useTwin` (data, stream, throttled reactive summaries), `useHierarchy` (tree, search index, localised names), `useShipmentText`, `useFactoryText`

**Rules**

- No per-frame Vue reactivity. State frames (4/s) go straight to the engine; only throttled summaries (<= 1 Hz: KPIs, shipments, factory blocks) and batched events are reactive. Per-frame work is instanced matrix/colour writes only.
- three.js objects live outside Vue: the engine is a plain `let` in the view, never a ref.
- Dispose everything on leave: `engine.dispose()` frees geometries, materials, textures, the WebGL context and every listener; scenes are rebuilt per entry and disposed on exit. Check with `__twin.info()` (geometries/textures/`liveEngines` stay flat over enter/leave cycles). One stream per view: `stop()` closes it on route leave.
- Colours only through `themeBridge` (never hard-coded hex in scenes); `applyTheme()` re-tints instance colours. Contrast: muted text must be >= 4.5:1 on its surface in all three themes (use `--text-2` on tinted rows, `color-mix(... var(--text))` for small state colours).
- Draw-call budget: globe <= ~60, factory <= ~22 (`__twin.info().factoryMeshes`). Use InstancedMesh, one per kind.
- Pause (`engine.setPaused`) stops scene motion and ignores incoming positions, but cell states and stock still apply; the camera stays interactive. `prefers-reduced-motion` only makes the control more prominent and turns slides/pulses into cuts; it never auto-pauses.
- 2D fallback parity: everything the 3D view shows must also be readable in `TwinFallback` (cards, line schematic, shipments table incl. the Loading state).
- No emojis; every string via `t()` in both `locales/en.js` and `ja.js`.

**i18n of hierarchy names**: data names stay English in the API (`name`); the client localises them: sites via `twin.city.*` (factories) or `translateWarehouse`, areas `twin.area.*`, lines `twin.lineName.*` (+ `{n}`), cell classes `twin.eq.*` (+ `{code}`), categories `categories.*`, products `translateProductName`. Search indexes both the localised label and the English name and is rebuilt on locale change. Events carry ids, never text.

**DEV-only `window.__twin`** (only when `import.meta.env.DEV`): `info()` (draw calls, geometries, textures, liveEngines), `state()`, `camera()`, `snapshot()` (blank-canvas check), `goToNode(id)`, `flyTo(id)`, `back()`, `focusPad('berth'|'apron')`, `markerScreen/rackScreen/nodeScreen`, `pickRack/hoverRack`, `racks/vehicles/trucks()`, `factory()` (counts, lamps, people, arms, `padProps`), `injectFactoryFrame(site, fac)`, `injectPadLoading(list)` (pins fake loading shipments on the pads; `null` unpins), `injectShipments(n)` (n synthetic globe shipments via the real frame path; `0` removes), `perf(ms)` (avg/p95 frame interval and CPU per tick), `paused()`, `shipments()`, `selected()`, `selectedShipment()`, `hierarchy()`, `stream()`, `feedCount()`.

## Quick Reference

**Start dev server:** `npm run dev`
**Build for production:** `npm run build`
**Component structure:** Template → Script (Composition API) → Scoped Styles
**Data loading:** loading state → try/catch → finally
**Filters:** Composable → refs → watch for changes
**Keys:** Always use unique IDs, never array index
**API calls:** Centralize in api.js, wrap in try/catch
