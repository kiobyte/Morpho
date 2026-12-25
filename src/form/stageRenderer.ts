import { OUTLINE_POINTS } from './shapes';
import { SPECTRUM } from './structure';

const linear = (hex: string) =>
  `vec3(${[1, 3, 5].map((i) => ((parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2).toFixed(4)).join(', ')})`;
const spectrumSteps = SPECTRUM.slice(1)
  .map(([nm, hex], i) => `  c = mix(c, ${linear(hex)}, smoothstep(${SPECTRUM[i][0]}.0, ${nm}.0, w));`)
  .join('\n');

const VERTEX = `#version 300 es
in vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

/**
 * The form is covered with rows of overlapping scales. Each one is tilted a little differently and reflects the wavelength its
 * layers are made for, which gets shorter the more obliquely light falls in. Turning over, a scale shows its other side.
 */
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec2 uShift;
uniform sampler2D uOutline;
uniform float uWaveA, uWaveB, uTurn, uRipple;
uniform vec3 uLight;
uniform sampler2D uPictureA, uPictureB;
uniform vec2 uFitA, uFitB;
uniform float uHasA, uHasB;
out vec4 color;

const float ZOOM = 1.42;
const float SCALE = 0.135;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }

float radius(int i) { return texelFetch(uOutline, ivec2((i + ${OUTLINE_POINTS}) % ${OUTLINE_POINTS}, 0), 0).r; }

// A curve through the points: straight pieces would show at this size
float edge(vec2 p) {
  float at = fract(atan(p.y, p.x) / 6.2831853) * ${OUTLINE_POINTS}.0;
  int i = int(floor(at));
  float t = fract(at);
  float a = radius(i - 1), b = radius(i), c = radius(i + 1), d = radius(i + 2);
  float r = b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)));
  return r - length(p);
}

vec3 spectral(float w) {
  vec3 c = ${linear(SPECTRUM[0][1])};
${spectrumSteps}
  return c;
}

float dome(float inside) { float t = clamp(inside / 0.8, 0.0, 1.0); return sqrt(1.0 - (1.0 - t) * (1.0 - t)) * 0.5; }

vec3 picture(sampler2D map, vec2 fit, vec2 p) { return texture(map, vec2(0.5, 0.5) + vec2(p.x, -p.y) * fit).rgb; }

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / (0.5 * min(uSize.x, uSize.y)) * ZOOM - uShift;
  float inside = edge(p);
  float pixel = ZOOM * 2.0 / min(uSize.x, uSize.y);
  float cover = smoothstep(-pixel, pixel, inside);
  if (cover <= 0.0) { color = vec4(0.0); return; }

  // Which scale is seen here? Tips point down; every row lies on top of the one below it.
  vec2 q = p / SCALE;
  vec2 found = vec2(0.0), local = vec2(0.0);
  float hit = 0.0, turned = 0.0, flat_ = 1.0, shade = 1.0;
  for (int k = 0; k < 4; k++) {
    float row = floor(q.y * 1.9) + 2.0 - float(k);
    float shift = 0.5 * mod(row, 2.0);
    float column = floor(q.x - shift + 0.5);
    vec2 id = vec2(column, row);
    vec2 middle = vec2(column + shift, row / 1.9);
    vec2 at = middle * SCALE;
    float order = 0.5 + 0.5 * dot(at, normalize(vec2(0.92, -0.4))) / 1.2;
    float start = clamp(order, 0.0, 1.0) * 0.84 + hash(id) * 0.07;
    float phase = clamp((uTurn * 1.02 - start) / 0.09, 0.0, 1.0);
    float ripple = uRipple * exp(-abs(length(at) - (1.0 - uRipple) * 1.8) * 6.0);
    float face = cos(phase * 3.14159 + ripple * 1.2);
    float squash = max(0.05, abs(face));
    vec2 l = q - middle;
    l.y = 0.9 - (0.9 - l.y) / squash; // hinged at the top
    float r = l.y < 0.0 ? length(l) : max(abs(l.x), l.y * 0.55);
    if (r < 0.5) {
      found = id; local = l; hit = 1.0; turned = step(0.5, phase); flat_ = squash;
      shade = 1.0 - 0.42 * smoothstep(0.1, 0.9, l.y); // the row above throws a shadow
      break;
    }
  }

  float e = 0.012;
  float h = dome(inside);
  vec3 normal = normalize(vec3((h - dome(edge(p + vec2(e, 0.0)))) / e, (h - dome(edge(p + vec2(0.0, e)))) / e, 1.0));
  vec2 lean = vec2(hash(found + 3.1), hash(found + 7.7)) - 0.5;
  float ridge = sin(local.x * 50.0);
  vec3 n = normalize(normal + vec3(lean * 0.3 + vec2(local.x * 0.45 + ridge * 0.03, local.y * 0.25 - 0.1), 0.0));

  vec3 toLight = normalize(uLight - vec3(p, h));
  vec3 halfway = normalize(toLight + vec3(0.0, 0.0, 1.0));
  float facing = clamp(dot(n, halfway), 0.0, 1.0);
  float wave = mix(uWaveA, uWaveB, turned);
  float bent = wave * sqrt(1.0 - (1.0 - facing * facing) / 7.5) + 8.0; // shorter the more obliquely light falls in
  vec3 hue = spectral(bent);
  float lit = clamp(dot(n, toLight), 0.0, 1.0);
  float gloss = pow(facing, 46.0);
  vec3 wing = hue * (0.62 + 0.72 * lit * lit) + (hue * 0.5 + 0.5) * gloss * 0.38;
  wing *= (0.95 + 0.05 * ridge) * (0.88 + 0.24 * hash(found + 1.7));

  float has = mix(uHasA, uHasB, turned);
  if (has > 0.0) {
    vec3 print = turned > 0.5 ? picture(uPictureB, uFitB, p) : picture(uPictureA, uFitA, p);
    float near = exp(-dot(p - uLight.xy, p - uLight.xy) * 5.0) * 0.55;
    float moving = 1.0 - smoothstep(0.75, 1.0, flat_);
    vec3 shown = pow(print, vec3(2.2)) * mix(1.0, 0.55 + 0.75 * lit, 0.35 + near);
    wing = mix(shown + hue * gloss * (0.1 + near), wing, max(moving, 0.0));
    shade = mix(shade, 1.0, (1.0 - near) * 0.75 * (1.0 - moving));
  }

  vec3 c = mix(spectral(wave) * 0.12, wing * shade, hit);
  c *= 0.80 + 0.20 * smoothstep(0.0, 0.2, inside); // turns away towards the edge
  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  color = vec4(c * cover, cover);
}`;

