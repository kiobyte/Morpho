import { SCALES } from './layouts';
import { SPECTRUM } from './structure';
import { STRIDE } from './swarm';
import { EYE, matrixOf, type View } from './view';

/** Contents that can be on the scales at the same time: two of what is shown, and two of what was shown before. */
export const CONTENTS = 4;

/** What a face of the scales shows. */
export interface Content {
  /** Wavelength in nm. */
  wave: number;
  /** 0–1: how far the picture has faded in. */
  shown: number;
  /** Middle of the picture in units, and how many pictures fit into one unit, across and up. */
  at: { x: number; y: number; perX: number; perY: number };
}

export interface Scene extends View {
  light: [number, number];
  /** How far the wings are raised, and how fast they move. */
  flap: number;
  flapSpeed: number;
  contents: Content[];
  /** The content that colours the shadow. */
  main: number;
  dark: boolean;
  /** 0–1: how much of a shadow there is. */
  presence: number;
  /** 0–1: seen as if through a macro lens, filling the window. */
  near: number;
  /** How bright the lamp is. */
  lamp: number;
  /** Seconds, and how much the wing breathes. */
  time: number;
  breath: number;
}

export interface ScaleRendering {
  /** Drawn by the processor. Every frame is a lot of work: nothing moves just for the looks. */
  costly?: boolean;
  setPicture: (content: number, image: ImageBitmap | null) => void;
  resize: (width: number, height: number, density: number) => void;
  /** `data` is null as long as no scale has moved. */
  draw: (scene: Scene, data: Float32Array | null) => void;
  clear: () => void;
  dispose: () => void;
}

const linear = (hex: string) =>
  `vec3(${[1, 3, 5].map((i) => ((parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2).toFixed(4)).join(', ')})`;

const SPECTRAL = `
vec3 spectral(float w) {
  vec3 c = ${linear(SPECTRUM[0][1])};
${SPECTRUM.slice(1)
  .map(([nm, hex], i) => `  c = mix(c, ${linear(hex)}, smoothstep(${SPECTRUM[i][0]}.0, ${nm}.0, w));`)
  .join('\n')}
  return c;
}`;

/** Where a point of a scale is: shared by the scales themselves and their shadow. */
const PLACE = `
in vec4 iPlace;  // x, y, z, direction
in vec4 iTurn;   // pitch, turn, size, width
in vec4 iMore;   // place in the picture, faces, wing
in vec2 iSkin;   // tone, tint
uniform vec2 uView;
uniform vec3 uSpot; // middle in pixels, size of a unit
uniform mat3 uPose;
uniform vec2 uFlap;

mat2 spin(float a) { float s = sin(a), c = cos(a); return mat2(c, s, -s, c); }

// The wings turn about the body; their tips follow a little later
void beat(inout vec3 p, inout vec3 n) {
  if (iMore.w < 0.001) return;
  float side = sign(iPlace.x);
  float a = side * iMore.w * (uFlap.x - abs(p.x) * uFlap.y);
  mat2 m = spin(a);
  p.xz = m * p.xz;
  n.xz = m * n.xz;
}

vec4 project(vec3 p, out vec3 seen) {
  seen = uPose * p;
  float depth = ${EYE.toFixed(1)} - seen.z;
  vec2 pixel = uSpot.xy + vec2(seen.x, -seen.y) * uSpot.z * ${EYE.toFixed(1)} / depth;
  vec2 clip = pixel / uView * 2.0 - 1.0;
  return vec4(clip.x, -clip.y, clamp(-seen.z / 6.0, -0.98, 0.98), 1.0);
}`;

/**
 * The blue of a morpho is made by ridges with thin layers in them: one wavelength is thrown back over a wide angle, everything
 * else ends in the dark pigment below. Hence a broad, coloured sheen that slides towards violet as light grazes, over nearly
 * black, and a thin colourless gloss on top. A scale covers few pixels, so its corners are lit and the rest lies in between.
 */
