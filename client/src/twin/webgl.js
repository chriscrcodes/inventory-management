// Cheap WebGL capability probe that does not touch three.js, so the fallback
// path never loads or runs any 3D code (and logs no WebGL errors).
export function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    if (!gl) return false;
    // Release the probe context right away (browsers cap live contexts)
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
