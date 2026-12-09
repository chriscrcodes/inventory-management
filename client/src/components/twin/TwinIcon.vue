<script setup>
// Stroke icons of the twin chrome (24 px grid, drawn at 16 px). Decorative:
// the button that holds one always carries the accessible name.
defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 16 },
});

const PATHS = {
  stage: "M4 4h6v5H4zM14 11h6v4h-6zM14 17h6v4h-6zM7 9v10M7 13h7M7 19h7",
  props: "M4 7h9M17 7h3M4 17h3M11 17h9M13 5h4v4h-4zM7 15h4v4H7z",
  feed: "M3 12h4l3-8 4 16 3-8h4",
  ship: "M3 6h11v10H3zM14 10h4l3 3v3h-7M5.5 19a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M15.5 19a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
  legend: "M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h11",
  kpi: "M5 20v-9M12 20V5M19 20v-6",
  panels: "M3 5h18v14H3zM9 5v14",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  compress: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  search: "M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-4-4",
  pause: "M8 5v14M16 5v14",
  play: "M7 4l13 8-13 8z",
  reset: "M3 11l9-8 9 8M5 10v10h14V10",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  close: "M6 6l12 12M18 6L6 18",
  info: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8h.01",
  chevron: "M9 6l6 6-6 6",
  ellipsis: "M5 12h.01M12 12h.01M19 12h.01",
  check: "M5 12l5 5 9-10",
};
</script>

<template>
  <svg
    class="twin-icon"
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    fill="none"
    stroke="currentColor"
    :stroke-width="name === 'more' || name === 'ellipsis' ? 3 : 1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="PATHS[name]" />
  </svg>
</template>

<style scoped>
.twin-icon {
  flex: none;
}
</style>
