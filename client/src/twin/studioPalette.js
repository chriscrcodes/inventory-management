// Studio look of the Digital Twin viewport: constants that do NOT follow the
// app theme (the panels do; the 3D view looks the same in Light, Dark and
// Mission). The only theme-driven colours left in a scene are the cell-state
// colours, which come from the `--state-*` CSS variables (themeBridge) so the
// DOM chips and the 3D lamps share one source.

// One tone-mapping exposure for every scene and for both render paths
export const EXPOSURE = 0.9;
export const ENV_INTENSITY = 0.4; // image-based light (RoomEnvironment)
// Studio rig. The key was 2.4 on paper; measured, that put the 0xb9bdc3 floor
// at sRGB ~210 (brighter than its own albedo), so it is trimmed to ~180.
export const KEY_INTENSITY = 1.7;
export const FILL_INTENSITY = 0.3;
export const RIM_INTENSITY = 0.8;

// Surfaces and materials (sRGB hex)
export const STUDIO = {
  floor: 0xb9bdc3, // matte concrete
  wall: 0xd7dade,
  rackUpright: 0x3f5873,
  rackBeam: 0xd9822b,
  steel: 0xa5adb8,
  safety: 0xe0b52a, // safety yellow: lane lines, forklifts
  active: 0x76b900, // accent for "active" things
  amber: 0xd99a1e, // alert: low / warning
  red: 0xc8453f, // alert: critical / down
  blue: 0x4a7fb5, // inbound docks, links, focus outline
  graphite: 0x2b3038, // cabs, masts, dark parts
  paint: 0xa7afb9, // base of painted machine bodies
  box: 0xc9a46a, // cardboard
};

// Fallback of the `--state-*` variables (App.vue defines them in the three
// themes; these are used only if a variable is missing)
export const STATE_HEX = {
  running: 0x4f9a3a,
  idle: 0x7a8590,
  starved: 0x4a7fb5,
  blocked: 0xc08023,
  down: 0xc0463f,
  changeover: 0x7463a0,
};

// Physically-based parameters by material class
export const PBR = {
  paint: { roughness: 0.45, metalness: 0.3 }, // painted metal
  steel: { roughness: 0.35, metalness: 0.85 }, // bare steel
  rubber: { roughness: 0.9, metalness: 0 },
  concrete: { roughness: 0.9, metalness: 0 },
  plastic: { roughness: 0.55, metalness: 0 },
  // Glass is plain alpha (no transmission: that needs a second scene pass)
  glass: {
    roughness: 0.1,
    metalness: 0,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
  },
};

// Backgrounds drawn inside the scene (the canvas is opaque). Values are the
// colours BEFORE tone mapping, like everything else in the scene.
export const SITE_BG = {
  horizon: 0x9ba1a9, // light graphite where the floor ends
  top: 0x5a606a, // medium graphite overhead
};
export const SPACE_BG = {
  centre: 0x24385a,
  edge: 0x080d17,
};

// Globe: its own palette, independent of the app theme
export const GLOBE = {
  sea: 0x14233a,
  rim: 0x2f5a8f, // fresnel tint toward the silhouette
  land: 0x8593a6, // desaturated slate
  warehouse: 0xd99a1e,
  factory: 0x6fa3d8,
  alert: 0xc8453f,
  lane: 0xcfd8e3,
  vehicle: 0xe6ebf2,
  urgent: 0xd99a1e,
  select: 0x76b900,
  halo: 0x4f86c6, // atmosphere
};

// Lamps are drawn brighter than 1.0 so only they (and the down beacons) pass
// the bloom threshold. The gain is per state because the dim hues (blue,
// violet, red) have a low luminance: this makes every lit state clear the
// 0.92 threshold, except idle, which stays bright but does not glow.
export const LAMP_GAIN = [5, 3.5, 5.5, 4, 7.5, 8]; // by state code 0..5
export const BEACON_GAIN = 7;

const ACES_IN = [
  [0.59719, 0.35458, 0.04823],
  [0.076, 0.90834, 0.01566],
  [0.0284, 0.13383, 0.83777],
];
const ACES_OUT = [
  [1.60475, -0.53108, -0.07367],
  [-0.10208, 1.10813, -0.00605],
  [-0.00327, -0.07276, 1.07602],
];
const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const encode = (c) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

// CPU twin of three's ACESFilmic + sRGB output for one linear colour: the CSS
// colour a pixel of this colour ends up as. Used for the scene-change fade.
export function displayCss(color, exposure = EXPOSURE) {
  let v = [color.r, color.g, color.b].map((x) => (x * exposure) / 0.6);
  v = mul(ACES_IN, v);
  v = v.map((c) => {
    const a = c * (c + 0.0245786) - 0.000090537;
    const b = c * (0.983729 * c + 0.432951) + 0.238081;
    return a / b;
  });
  v = mul(ACES_OUT, v).map((c) =>
    Math.round(255 * encode(Math.min(1, Math.max(0, c)))),
  );
  return `rgb(${v[0]}, ${v[1]}, ${v[2]})`;
}