const VERTEX = `#version 300 es
precision highp float;
in vec2 corner;  // across -1..1, along 0..1
in float half_;  // half the width here
${PLACE}
uniform vec2 uLight;
uniform vec2 uContent[${CONTENTS}]; // wavelength, picture
uniform vec4 uAt[${CONTENTS}];      // middle of the picture, pictures per unit
uniform vec2 uBreath;    // time, strength
uniform float uNear;
out vec3 vWing;
out vec3 vSheen;
out vec2 vLit;   // light, turned away
out vec2 vAt;
out vec2 vPicture;
flat out int vFace;
flat out float vPrint;
${SPECTRAL}

// A studio: a wide soft box above, a narrow one at the side, a faint glow from the table
float studio(vec3 r, vec3 key) {
  float box = smoothstep(0.30, 0.97, dot(r, key));
  float strip = smoothstep(0.16, 0.02, abs(r.x + 0.60 + r.y * 0.18)) * smoothstep(-0.5, 0.3, r.y) * 0.55;
  float table = smoothstep(0.0, -0.9, r.y) * 0.22;
  return box + strip + table;
}

void main() {
  float size = iTurn.z;
  float t = corner.y;
  float u = corner.x * half_;
  float turned = cos(iTurn.y);
  // Bent like a roof tile across and like a petal along; which side is up makes no difference
  float wide = iTurn.w;
  vec3 p = vec3(t - 0.36, u * wide, (-u * u * 0.42 * wide - 0.16 * t * t) * turned);
  vec3 n = normalize(vec3(0.32 * t * turned, 0.84 * u * turned, 1.0));

  mat2 roll = spin(iTurn.y);
  p.yz = roll * p.yz;
  n.yz = roll * n.yz;
  float breath = uBreath.y * (0.10 * sin(iPlace.x * 3.3 + iPlace.y * 2.1 - uBreath.x * 0.9) + 0.06 * sin(iPlace.y * 4.7 - iPlace.x * 1.7 - uBreath.x * 0.63));
  mat2 lift = spin(iTurn.x + breath);
  p.xz = lift * p.xz;
  n.xz = lift * n.xz;
  mat2 aim = spin(iPlace.w);
  p.xy = aim * p.xy;
  n.xy = aim * n.xy;

  p = p * size + iPlace.xyz;
  p.z += abs(sin(iTurn.y)) * size * 0.6;
  beat(p, n);

  vec3 seen;
  gl_Position = project(p, seen);
  if (size < 0.0008) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  int pack = int(iMore.z + 0.5);
  vFace = turned >= 0.0 ? pack % 8 : pack / 8;
  vAt = corner;
  // A scale that has turned over shows its picture the right way round, too
  vec2 home = iMore.xy + aim * vec2((t - 0.36) * size * cos(iTurn.x), u * wide * size * sign(turned));
  vec4 at = uAt[vFace];
  vPicture = 0.5 + vec2(home.x - at.x, at.y - home.y) * at.zw;
  vec2 middle = abs(iMore.xy - at.xy) * at.zw;

  n = normalize(uPose * n);
  vec3 v = normalize(vec3(0.0, 0.0, ${EYE.toFixed(1)}) - seen);
  if (dot(n, v) < 0.0) n = -n;
  vec2 content = uContent[vFace];
  float chance = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5453);
  vec3 key = normalize(vec3(uLight * 0.8, 1.1));
  float facing = clamp(dot(n, normalize(key + v)), 0.0, 1.0);
  float lit = clamp(dot(n, key), 0.0, 1.0);
  float seenFlat = clamp(dot(n, v), 0.0, 1.0);
  float wave = content.x + iSkin.y + (chance - 0.5) * 13.0;
  // Shorter the more obliquely light falls in; red and yellow would soon look like earth
  float shift = wave * (1.0 - sqrt(1.0 - (1.0 - facing * facing) / 5.4)) * mix(1.0, 0.42, smoothstep(520.0, 600.0, wave));
  vec3 hue = spectral(wave - shift + 6.0);
  float glow = studio(reflect(-v, n), key);
  float broad = facing * facing * facing;
  broad *= broad;
  float spark = pow(facing, 42.0);

  vWing = hue * (0.05 + 0.92 * broad + 0.62 * glow) * (0.80 + 0.40 * chance) + vec3(0.004, 0.004, 0.007);
  vSheen = (hue * 0.45 + 0.55) * (spark * 0.62 + glow * glow * 0.16) + hue * 0.10 * lit;
  vLit = vec2(lit, 1.0 - seenFlat);

  // Black margins with pale marks
  float tone = iSkin.x;
  if (tone > 0.0) {
    vec3 dark = vec3(0.0065, 0.006, 0.009) + hue * 0.035 * broad + vec3(0.030, 0.032, 0.046) * glow;
    vWing = tone > 1.5 ? vec3(0.86, 0.92, 1.0) * (0.22 + 0.78 * lit) : mix(vWing, dark, min(tone, 1.0));
    vSheen *= tone > 1.5 ? 0.2 : 1.0 - 0.86 * min(tone, 1.0);
  }
  vPrint = content.y * (0.45 + 0.55 * abs(turned));
  // Close by a scale either has a part of the picture or not
  if (uNear > 0.5) vPrint *= (1.0 - smoothstep(0.36, 0.5, tone)) * step(max(middle.x, middle.y), 0.5);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vWing;
in vec3 vSheen;
in vec2 vLit;
in vec2 vAt;
in vec2 vPicture;
flat in int vFace;
flat in float vPrint;
uniform sampler2D uPicture0, uPicture1, uPicture2, uPicture3;
uniform float uFine; // how well single ridges can be seen
uniform float uNear, uLamp;
out vec4 color;

vec4 picture(int which, vec2 at, vec2 dx, vec2 dy) {
  if (which == 0) return textureGrad(uPicture0, at, dx, dy);
  if (which == 1) return textureGrad(uPicture1, at, dx, dy);
  if (which == 2) return textureGrad(uPicture2, at, dx, dy);
  return textureGrad(uPicture3, at, dx, dy);
}

void main() {
  float u = vAt.x, t = vAt.y;
  float ridge = sin(u * 30.0) * uFine;
  float covered = 0.16 + 0.84 * smoothstep(0.16, 0.80, t); // what lies under the scales before it
  float rim = smoothstep(0.72, 1.0, max(abs(u) * 0.92, t));
  vec3 c = vWing * (1.0 + 0.13 * ridge) + vSheen * (1.0 + 0.3 * ridge + 0.9 * rim);
  if (vPrint > 0.0) {
    vec4 ink = picture(vFace, vPicture, dFdx(vPicture), dFdy(vPicture));
    vec3 print = ink.rgb;
    print = print * (print * (print * 0.305306 + 0.682171) + 0.012523);
    vec3 shown = print * (0.70 + 0.42 * vLit.x) + vSheen * (0.10 + 0.25 * rim) + vWing * 0.05;
    c = c * (1.0 - vPrint * ink.a) + shown * vPrint;
    covered = mix(covered, 0.62 + 0.38 * smoothstep(0.2, 0.7, t), vPrint * ink.a);
  }
  c *= covered * (1.0 - 0.5 * vLit.y * vLit.y) * uLamp;
  c = c / (1.0 + 0.22 * dot(c, vec3(0.30, 0.55, 0.15))); // keeps highlights from burning out
  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  // Through a macro lens everything has more contrast and more colour
  vec3 rich = (c - 0.5) * 1.15 + 0.49;
  rich = mix(vec3(dot(rich, vec3(0.2126, 0.7152, 0.0722))), rich, 1.2);
  color = vec4(clamp(mix(c, rich, uNear), 0.0, 1.0), 1.0);
}`;

