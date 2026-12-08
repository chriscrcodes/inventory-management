# Optimization checklist

Read the relevant section when you have the metrics and are reviewing flagged files.

## Performance

- **v-for keys**: missing `:key`, or `:key="index"` on lists that filter, sort or reorder. Use a stable id (`sku`, `id`, `month`).
- **v-if with v-for on one element**: in Vue 3 `v-if` runs first and cannot see the loop variable. Filter in a computed instead.
- **Work in the template**: function calls like `{{ format(x) }}` inside large loops, or `.filter().map()` chains in the template. Move to a computed so it is cached.
- **computed that should not be**: computed with side effects, or one that just forwards another ref.
- **Watchers that refetch**: a `watch` on several filter refs that triggers a full reload. Check whether several refs change together and fire the watcher repeatedly, and whether stale responses can overwrite newer ones (no cancellation or request token).
- **`deep: true`** on large objects, or `watch` where a computed would do.
- **Sequential awaits**: independent `await api.x(); await api.y()` that could run under `Promise.all`.
- **Refetching unchanged data**: reference data (inventory, forecasts) loaded in several views on every mount. Consider a shared cache in a composable.
- **Large reactive arrays**: big read-only lists wrapped in `ref` deep reactivity; `shallowRef` can help when items are never mutated.
- **Heavy components rendered eagerly**: modals or rarely used panels that could be lazy (`defineAsyncComponent`, or `v-if` instead of `v-show`).
- **Route-level code splitting**: views imported statically in `main.js` instead of `() => import(...)`.
- **Leaked listeners/timers**: `addEventListener` or `setInterval` without cleanup in `onUnmounted`.
- **Console logging in render paths**: `console.log` inside formatters or computeds runs on every render.

## Reuse

- **Same helper in several files**: the script lists function names defined in more than one file. Typical candidates are `formatDate`, status-to-CSS-class mappers, and currency formatting. Existing shared code lives in `client/src/utils/` and `client/src/composables/`; prefer extending those over new folders.
- **Repeated load pattern**: every view does `loading`/`error` refs, an `async load()` and a `watch` on the filters. A `useFilteredData(fetcher)` style composable would remove it.
- **Repeated markup**: status badges, KPI cards, card+table shells, empty states, and the page header/title block recur across views. Extract only when the markup is truly the same (at least two real call sites).
- **Repeated modal shell**: the detail modals share overlay, close button and header structure.
- **Duplicated CSS**: the same `.card`, `.badge`, `.table` rules copied into scoped styles; the design system says shared styles live in `App.vue`.
- **Prop drilling or event chains** more than two levels deep: consider a composable with shared state (as `useFilters` does).
- **Giant components**: more than about 600 lines, or a `setup()` mixing unrelated concerns. Propose a split along concern lines (data loading, derived data, presentation), naming the pieces.

## What is usually fine here

- Small lists (the mock data has tens of rows): do not chase micro-optimizations.
- Singleton refs in `useFilters`: intentional shared state.
- In-memory backend with no pagination: out of scope for frontend component review.