export interface StageFrame {
  outline: Float32Array;
  shift: [number, number];
  light: [number, number, number];
  waveA: number;
  waveB: number;
  /** 0: all scales show side A, 1: all have turned over to side B. */
  turn: number;
  /** 1 right after something was finished, fading to 0 while a wave runs outwards. */
  ripple: number;
}

export type Side = 'A' | 'B';

export interface StageRendering {
  setPicture: (side: Side, image: ImageBitmap | null) => void;
  draw: (frame: StageFrame) => void;
}

export class StageRenderer implements StageRendering {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly outline: WebGLTexture;
  private readonly pictures: Record<Side, { texture: WebGLTexture; aspect: number }>;
  private readonly at = new Map<string, WebGLUniformLocation | null>();

  /** Throws where WebGL 2 is not available. */
  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.gl = gl;
    this.program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      gl.attachShader(this.program, shader);
    }
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program) ?? 'program');
    gl.useProgram(this.program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(this.program, 'corner');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

    this.outline = this.newTexture(gl.NEAREST);
    this.pictures = { A: { texture: this.newTexture(gl.LINEAR), aspect: 0 }, B: { texture: this.newTexture(gl.LINEAR), aspect: 0 } };
  }

  private newTexture(filter: number): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const use of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, use, filter);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return texture;
  }

  setPicture(side: Side, image: ImageBitmap | null): void {
    const { gl } = this;
    const picture = this.pictures[side];
    picture.aspect = image ? image.width / image.height : 0;
    if (!image) return;
    gl.bindTexture(gl.TEXTURE_2D, picture.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }

  draw(frame: StageFrame): void {
    const { gl, canvas } = this;
    const uniform = (name: string) => {
      if (!this.at.has(name)) this.at.set(name, gl.getUniformLocation(this.program, name));
      return this.at.get(name)!;
    };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.outline);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, OUTLINE_POINTS, 1, 0, gl.RED, gl.FLOAT, frame.outline);
    gl.uniform1i(uniform('uOutline'), 0);
    (['A', 'B'] as const).forEach((side, i) => {
      const { texture, aspect } = this.pictures[side];
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniform(`uPicture${side}`), 1 + i);
      gl.uniform1f(uniform(`uHas${side}`), aspect ? 1 : 0);
      const reach = 0.42; // part of the picture per unit, so that it fills the form
      gl.uniform2f(uniform(`uFit${side}`), aspect > 1 ? reach / aspect : reach, aspect > 1 ? reach : reach * aspect);
    });
    gl.uniform2f(uniform('uSize'), canvas.width, canvas.height);
    gl.uniform2f(uniform('uShift'), ...frame.shift);
    gl.uniform3f(uniform('uLight'), ...frame.light);
    gl.uniform1f(uniform('uWaveA'), frame.waveA);
    gl.uniform1f(uniform('uWaveB'), frame.waveB);
    gl.uniform1f(uniform('uTurn'), frame.turn);
    gl.uniform1f(uniform('uRipple'), frame.ripple);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
