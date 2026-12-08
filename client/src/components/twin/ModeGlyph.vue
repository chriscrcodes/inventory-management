<script setup>
// Small filled glyph per transport mode (no emoji: inline SVG). Decorative:
// the mode is always written next to it.
defineProps({
  mode: { type: String, required: true }, // plane | ship | truck
  size: { type: Number, default: 14 },
});
</script>

<template>
  <svg
    class="mode-glyph"
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path
      v-if="mode === 'plane'"
      d="M8 1.2c.7 0 1.2.8 1.2 1.9v3.1l5.3 3.2v1.6L9.2 9.5v2.9l1.7 1.3v1.1L8 14.1l-2.9.7v-1.1l1.7-1.3V9.5L1.5 11V9.4l5.3-3.2V3.1C6.8 2 7.3 1.2 8 1.2z"
    />
    <g v-else-if="mode === 'ship'">
      <path d="M1.5 9.5h13l-2 3.8h-9z" />
      <path d="M4.5 5.5h5.5v3.3H4.5zM6.2 3h2.2v2H6.2z" />
    </g>
    <g v-else>
      <path d="M1 4h8.8v7H1z" />
      <path d="M10.8 6h2.3l2 2.5V11h-4.3z" />
      <circle cx="4" cy="12.4" r="1.6" />
      <circle cx="12.3" cy="12.4" r="1.6" />
    </g>
  </svg>
</template>

<style scoped>
.mode-glyph {
  flex: none;
  vertical-align: -2px;
}
</style>