// The shadow: every scale as a plain leaf, drawn very small and then blurred
const LEAF_VERTEX = `#version 300 es
precision highp float;
in vec2 corner;
${PLACE}
void main() {
  vec3 p = vec3(corner.y - 0.36, corner.x * iTurn.w * 0.8, 0.0);
  p.xy = spin(iPlace.w) * p.xy;
  p = p * iTurn.z + iPlace.xyz;
  vec3 n = vec3(0.0);
  beat(p, n);
  vec3 seen;
  gl_Position = project(p, seen);
  gl_Position.z = 0.0;
  if (iTurn.z < 0.0008) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const LEAF_FRAGMENT = `#version 300 es
precision mediump float;
out vec4 color;
void main() { color = vec4(1.0); }`;

const SHEET_VERTEX = `#version 300 es
in vec2 corner;
out vec2 at;
void main() { at = corner * 0.5 + 0.5; gl_Position = vec4(corner, 0.0, 1.0); }`;
const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
uniform sampler2D uSource;
uniform vec2 uStep;
out vec4 color;
void main() {
  float sum = 0.0, total = 0.0;
  for (int i = -7; i <= 7; i++) {
    float w = exp(-float(i * i) / 22.0);
    sum += texture(uSource, at + uStep * float(i)).r * w;
    total += w;
  }
  color = vec4(vec3(sum / total), 1.0);
}`;
const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
uniform sampler2D uSource;
uniform vec2 uMove;
uniform float uWave, uDark, uPresence;
out vec4 color;
${SPECTRAL}
void main() {
  float near = texture(uSource, at + uMove).r;
  float wide = texture(uSource, at + uMove * 0.2).r;
  vec3 hue = spectral(uWave);
  // Light falls through the scales: the shadow has some of their colour. In the dark they light up the ground
  vec3 tint = pow(hue * 0.42 + 0.02, vec3(1.0 / 2.2));
  float a = near * near * 0.36 * uPresence;
  vec4 shadow = vec4(tint * a, a);
  vec4 glow = vec4(pow(hue, vec3(1.0 / 2.2)) * pow(wide, 1.4) * 0.34 * uPresence, 0.0);
  color = mix(shadow, glow, uDark);
  // Such faint gradients show steps otherwise
  color += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0 * step(0.002, near + wide);
  color = max(color, 0.0);
}`;

/** The outline of a scale: [along, half its width]. */
const PROFILE: Array<[number, number]> = [
  [0, 0.42], [0.22, 0.78], [0.44, 0.98], [0.6, 1], [0.74, 0.92], [0.86, 0.73], [0.95, 0.45], [1, 0.0],
];

function leafMesh(profile: typeof PROFILE): { vertices: Float32Array; indices: Uint16Array } {
  const vertices: number[] = [];
  const indices: number[] = [];
  profile.forEach(([t, half], row) => {
    for (const u of [-1, -0.5, 0, 0.5, 1]) vertices.push(u, t, half);
    if (row === 0) return;
    const [a, b] = [(row - 1) * 5, row * 5];
    for (let c = 0; c < 4; c++) indices.push(a + c, b + c, a + c + 1, a + c + 1, b + c, b + c + 1);
  });
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

type Program = { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };

/** How much smaller the shadow is drawn. */
const COARSE = 12;

export class ScaleRenderer implements ScaleRendering {
  readonly costly: boolean;
  private readonly gl: WebGL2RenderingContext;
  private readonly scales: Program;
  private readonly leaves: Program;
  private readonly blur: Program;
  private readonly shadow: Program;
  private readonly instances: WebGLBuffer;
  private readonly scaleArray: WebGLVertexArrayObject;
  private readonly leafArray: WebGLVertexArrayObject;
  private readonly sheetArray: WebGLVertexArrayObject;
  private readonly indexCount: number;
  private readonly pictures: WebGLTexture[];
  private readonly soft: Array<{ texture: WebGLTexture; frame: WebGLFramebuffer }>;
  private softSize = [0, 0];
  private view = [1, 1];

  /** Throws where WebGL 2 is not available. */
  constructor(private readonly canvas: HTMLCanvasElement) {
    const wanted: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, powerPreference: 'high-performance' };
    let gl = canvas.getContext('webgl2', { ...wanted, failIfMajorPerformanceCaveat: true });
    // Without a graphics card the processor does its work, and gets less of it
    this.costly = !gl;
    gl ??= canvas.getContext('webgl2', { ...wanted, antialias: false });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.gl = gl;
    this.scales = this.build(VERTEX, FRAGMENT);
    this.leaves = this.build(LEAF_VERTEX, LEAF_FRAGMENT);
    this.blur = this.build(SHEET_VERTEX, BLUR_FRAGMENT);
    this.shadow = this.build(SHEET_VERTEX, SHADOW_FRAGMENT);

    this.instances = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, SCALES * STRIDE * 4, gl.DYNAMIC_DRAW);

    const { vertices, indices } = leafMesh(this.costly ? PROFILE.filter((_, i) => ![1, 3, 5].includes(i)) : PROFILE);
    this.indexCount = indices.length;
    this.scaleArray = gl.createVertexArray();
    gl.bindVertexArray(this.scaleArray);
    this.fill(gl.ARRAY_BUFFER, vertices);
    this.point(this.scales, 'corner', 2, 12, 0);
    this.point(this.scales, 'half_', 1, 12, 8);
    this.fill(gl.ELEMENT_ARRAY_BUFFER, indices);
    this.pointInstances(this.scales);

    this.leafArray = gl.createVertexArray();
    gl.bindVertexArray(this.leafArray);
    this.fill(gl.ARRAY_BUFFER, new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]));
    this.point(this.leaves, 'corner', 2, 8, 0);
    this.pointInstances(this.leaves);

    this.sheetArray = gl.createVertexArray();
    gl.bindVertexArray(this.sheetArray);
    this.fill(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]));
    for (const program of [this.blur, this.shadow]) this.point(program, 'corner', 2, 8, 0);
    gl.bindVertexArray(null);

    this.pictures = Array.from({ length: CONTENTS }, () => this.newTexture());
    this.soft = [0, 1].map(() => {
      const texture = this.newTexture();
      const frame = gl.createFramebuffer();
      return { texture, frame };
    });
  }

  private build(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      gl.attachShader(program, shader);
    }
    // The same place in both programs is not needed: each has a vertex array of its own
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
    const known = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      at: (name) => {
        if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name));
        return known.get(name)!;
      },
    };
  }

  private fill(target: number, data: Float32Array | Uint16Array): void {
    const { gl } = this;
    gl.bindBuffer(target, gl.createBuffer());
    gl.bufferData(target, data, gl.STATIC_DRAW);
  }

  private point({ program }: Program, name: string, size: number, stride: number, offset: number, perScale = false): void {
    const { gl } = this;
    const at = gl.getAttribLocation(program, name);
    if (at < 0) return;
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
    if (perScale) gl.vertexAttribDivisor(at, 1);
  }

  private pointInstances(program: Program): void {
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.instances);
    ['iPlace', 'iTurn', 'iMore'].forEach((name, i) => this.point(program, name, 4, STRIDE * 4, i * 16, true));
    this.point(program, 'iSkin', 2, STRIDE * 4, 48, true);
  }

  private newTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const use of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, use, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return texture;
  }

  setPicture(content: number, image: ImageBitmap | null): void {
    const { gl } = this;
    if (!image) return;
    gl.bindTexture(gl.TEXTURE_2D, this.pictures[content]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  resize(width: number, height: number, density: number): void {
    const { gl, canvas } = this;
    this.view = [width, height];
    canvas.width = Math.max(1, Math.round(width * density));
    canvas.height = Math.max(1, Math.round(height * density));
    this.softSize = [Math.max(1, Math.round(width / COARSE)), Math.max(1, Math.round(height / COARSE))];
    for (const { texture, frame } of this.soft) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.softSize[0], this.softSize[1], 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private place({ at }: Program, scene: Scene): void {
    const { gl } = this;
    gl.uniformMatrix3fv(at('uPose'), false, matrixOf(scene.pose));
    gl.uniform2f(at('uView'), this.view[0], this.view[1]);
    gl.uniform3f(at('uSpot'), scene.x, scene.y, scene.unit);
    gl.uniform2f(at('uFlap'), scene.flap, scene.flapSpeed);
  }

  /** The shadow, small and soft. */
  private shade(scene: Scene): void {
    const { gl } = this;
    gl.viewport(0, 0, this.softSize[0], this.softSize[1]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.soft[0].frame);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.leaves.program);
    this.place(this.leaves, scene);
    gl.bindVertexArray(this.leafArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, SCALES);
    gl.bindVertexArray(this.sheetArray);
    gl.useProgram(this.blur.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.blur.at('uSource'), 0);
    for (const spread of [1, 1.7]) {
      for (const axis of [0, 1]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.soft[1 - axis].frame);
        gl.bindTexture(gl.TEXTURE_2D, this.soft[axis].texture);
        gl.uniform2f(this.blur.at('uStep'), axis ? 0 : spread / this.softSize[0], axis ? spread / this.softSize[1] : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
  }

  private cast(scene: Scene): void {
    const { gl } = this;
    gl.useProgram(this.shadow.program);
    gl.bindTexture(gl.TEXTURE_2D, this.soft[0].texture);
    gl.uniform1i(this.shadow.at('uSource'), 0);
    gl.uniform2f(this.shadow.at('uMove'), 0, (scene.unit * 0.17) / this.view[1]);
    gl.uniform1f(this.shadow.at('uWave'), scene.contents[scene.main].wave);
    gl.uniform1f(this.shadow.at('uDark'), scene.dark ? 1 : 0);
    gl.uniform1f(this.shadow.at('uPresence'), scene.presence);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  draw(scene: Scene, data: Float32Array | null): void {
    const { gl, canvas } = this;
    if (data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    if (scene.presence > 0) this.shade(scene);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (scene.presence > 0) this.cast(scene);

    // The scales themselves
    const { at, program } = this.scales;
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.place(this.scales, scene);
    gl.uniform2f(at('uLight'), scene.light[0], scene.light[1]);
    gl.uniform1f(at('uFine'), Math.min(1, Math.max(0, (scene.unit * canvas.width) / this.view[0] / 230 - 0.55)));
    gl.uniform1f(at('uNear'), scene.near);
    gl.uniform1f(at('uLamp'), scene.lamp);
    gl.uniform2f(at('uBreath'), scene.time % 10000, scene.breath);
    scene.contents.forEach((content, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.pictures[i]);
      gl.uniform1i(at(`uPicture${i}`), i);
      gl.uniform2f(at(`uContent[${i}]`), content.wave, content.shown);
      gl.uniform4f(at(`uAt[${i}]`), content.at.x, content.at.y, content.at.perX, content.at.perY);
    });
    gl.bindVertexArray(this.scaleArray);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, SCALES);
    gl.bindVertexArray(null);
  }

  clear(): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  dispose(): void {
    // The canvas goes with it; giving the memory back at once matters when the driver has just been restarted
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
