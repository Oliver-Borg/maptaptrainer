import type { GeoProjection } from "d3-geo";
import { DETAIL_UNIT, DetailTiles } from "./tiles";

/**
 * Draws an equirectangular satellite texture as an orthographic globe with WebGL2.
 * The fragment shader inverts the same projection d3-geo's geoOrthographic uses
 * (rotate [λ, φ], scale, translate), so vector overlays drawn by d3 line up exactly.
 */

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_size;       // canvas size in CSS px
uniform float u_dpr;
uniform vec2 u_translate;  // CSS px
uniform float u_scale;     // CSS px
uniform vec2 u_rotate;     // radians: d3 rotate [λ, φ]
uniform vec3 u_space;
uniform sampler2D u_detail;
uniform bool u_detailOn;
uniform vec4 u_detailRect; // west lon, north lat, span x, span y (degrees)
out vec4 outColor;

const float PI = 3.141592653589793;

void main() {
  vec2 p = vec2(gl_FragCoord.x, u_size.y * u_dpr - gl_FragCoord.y) / u_dpr;
  float x = (p.x - u_translate.x) / u_scale;
  float y = (u_translate.y - p.y) / u_scale;
  float rho2 = x * x + y * y;
  // Soft one-pixel edge for anti-aliasing.
  float edge = 1.0 - smoothstep(1.0 - 1.5 / u_scale, 1.0, sqrt(rho2));
  if (rho2 > 1.0) { outColor = vec4(u_space, 1.0); return; }
  float z = sqrt(1.0 - rho2);

  // Point on the rotated sphere (orthographic raw inverse).
  float lam = atan(x, z);
  float phi = asin(clamp(y, -1.0, 1.0));

  // Undo d3's φ rotation (rotationPhiGamma with γ = 0), then the λ rotation.
  float cp = cos(phi);
  vec3 c = vec3(cos(lam) * cp, sin(lam) * cp, sin(phi));
  float cd = cos(u_rotate.y), sd = sin(u_rotate.y);
  float lon = atan(c.y, c.x * cd + c.z * sd) - u_rotate.x;
  float lat = asin(clamp(c.z * cd - c.x * sd, -1.0, 1.0));

  float u = fract(lon / (2.0 * PI) + 0.5);
  float v = 0.5 - lat / PI;
  // Gradients from a copy of u that is continuous at the antimeridian, so mip
  // selection doesn't produce a seam where u wraps from 1 to 0.
  float u2 = fract(u + 0.5) - 0.5;
  vec2 dx = vec2(dFdx(u), dFdx(v));
  vec2 dy = vec2(dFdy(u), dFdy(v));
  vec2 dx2 = vec2(dFdx(u2), dx.y);
  vec2 dy2 = vec2(dFdy(u2), dy.y);
  if (abs(dx2.x) < abs(dx.x)) dx = dx2;
  if (abs(dy2.x) < abs(dy.x)) dy = dy2;
  vec3 col = textureGrad(u_tex, vec2(u, v), dx, dy).rgb;

  // High-resolution tiles for the current view, where loaded (alpha 0 = not yet).
  if (u_detailOn) {
    float du = mod(degrees(lon) - u_detailRect.x, 360.0) / u_detailRect.z;
    float dv = (u_detailRect.y - degrees(lat)) / u_detailRect.w;
    if (du < 1.0 && dv >= 0.0 && dv < 1.0) {
      vec4 d = texture(u_detail, vec2(du, dv));
      col = mix(col, d.rgb, d.a);
    }
  }

  // Gentle limb darkening for depth.
  col *= mix(0.72, 1.0, pow(z, 0.35));
  outColor = vec4(mix(u_space, col, edge), 1.0);
}
`;

export interface SatelliteView {
  width: number;
  height: number;
  dpr: number;
  translate: [number, number];
  scale: number;
  rotate: [number, number];
  projection: GeoProjection;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class SatelliteLayer {
  ready = false;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private space: [number, number, number];
  private baseTexture: WebGLTexture | null = null;
  private detail: DetailTiles | null = null;

  /** Throws if WebGL2 is unavailable, so the caller can fall back to vector style. */
  constructor(
    private canvas: HTMLCanvasElement,
    spaceColor: string,
    private onReady: () => void,
  ) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error("WebGL2 not available");
    this.gl = gl;
    this.space = hexToRgb(spaceColor);
    this.program = this.link(VERT, FRAG);
    gl.useProgram(this.program);
    for (const name of ["u_tex", "u_size", "u_dpr", "u_translate", "u_scale", "u_rotate", "u_space", "u_detail", "u_detailOn", "u_detailRect"]) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.program, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.loadTexture();
  }

  private link(vs: string, fs: string): WebGLProgram {
    const { gl } = this;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link error");
    return p;
  }

  private loadTexture() {
    const { gl } = this;
    // 8k needs ~170 MB of GPU memory with mipmaps; use it only on GPUs that clearly have headroom.
    const big = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) >= 16384;
    const img = new Image();
    img.decoding = "async";
    img.src = `${import.meta.env.BASE_URL}imagery/earth-${big ? "8k" : "4k"}.jpg`;
    img.onload = () => {
      const tex = gl.createTexture();
      this.baseTexture = tex;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      this.detail = new DetailTiles(gl, img.width / 360, () => this.onReady());
      this.ready = true;
      this.onReady();
    };
    img.onerror = () => console.warn("Satellite imagery failed to load; using the simple map.");
  }

  render(v: SatelliteView) {
    const { gl, canvas, uniforms: u } = this;
    const w = Math.round(v.width * v.dpr);
    const h = Math.round(v.height * v.dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    if (!this.ready) {
      gl.clearColor(...this.space, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    // Tile work first: it uploads textures and binds framebuffers.
    const detail = this.detail;
    detail?.update(v.projection, v.width, v.height, v.dpr);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.baseTexture);
    gl.uniform1i(u.u_tex, 0);
    const rect = detail?.rect;
    gl.uniform1i(u.u_detailOn, rect ? 1 : 0);
    if (detail && rect) {
      detail.bind();
      gl.uniform1i(u.u_detail, DETAIL_UNIT);
      gl.uniform4f(u.u_detailRect, rect.lon, rect.lat, rect.spanX, rect.spanY);
    }
    gl.uniform2f(u.u_size, v.width, v.height);
    gl.uniform1f(u.u_dpr, v.dpr);
    gl.uniform2f(u.u_translate, v.translate[0], v.translate[1]);
    gl.uniform1f(u.u_scale, v.scale);
    gl.uniform2f(u.u_rotate, (v.rotate[0] * Math.PI) / 180, (v.rotate[1] * Math.PI) / 180);
    gl.uniform3f(u.u_space, ...this.space);
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
