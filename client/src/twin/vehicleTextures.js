import {
  CanvasTexture,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";
import { rng } from "./shapes.js";

// Shared procedural textures for the ship, the quay and the water (the hull is
// 4096 x 512 (2048 on Medium / Low), the others <= 256 px, mipmapped, drawn once per scene entry, disposed with the
// scene). They only MULTIPLY (container, hull) or are alpha masks (foam,
// water), so the vertex colours stay the paint.
//
//   container  atlas: side, door end, roof (tints with the instance colour)
//   hull       paint bands, plating, name, draught marks, thruster, rust (per variant)
//   foam       soft speckled streak (alpha), repeats along V
//   water      dark basin gradient with soft ripples, fading out along V

const canvas = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
};

export function createVehicleTextures() {
  const cache = new Map();
  const finish = (c, { repeat = false, color = true } = {}) => {
    const t = new CanvasTexture(c);
    if (color) t.colorSpace = SRGBColorSpace;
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
    // 256 x 64 atlas of ONE container: u 0-0.5 the side (corrugation, corner
    // castings, a dark wordmark and a box number), u 0.5-0.75 the door end
    // (two doors, locking bars, handles, hinges), u 0.75-1 the roof / floor.
    // It only darkens, so the instance colour stays the paint. The model remaps
    // the uv of each box face to its region (see containerGeometry in padProps).
    container: () =>
      once("container", () => {
        const [c, g] = canvas(256, 64);
        g.fillStyle = "#ffffff";
        g.fillRect(0, 0, 256, 64);
        const r = rng(11);
        // -- side: ribs (one rib = 3 px), top / bottom rails, castings
        for (let x = 6; x < 122; x += 3) {
          g.fillStyle = "rgba(0,0,0,0.17)";
          g.fillRect(x, 5, 1, 54);
          g.fillStyle = "rgba(255,255,255,0.35)";
          g.fillRect(x + 1, 5, 1, 54);
        }
        g.fillStyle = "rgba(0,0,0,0.34)";
        g.fillRect(0, 0, 128, 5);
        g.fillRect(0, 59, 128, 5);
        g.fillRect(0, 0, 6, 64);
        g.fillRect(122, 0, 6, 64);
        g.fillStyle = "rgba(0,0,0,0.5)"; // corner castings
        for (const [x, y] of [
          [0, 0],
          [118, 0],
          [0, 58],
          [118, 58],
        ])
          g.fillRect(x, y, 10, 6);
        // Wordmark and box number: dark only (a multiply texture cannot be
        // lighter than the paint)
        g.fillStyle = "rgba(0,0,0,0.5)";
        g.font = "bold 13px Helvetica, Arial, sans-serif";
        g.textBaseline = "middle";
        g.fillText("CATALYST", 14, 20);
        g.fillRect(14, 28, 52, 2);
        g.font = "7px Helvetica, Arial, sans-serif";
        g.fillText("CTLU 4821907 2", 84, 52);
        // Weathering: scuffs and rust runs
        for (let i = 0; i < 90; i++) {
          g.fillStyle = `rgba(60,30,10,${0.03 + r() * 0.09})`;
          g.fillRect(10 + r() * 108, 6 + r() * 50, 1 + r() * 4, 1 + r() * 7);
        }
        // -- door end (64 px square at x 128): frame, two doors, 4 bars each
        g.fillStyle = "rgba(0,0,0,0.36)";
        g.fillRect(128, 0, 64, 5);
        g.fillRect(128, 59, 64, 5);
        g.fillRect(128, 0, 5, 64);
        g.fillRect(187, 0, 5, 64);
        g.fillRect(159, 5, 2, 54); // centre seam between the doors
        for (let k = 0; k < 4; k++) {
          for (const x0 of [137, 168]) {
            const x = x0 + k * 5.5;
            g.fillStyle = "rgba(0,0,0,0.42)";
            g.fillRect(x, 7, 1.5, 50);
            g.fillStyle = "rgba(255,255,255,0.3)";
            g.fillRect(x + 1.5, 7, 1, 50);
          }
        }
        g.fillStyle = "rgba(0,0,0,0.55)"; // handles and cam keepers
        for (const x of [143, 153, 166, 176]) g.fillRect(x, 28, 3, 7);
        for (const y of [10, 52]) {
          g.fillRect(137, y, 6, 3);
          g.fillRect(177, y, 6, 3);
        }
        g.fillStyle = "rgba(0,0,0,0.5)";
        g.fillRect(150, 44, 9, 7); // data plate
        g.fillStyle = "rgba(0,0,0,0.5)";
        for (const [x, y] of [
          [128, 0],
          [186, 0],
          [128, 58],
          [186, 58],
        ])
          g.fillRect(x, y, 6, 6);
        // -- roof / floor: lengthwise ribs
        for (let y = 6; y < 58; y += 3) {
          g.fillStyle = "rgba(0,0,0,0.13)";
          g.fillRect(192, y, 64, 1);
        }
        g.fillStyle = "rgba(0,0,0,0.3)";
        g.fillRect(192, 0, 64, 4);
        g.fillRect(192, 60, 64, 4);
        return finish(c);
      }),

    // The ship's hull paint, in the texture (variant: "container" | "tanker").
    // `wide` 4096 x 512, else 2048 x 512, over (2 sides x the length) x (3.2 m of
    // height). The left half is the -X side (u = 0.5 t, stern -> bow), the right
    // half the +X side (u = 0.5 + 0.5 (1 - t), so the name reads left to right
    // from outside on both sides); v = height / 3.2. The lower hull (below 1.85 m,
    // v < 0.578) carries the antifouling, boot-top and dark topside colours (the
    // vertex colour is white there) so the name, draught marks, load line, bow
    // thruster, scuffs and rust can be painted in any colour; above it the
    // texture only darkens (plating, rust streaks) over the vertex colours of the
    // topside bands. Each half is squeezed 2:1 (or 4:1) horizontally, so lettering
    // and rings are drawn through a compensating x scale.
    hull: (variant = "container", wide = true) =>
      once(`hull:${variant}:${wide}`, () => {
        const W = wide ? 4096 : 2048;
        const H = 512;
        const half = W / 2;
        const PPM = H / 3.2; // px per metre of height
        const Y = (h) => H - h * PPM; // canvas y of a height
        const SX = half / 15 / PPM; // x scale that makes a shape round again
        const [c, g] = canvas(W, H);
        const r = rng(variant === "tanker" ? 71 : 23);
        const top = variant === "tanker" ? "#3a2523" : "#1f2a37";
        const split = 1.85;
        // Upper area: white (multiply); lower: the paint bands
        g.fillStyle = "#f6f6f6";
        g.fillRect(0, 0, W, H);
        const band = (h0, h1, col) => {
          g.fillStyle = col;
          g.fillRect(0, Y(h1), W, Y(h0) - Y(h1));
        };
        band(0, 0.5, "#9c3a2b");
        band(0.5, 0.58, "#56211d");
        band(0.58, split, top);
        // Plating over both halves: strakes (every 0.3 m) with staggered butt
        // seams every ~2 m, plate tone changes and weld highlights
        const strake = 0.3 * PPM;
        const plate = (half / 15) * 2;
        for (let row = 0; Y(0) - row * strake > 0; row++) {
          const y0 = Y(0) - (row + 1) * strake;
          const off = ((row * 137) % plate) + plate * 0.2;
          for (let x = -off; x < W; x += plate) {
            g.fillStyle = `rgba(0,0,0,${0.03 + r() * 0.05})`;
            g.fillRect(Math.max(0, x), y0, Math.min(plate, W - x), strake);
            g.fillStyle = "rgba(0,0,0,0.26)"; // butt seam
            g.fillRect(x, y0, 1.5 * SX + 0.5, strake);
            g.fillStyle = "rgba(255,255,255,0.10)"; // weld bead highlight
            g.fillRect(x + 1.5 * SX + 0.5, y0, SX + 0.5, strake);
          }
          g.fillStyle = "rgba(0,0,0,0.30)"; // strake seam
          g.fillRect(0, y0, W, 1.5);
          g.fillStyle = "rgba(255,255,255,0.09)";
          g.fillRect(0, y0 + 1.5, W, 1);
        }
        // Marks, per side. `at(t, fn)` runs fn in a frame centred on station t
        // (0 stern, 1 bow) with the x scale compensated; `run` lays a text
        // from station t0 toward the bow and returns nothing.
        const side = (x0, flip) => {
          const at = (t, fn) => {
            g.save();
            g.translate(x0 + (flip ? 1 - t : t) * half, 0);
            g.scale(SX, 1);
            fn();
            g.restore();
          };
          const run = (t0, text, h, font, spacing) => {
            g.font = font;
            if ("letterSpacing" in g) g.letterSpacing = spacing;
            const w = g.measureText(text).width * SX;
            g.save();
            // On the flipped side the text reads toward the stern, so it
            // starts at the far end of the run
            g.translate(x0 + (flip ? (1 - t0) * half - w : t0 * half), 0);
            g.scale(SX, 1);
            g.textAlign = "left";
            g.fillStyle = "rgba(240,240,236,0.95)";
            g.fillText(text, 0, Y(h));
            g.restore();
            if ("letterSpacing" in g) g.letterSpacing = "0px";
          };
          g.textBaseline = "middle";
          run(
            0.56,
            "CATALYST",
            1.4,
            "bold 78px Helvetica, Arial, sans-serif",
            "8px",
          );
          run(
            0.56,
            "SHENZHEN",
            1.0,
            "bold 30px Helvetica, Arial, sans-serif",
            "3px",
          );
          // Draught marks: a numeral every 0.2 m from the keel, at both ends
          g.font = "bold 17px Helvetica, Arial, sans-serif";
          g.textAlign = "center";
          for (const t of [0.035, 0.965])
            for (let k = 1; k <= 6; k++) {
              const h = 0.1 + k * 0.2;
              at(t, () => {
                g.fillStyle = "rgba(245,245,240,0.92)";
                g.fillText(String(k * 2), 0, Y(h));
                g.fillRect(-12, Y(h - 0.1) - 1, 24, 2);
              });
            }
          g.textAlign = "left";
          // Load line: a ring with a bar and the authority letters
          at(0.43, () => {
            g.strokeStyle = "rgba(245,245,240,0.9)";
            g.fillStyle = "rgba(245,245,240,0.9)";
            g.lineWidth = 4;
            g.beginPath();
            g.arc(0, Y(1.0), 26, 0, Math.PI * 2);
            g.stroke();
            g.fillRect(-38, Y(1.0) - 2, 76, 4);
            for (let k = 0; k < 4; k++)
              g.fillRect(36 + k * 22, Y(1.0 + 0.02 * k) - 2, 18, 4);
            g.font = "bold 14px Helvetica, Arial, sans-serif";
            g.fillText("LR", 44, Y(0.82));
          });
          // Bow thruster tunnel: a dark disc with a grille
          at(0.86, () => {
            g.fillStyle = "rgba(8,10,14,0.92)";
            g.beginPath();
            g.arc(0, Y(0.9), 30, 0, Math.PI * 2);
            g.fill();
            g.strokeStyle = "rgba(120,130,140,0.55)";
            g.lineWidth = 2;
            for (let k = -2; k <= 2; k++) {
              g.beginPath();
              g.moveTo(-26, Y(0.9) + k * 10);
              g.lineTo(26, Y(0.9) + k * 10);
              g.stroke();
            }
          });
          // Pilot door
          at(0.3, () => {
            g.strokeStyle = "rgba(230,200,60,0.85)";
            g.lineWidth = 3;
            g.strokeRect(-16, Y(1.7), 32, 0.5 * PPM);
          });
        };
        side(0, false);
        side(half, true);
        // Scuffs and rubbing from the fenders around the waterline
        for (let i = 0; i < 260; i++) {
          const y = Y(0.35 + r() * 0.75);
          g.fillStyle = `rgba(${r() < 0.5 ? "20,16,14" : "150,140,130"},${0.05 + r() * 0.12})`;
          g.fillRect(r() * W, y, (10 + r() * 60) * SX, 1 + r() * 5);
        }
        // Waterline stain
        const wl = Y(0.5);
        const stain = g.createLinearGradient(0, wl - 18, 0, wl + 34);
        stain.addColorStop(0, "rgba(0,0,0,0)");
        stain.addColorStop(0.35, "rgba(25,18,10,0.45)");
        stain.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = stain;
        g.fillRect(0, wl - 18, W, 52);
        // Rust streaks running down from the scuppers, chocks and sheer line
        for (let i = 0; i < 200; i++) {
          const x = r() * W;
          const y0 = Y(2.2 + r() * 0.9);
          const len = 30 + r() * 150;
          const grd = g.createLinearGradient(0, y0, 0, y0 + len);
          grd.addColorStop(0, `rgba(120,64,34,${0.22 + r() * 0.25})`);
          grd.addColorStop(1, "rgba(120,64,34,0)");
          g.fillStyle = grd;
          g.fillRect(x, y0, (1.5 + r() * 3.5) * SX + 0.7, len);
        }
        // Large soft weathering patches
        for (let i = 0; i < 100; i++) {
          g.fillStyle = `rgba(0,0,0,${0.025 + r() * 0.05})`;
          g.fillRect(r() * W, r() * H, (30 + r() * 140) * SX, 6 + r() * 24);
        }
        return finish(c);
      }),

    // 128 x 128 alpha mask: soft across (u), speckled along (v)
    foam: () =>
      once("foam", () => {
        const [c, g] = canvas(128, 128);
        const img = g.createImageData(128, 128);
        const r = rng(5);
        const noise = new Float32Array(128 * 128);
        for (let i = 0; i < noise.length; i++) noise[i] = r();
        for (let y = 0; y < 128; y++)
          for (let x = 0; x < 128; x++) {
            const u = (x + 0.5) / 128;
            const across = Math.exp(-Math.pow((u - 0.5) / 0.22, 2));
            // Wrapped average of 3 noise samples = soft clumps that tile along y
            const n =
              (noise[y * 128 + x] +
                noise[((y + 5) % 128) * 128 + ((x + 7) % 128)] +
                noise[((y + 11) % 128) * 128 + ((x + 3) % 128)]) /
              3;
            const a = Math.min(1, across * (0.35 + n * 1.1));
            const i = (y * 128 + x) * 4;
            img.data[i] = img.data[i + 1] = 255;
            img.data[i + 2] = 255;
            img.data[i + 3] = Math.round(a * 255 * (n > 0.4 ? 1 : 0.55));
          }
        g.putImageData(img, 0, 0);
        return finish(c, { repeat: true });
      }),

    // 64 x 256: u across the basin (darker toward both quay walls), v along
    // it (alpha fades to 0 at the open end so the channel dissolves)
    water: () =>
      once("water", () => {
        const [c, g] = canvas(64, 256);
        const img = g.createImageData(64, 256);
        const r = rng(31);
        for (let y = 0; y < 256; y++)
          for (let x = 0; x < 64; x++) {
            const u = (x + 0.5) / 64;
            const v = y / 255; // 0 at the quay end, 1 at the open end
            const edge = Math.pow(Math.abs(u - 0.5) * 2, 2.2);
            const ripple =
              0.5 + 0.5 * Math.sin(y * 0.55 + Math.sin(x * 0.4) * 1.3);
            const lum = 1 - edge * 0.38 - v * 0.1 + (ripple - 0.5) * 0.06;
            const i = (y * 64 + x) * 4;
            img.data[i] = Math.round(20 * lum + r() * 2);
            img.data[i + 1] = Math.round(50 * lum + r() * 2);
            img.data[i + 2] = Math.round(66 * lum + r() * 2);
            img.data[i + 3] = Math.round(
              255 *
                (0.8 - 0.06 * edge) *
                (1 - Math.pow(Math.max(0, (v - 0.72) / 0.28), 1.6)),
            );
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
