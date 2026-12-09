import {
  BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedMesh,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { PBR, STUDIO } from "./studioPalette.js";

// Building blocks shared by the scene builders (warehouse, factory, pads and,
// in the next phases, the detailed models). Everything is procedural: no
// glTF, no downloads.
//
//   createStudioMaterials()  PBR materials by class (paint, steel, rubber ...)
//   mergeColoured(parts)     many geometries -> ONE geometry with vertex colours
//   roundedBox(w, h, d, r)   a box with softened edges
//   buildPrototypes(defs)    one InstancedMesh per prototype, shadow flags set,
//                            with one dispose() for all of them
//   createTextureSet()       shared procedural CanvasTextures, disposed together

// ---- materials -----------------------------------------------------------------
// Each factory call returns a NEW material tracked by the set (so a scene can
// free everything it made with one dispose()). `vertexColors: true` is the
// usual option for merged prototypes (see mergeColoured).
export function createStudioMaterials() {
  const made = [];
  const track = (m) => {
    made.push(m);
    return m;
  };
  const byClass = (cls, params = {}) => {
    const base = PBR[cls];
    if (!base) throw new Error(`Unknown material class: ${cls}`);
    return track(
      new MeshStandardMaterial({ color: 0xffffff, ...base, ...params }),
    );
  };
  return {
    // Generic: any class of the PBR table
    make: byClass,
    paint: (params) => byClass("paint", params),
    steel: (params) => byClass("steel", params),
    rubber: (params) => byClass("rubber", params),
    concrete: (params) => byClass("concrete", params),
    plastic: (params) => byClass("plastic", params),
    glass: (params) => byClass("glass", params),
    // Emissive lamp: an unlit material whose colour is multiplied above 1.0,
    // which is what lets the bloom pass pick it up (and only it)
    lamp: (gain = 3.5, params) => {
      const m = track(new MeshBasicMaterial(params));
      m.color.setScalar(gain);
      return m;
    },
    unlit: (params) => track(new MeshBasicMaterial(params)),
    dispose() {
      for (const m of made) m.dispose();
      made.length = 0;
    },
  };
}

// ---- geometry --------------------------------------------------------------------
export const roundedBox = (w, h, d, radius = 0.04, segments = 2) =>
  new RoundedBoxGeometry(
    w,
    h,
    d,
    segments,
    Math.min(radius, w / 2, h / 2, d / 2),
  );

// Merge parts into one BufferGeometry with a per-vertex `color` attribute (use
// with a material that has `vertexColors: true`). `parts`: [{ geometry, color,
// matrix? }]; geometries are cloned (the inputs stay usable) and only
// position + normal survive, so mixed primitives always merge. The colour is a
// hex number or a Color, in the same sRGB sense as Color.set().
export function mergeColoured(parts) {
  const tmp = new Color();
  const list = parts.map(({ geometry, color, matrix }) => {
    // Primitives differ in indexing and extra attributes: normalise both
    let g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    for (const name of Object.keys(g.attributes)) {
      if (name !== "position" && name !== "normal") g.deleteAttribute(name);
    }
    if (matrix) g.applyMatrix4(matrix);
    const n = g.attributes.position.count;
    tmp.set(color);
    const rgb = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) tmp.toArray(rgb, i * 3);
    g.setAttribute("color", new Float32BufferAttribute(rgb, 3));
    return g;
  });
  const merged = mergeGeometries(list, false) || new BufferGeometry();
  for (const g of list) g.dispose();
  return merged;
}

// ---- instanced prototypes -------------------------------------------------------------
// defs: [{ key, geometry, material, count, castShadow = true, receiveShadow =
// false, dynamic = false, cull = false, ownsMaterial = false }].
// Returns { meshes: {key: InstancedMesh}, list, dispose() }. Instance bounds
// are not tracked by three.js, so culling is off unless asked for.
export function buildPrototypes(defs) {
  const meshes = {};
  const list = [];
  const owned = [];
  for (const def of defs) {
    const mesh = new InstancedMesh(
      def.geometry,
      def.material,
      Math.max(1, def.count),
    );
    mesh.count = def.count;
    mesh.castShadow = def.castShadow ?? true;
    mesh.receiveShadow = def.receiveShadow ?? false;
    mesh.frustumCulled = def.cull ?? false;
    if (def.dynamic) mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.name = def.key;
    meshes[def.key] = mesh;
    list.push(mesh);
    owned.push(def);
  }
  return {
    meshes,
    list,
    dispose() {
      for (const mesh of list) mesh.dispose(); // instance buffers
      for (const def of owned) {
        def.geometry.dispose();
        if (def.ownsMaterial) def.material.dispose();
      }
      list.length = 0;
      owned.length = 0;
    },
  };
}

// ---- procedural textures ----------------------------------------------------------------
const makeCanvas = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
};

// Small deterministic generator so a texture looks the same on every entry
const rng = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

const smooth = (a, b, x) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

// Shared textures of one scene (created lazily, cached by name, mipmapped,
// anisotropy 4). dispose() frees them all.
export function createTextureSet() {
  const cache = new Map();

  const finish = (canvas, { repeat = false } = {}) => {
    const t = new CanvasTexture(canvas);
    t.colorSpace = SRGBColorSpace;
    t.generateMipmaps = true;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 4;
    if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
    return t;
  };
  const once = (name, build) => {
    let t = cache.get(name);
    if (!t) {
      t = build();
      cache.set(name, t);
    }
    return t;
  };

  return {
    // Light concrete with speckle and expansion joints on the tile edges
    // (tile = 6 m when repeated every 6 m). Multiplies the material colour.
    concrete: () =>
      once("concrete", () => {
        const [c, g] = makeCanvas(512, 512);
        g.fillStyle = "#f1f2f4";
        g.fillRect(0, 0, 512, 512);
        const r = rng(7);
        for (let i = 0; i < 5200; i++) {
          const v = 200 + Math.floor(r() * 55);
          g.fillStyle = `rgba(${v},${v},${v + 2},${0.1 + r() * 0.3})`;
          const s = 1 + Math.floor(r() * 3);
          g.fillRect(r() * 512, r() * 512, s, s);
        }
        // Broad soft blotches: large-scale tonal variation
        for (let i = 0; i < 18; i++) {
          const x = r() * 512;
          const y = r() * 512;
          const rad = 50 + r() * 90;
          const grad = g.createRadialGradient(x, y, 0, x, y, rad);
          const v = r() < 0.5 ? 0 : 255;
          grad.addColorStop(0, `rgba(${v},${v},${v},0.025)`);
          grad.addColorStop(1, `rgba(${v},${v},${v},0)`);
          g.fillStyle = grad;
          g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        }
        // Expansion joints: a dark line along two tile edges
        g.fillStyle = "rgba(70,74,82,0.55)";
        g.fillRect(0, 0, 512, 3);
        g.fillRect(0, 0, 3, 512);
        return finish(c, { repeat: true });
      }),

    // Yellow / black stripes at 45 degrees; seamless (period divides the tile)
    hazard: () =>
      once("hazard", () => {
        const size = 256;
        const [c, g] = makeCanvas(size, size);
        g.fillStyle = "#1d2024";
        g.fillRect(0, 0, size, size);
        g.fillStyle = `#${new Color(STUDIO.safety).getHexString("srgb")}`;
        const period = size / 4;
        for (let i = -size; i < size * 2; i += period) {
          g.beginPath();
          g.moveTo(i, 0);
          g.lineTo(i + period / 2, 0);
          g.lineTo(i + period / 2 - size, size);
          g.lineTo(i - size, size);
          g.closePath();
          g.fill();
        }
        return finish(c, { repeat: true });
      }),

    // Dashed centre line (x = across, y = along; repeat along the length)
    lane: () =>
      once("lane", () => {
        const [c, g] = makeCanvas(64, 256);
        g.clearRect(0, 0, 64, 256);
        g.fillStyle = `#${new Color(STUDIO.safety).getHexString("srgb")}`;
        g.fillRect(24, 16, 16, 128);
        return finish(c, { repeat: true });
      }),

    // Floor grid that fades out radially (alpha), for the centre of a scene
    gridFade: () =>
      once("gridFade", () => {
        const size = 512;
        const [c, g] = makeCanvas(size, size);
        g.strokeStyle = "rgba(255,255,255,0.9)";
        g.lineWidth = 1.5;
        const cells = 16;
        for (let i = 0; i <= cells; i++) {
          const p = (i / cells) * size;
          g.beginPath();
          g.moveTo(p, 0);
          g.lineTo(p, size);
          g.moveTo(0, p);
          g.lineTo(size, p);
          g.stroke();
        }
        g.globalCompositeOperation = "destination-in";
        const fade = g.createRadialGradient(256, 256, 40, 256, 256, 256);
        fade.addColorStop(0, "rgba(0,0,0,1)");
        fade.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = fade;
        g.fillRect(0, 0, size, size);
        return finish(c);
      }),

    // Soft black alpha shape for contact shadows: 'disc' (blob under an actor)
    // or 'square' (ambient-occlusion decal under a rack / machine)
    soft: (shape = "disc") =>
      once(`soft:${shape}`, () => {
        const size = 128;
        const [c, g] = makeCanvas(size, size);
        const img = g.createImageData(size, size);
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const nx = ((x + 0.5) / size) * 2 - 1;
            const ny = ((y + 0.5) / size) * 2 - 1;
            // Distance to the shape's edge, 0 inside .. 1 at the border
            const d =
              shape === "disc"
                ? Math.hypot(nx, ny)
                : Math.max(Math.abs(nx), Math.abs(ny));
            const a = 1 - smooth(shape === "disc" ? 0.15 : 0.35, 1, d);
            const i = (y * size + x) * 4;
            img.data[i + 3] = Math.round(255 * a);
          }
        }
        g.putImageData(img, 0, 0);
        return finish(c);
      }),

    get count() {
      return cache.size;
    },
    dispose() {
      for (const t of cache.values()) t.dispose();
      cache.clear();
    },
  };
}

// ---- contact decals -----------------------------------------------------------------------
// ONE InstancedMesh of flat quads with a soft alpha texture, drawn on the floor:
// blob shadows under moving actors (Low tier, replaces the shadow map) and
// ambient-occlusion decals under racks / machines (Medium and Low, where GTAO
// is off). `write(i, x, z, w, d, heading)` places one, `commit(n)` sets the
// count. Hidden from the AO gbuffer (userData.noAO).
export function createFootprintDecals({
  texture,
  capacity,
  opacity = 0.4,
  y = 0.02,
  order = 1,
}) {
  const geometry = new PlaneGeometry(1, 1);
  geometry.rotateX(-Math.PI / 2);
  const material = new MeshBasicMaterial({
    map: texture,
    color: 0x000000,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const mesh = new InstancedMesh(geometry, material, Math.max(1, capacity));
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.userData.noAO = true;
  mesh.visible = false;
  const m4 = new Matrix4();
  const pos = new Vector3();
  const scl = new Vector3();
  const q = new Quaternion();
  const UP = new Vector3(0, 1, 0);
  return {
    mesh,
    capacity: Math.max(1, capacity),
    write(i, x, z, w, d, heading = 0) {
      q.setFromAxisAngle(UP, heading);
      mesh.setMatrixAt(i, m4.compose(pos.set(x, y, z), q, scl.set(w, 1, d)));
    },
    commit(n) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
