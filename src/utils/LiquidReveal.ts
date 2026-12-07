const TRAIL_COUNT = 24;

export interface LiquidRevealOptions {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  imageAUrl: string;
  imageBUrl: string;
  radius?: number;
  edgeSoftness?: number;
  noiseScale?: number;
  noiseStrength?: number;
  noiseSpeed?: number;
  mouseDamping?: number;
  trailDamping?: number;
  refractionStrength?: number;
  alignB?: ImageAlignment;
  onStateChange?: (isHovered: boolean) => void;
}

// Registro da imagem B sobre a A: o ponto anchorB (0–1 em B) cai em anchorA (0–1 em A),
// com B ampliada `scale` vezes (em pixels). Faz o traje "vestir" a pessoa.
export interface ImageAlignment {
  anchorA: { x: number; y: number };
  anchorB: { x: number; y: number };
  scale: number;
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
varying vec2 v_uv;

void main() {
  v_uv = (a_position + 1.0) * 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision highp float;

varying vec2 v_uv;

uniform sampler2D u_texA;
uniform sampler2D u_texB;
uniform vec2 u_resolution;
uniform vec2 u_image_resolution;
uniform vec2 u_b_scale;
uniform vec2 u_b_offset;
uniform vec2 u_trail[${TRAIL_COUNT}];
uniform float u_radii[${TRAIL_COUNT}];
uniform int u_trail_count;
uniform float u_speed;
uniform float u_time;
uniform float u_progress;
uniform float u_edge_softness;
uniform float u_noise_scale;
uniform float u_noise_strength;
uniform float u_noise_speed;
uniform float u_refraction_strength;

// --- Simplex Noise 2D — Ian McEwan, Ashima Arts (domínio público/MIT) ---
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187,
                      0.366025403784439,
                     -0.577350269189626,
                      0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v -   i + dot(i, C.xx);
  vec2 i1;
  i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
  m = m*m;
  m = m*m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

// Ruído orgânico multi-oitava: 3 camadas derivando em direções diferentes.
float organicNoise(vec2 p, float time) {
  float n1 = snoise(p * u_noise_scale + vec2(time * u_noise_speed * 0.5, time * u_noise_speed * 0.3));
  float n2 = snoise(p * (u_noise_scale * 2.2) - vec2(time * u_noise_speed * 0.7, -time * u_noise_speed * 0.6));
  float n3 = snoise(p * (u_noise_scale * 4.4) + vec2(-time * u_noise_speed * 0.9, time * u_noise_speed * 0.8));
  return n1 * 0.6 + n2 * 0.3 + n3 * 0.1;
}

// Fundo compartilhado (grafite com spotlight): o mesmo atrás das duas camadas,
// então o reveal troca só o sujeito e o cenário fica estável.
vec3 backgroundColor(vec2 uv, vec2 aspect) {
  vec3 edge = vec3(0.043, 0.047, 0.063);   // #0b0c10
  vec3 core = vec3(0.165, 0.176, 0.204);   // #2a2d34
  vec2 q = (uv - vec2(0.5, 0.40)) * aspect;
  float r = length(q);
  vec3 col = mix(core, edge, smoothstep(0.0, 0.85, r));
  // halo suave atrás da cabeça
  col += vec3(0.07, 0.075, 0.085) * exp(-pow(length((uv - vec2(0.5, 0.30)) * aspect) / 0.22, 2.0));
  // vinheta
  col *= 1.0 - 0.35 * smoothstep(0.45, 1.1, length((uv - 0.5) * aspect));
  return col;
}

// Smooth minimum polinomial — o coração do efeito metaball.
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// SDF de cápsula entre A e B com raios variáveis (cone arredondado).
float capsuleSDF(vec2 p, vec2 a, vec2 b, float ra, float rb) {
  vec2 ba = b - a;
  vec2 pa = p - a;
  float lenSq = dot(ba, ba);
  float h = lenSq > 1e-7 ? clamp(dot(pa, ba) / lenSq, 0.0, 1.0) : 0.0;
  float r = mix(ra, rb, h);
  return length(pa - ba * h) - r;
}

void main() {
  // 1. Enquadramento "cover" — imagem preenche o canvas sem distorcer
  float canvasRatio = u_resolution.x / u_resolution.y;

  float imageRatioA = u_image_resolution.x / u_image_resolution.y;
  vec2 coverScaleA = vec2(
    canvasRatio < imageRatioA ? imageRatioA / canvasRatio : 1.0,
    canvasRatio < imageRatioA ? 1.0 : canvasRatio / imageRatioA
  );

  vec2 uvA_base = (v_uv - 0.5) / coverScaleA + 0.5;
  // B é derivada de A para ficar registrada pixel a pixel sobre ela
  vec2 uvB_base = uvA_base * u_b_scale + u_b_offset;

  // Espaço corrigido por aspecto: sem isso a gota vira elipse em tela wide
  vec2 aspect = vec2(canvasRatio, 1.0);
  vec2 p = v_uv * aspect;

  // 2. Campo de distância da trilha fluida
  float d = 1e5;

  for (int i = 0; i < ${TRAIL_COUNT - 1}; i++) {
    if (i >= u_trail_count - 1) break;
    vec2 pA = u_trail[i] * aspect;
    vec2 pB = u_trail[i+1] * aspect;
    float rA = u_radii[i];
    float rB = u_radii[i+1];

    if (rA < 0.0001 && rB < 0.0001) continue;

    float seg = capsuleSDF(p, pA, pB, rA, rB);
    d = (i == 0) ? seg : smin(d, seg, 0.045);
  }

  // 3. Respiração em repouso + deformação orgânica.
  float breathing = (sin(u_time * 2.2) * 0.012 + cos(u_time * 3.4) * 0.008) * (1.0 - min(u_speed * 4.0, 0.8));
  float noiseDisplacement = organicNoise(p, u_time) * u_noise_strength * (1.0 + u_speed * 0.8);

  float deformedDist = d - noiseDisplacement - breathing;

  // 4. Máscara de revelação
  float mask = 1.0 - smoothstep(-u_edge_softness, u_edge_softness, deformedDist);
  mask = clamp(mask * u_progress, 0.0, 1.0);

  // 5. Refração de menisco: só na faixa da borda (mask entre 0 e 1).
  float edgeBand = smoothstep(0.0, 0.5, mask) * smoothstep(1.0, 0.5, mask);

  vec2 eps = vec2(0.01, 0.0);
  float nx = organicNoise(p + eps.xy, u_time) - organicNoise(p - eps.xy, u_time);
  float ny = organicNoise(p + eps.yx, u_time) - organicNoise(p - eps.yx, u_time);
  vec2 normalOffset = vec2(nx, ny) * u_refraction_strength * edgeBand;

  // Camadas refratam em intensidades diferentes -> sensação de profundidade
  vec2 uvA = clamp(uvA_base + normalOffset * 0.25, 0.0, 1.0);
  vec2 uvB = clamp(uvB_base + normalOffset * 0.7, 0.0, 1.0);

  vec4 colorA = texture2D(u_texA, uvA);
  vec4 colorB = texture2D(u_texB, uvB);

  // Compõe cada sujeito (PNG com alpha) sobre o fundo antes de misturar
  vec3 bg = backgroundColor(v_uv, aspect);
  vec3 compA = mix(bg, colorA.rgb, colorA.a);
  vec3 compB = mix(bg, colorB.rgb, colorB.a);

  gl_FragColor = vec4(mix(compA, compB, mask), 1.0);
}
`;

export class LiquidReveal {
  private canvas: HTMLCanvasElement;
  private container: HTMLElement;
  private customRadius?: number;
  private radius: number = 0.075;
  private edgeSoftness: number = 0.024;
  private noiseScale: number = 2.8;
  private noiseStrength: number = 0.035;
  private noiseSpeed: number = 0.65;
  private mouseDamping: number = 0.22;
  private trailDamping: number = 0.42;
  private refractionStrength: number = 0.012;
  private alignB?: ImageAlignment;
  private onStateChange?: (isHovered: boolean) => void;

  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vertexShader: WebGLShader | null = null;
  private fragmentShader: WebGLShader | null = null;
  private positionBuffer: WebGLBuffer | null = null;
  private texA: WebGLTexture | null = null;
  private texB: WebGLTexture | null = null;

  private imageAspectWidth: number = 1;
  private imageAspectHeight: number = 1;
  private imageBWidth: number = 1;
  private imageBHeight: number = 1;
  private isLoadedA: boolean = false;
  private isLoadedB: boolean = false;

  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  // Physics state
  private trailPoints: Array<{ x: number; y: number }> = [];
  private trailArray: Float32Array = new Float32Array(TRAIL_COUNT * 2);
  private radiiArray: Float32Array = new Float32Array(TRAIL_COUNT);
  private targetMouse: { x: number; y: number } = { x: 0.5, y: 0.5 };
  private prevHead: { x: number; y: number } = { x: 0.5, y: 0.5 };
  private currentSpeed: number = 0;
  private currentProgress: number = 0;
  private isHovered: boolean = false;

  private startTime: number = performance.now();
  private animationFrameId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private isDestroyed: boolean = false;

  // Event handlers saved for cleanup
  private boundOnMouseMove: (e: MouseEvent) => void;
  private boundOnMouseEnter: (e: MouseEvent) => void;
  private boundOnMouseLeave: (e: MouseEvent) => void;
  private boundOnTouchStart: (e: TouchEvent) => void;
  private boundOnTouchMove: (e: TouchEvent) => void;
  private boundOnTouchEnd: (e: TouchEvent) => void;
  private boundOnWindowResize: () => void;

  constructor(options: LiquidRevealOptions) {
    this.canvas = options.canvas;
    this.container = options.container;
    this.customRadius = options.radius;
    if (options.edgeSoftness !== undefined) this.edgeSoftness = options.edgeSoftness;
    if (options.noiseScale !== undefined) this.noiseScale = options.noiseScale;
    if (options.noiseStrength !== undefined) this.noiseStrength = options.noiseStrength;
    if (options.noiseSpeed !== undefined) this.noiseSpeed = options.noiseSpeed;
    if (options.mouseDamping !== undefined) this.mouseDamping = options.mouseDamping;
    if (options.trailDamping !== undefined) this.trailDamping = options.trailDamping;
    if (options.refractionStrength !== undefined) this.refractionStrength = options.refractionStrength;
    this.alignB = options.alignB;
    this.onStateChange = options.onStateChange;

    // Accessibility check: prefers-reduced-motion
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.noiseSpeed = 0.1;
      this.noiseStrength = 0.01;
      this.mouseDamping = 0.35;
    }

    // Initialize trail points
    for (let i = 0; i < TRAIL_COUNT; i++) {
      this.trailPoints.push({ x: 0.5, y: 0.5 });
    }

    // Bind event handlers
    this.boundOnMouseMove = this.onMouseMove.bind(this);
    this.boundOnMouseEnter = this.onMouseEnter.bind(this);
    this.boundOnMouseLeave = this.onMouseLeave.bind(this);
    this.boundOnTouchStart = this.onTouchStart.bind(this);
    this.boundOnTouchMove = this.onTouchMove.bind(this);
    this.boundOnTouchEnd = this.onTouchEnd.bind(this);
    this.boundOnWindowResize = () => this.resize();

    // WebGL Context setup
    this.gl = this.canvas.getContext('webgl', {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!this.gl) {
      console.warn('LiquidReveal: WebGL 1 context could not be created. Falling back to static base image.');
      this.container.classList.add('webgl-fallback');
      return;
    }

    this.initWebGL(options.imageAUrl, options.imageBUrl);
    this.bindEvents();
  }

  private initWebGL(imageAUrl: string, imageBUrl: string): void {
    const gl = this.gl!;

    // Compile Shaders
    this.vertexShader = this.createShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    this.fragmentShader = this.createShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);

    if (!this.vertexShader || !this.fragmentShader) {
      console.error('LiquidReveal: Failed to compile shaders.');
      return;
    }

    this.program = gl.createProgram();
    if (!this.program) return;

    gl.attachShader(this.program, this.vertexShader);
    gl.attachShader(this.program, this.fragmentShader);
    gl.linkProgram(this.program);

    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      console.error('LiquidReveal: Program linking failed:', gl.getProgramInfoLog(this.program));
      return;
    }

    gl.useProgram(this.program);

    // Cache Uniform Locations once (CRITICAL REQUIREMENT)
    const uniformNames = [
      'u_texA',
      'u_texB',
      'u_resolution',
      'u_image_resolution',
      'u_b_scale',
      'u_b_offset',
      'u_trail',
      'u_radii',
      'u_trail_count',
      'u_speed',
      'u_time',
      'u_progress',
      'u_edge_softness',
      'u_noise_scale',
      'u_noise_strength',
      'u_noise_speed',
      'u_refraction_strength',
    ];

    for (const name of uniformNames) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }

    // Quad setup (2 triangles, fullscreen)
    this.positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    const quadVertices = new Float32Array([
      -1.0, -1.0,
       1.0, -1.0,
      -1.0,  1.0,
      -1.0,  1.0,
       1.0, -1.0,
       1.0,  1.0,
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, quadVertices, gl.STATIC_DRAW);

    const aPositionLoc = gl.getAttribLocation(this.program, 'a_position');
    gl.enableVertexAttribArray(aPositionLoc);
    gl.vertexAttribPointer(aPositionLoc, 2, gl.FLOAT, false, 0, 0);

    // Set static texture units once
    if (this.uniforms.u_texA) gl.uniform1i(this.uniforms.u_texA, 0);
    if (this.uniforms.u_texB) gl.uniform1i(this.uniforms.u_texB, 1);
    if (this.uniforms.u_trail_count) gl.uniform1i(this.uniforms.u_trail_count, TRAIL_COUNT);

    // Load Textures
    this.texA = this.createTexture(imageAUrl, 0, (img) => {
      this.imageAspectWidth = img.naturalWidth || 1;
      this.imageAspectHeight = img.naturalHeight || 1;
      this.isLoadedA = true;
      this.checkLoadedAndStart();
    });

    this.texB = this.createTexture(imageBUrl, 1, (img) => {
      this.imageBWidth = img.naturalWidth || 1;
      this.imageBHeight = img.naturalHeight || 1;
      this.isLoadedB = true;
      this.checkLoadedAndStart();
    });
  }

  private createShader(type: number, source: string): WebGLShader | null {
    const gl = this.gl!;
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('LiquidReveal: Shader compilation error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private createTexture(url: string, unit: number, onLoad: (img: HTMLImageElement) => void): WebGLTexture | null {
    const gl = this.gl!;
    const texture = gl.createTexture();
    if (!texture) return null;

    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);

    // Placeholder pixel
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));

    // Mandatory WebGL1 NPOT texture parameters
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.isDestroyed || !this.gl) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      onLoad(img);
    };
    img.src = url;
    return texture;
  }

  private checkLoadedAndStart(): void {
    if (this.isLoadedA && this.isLoadedB && !this.animationFrameId) {
      this.applyAlignment();
      this.resize();
      this.startLoop();
    }
  }

  // uvB = uvA * scale + offset, convertendo o registro em pixels para UV normalizado.
  private applyAlignment(): void {
    const gl = this.gl;
    if (!gl || !this.program) return;

    let scale = [1, 1];
    let offset = [0, 0];
    if (this.alignB) {
      const { anchorA, anchorB, scale: s } = this.alignB;
      scale = [
        this.imageAspectWidth / (s * this.imageBWidth),
        this.imageAspectHeight / (s * this.imageBHeight),
      ];
      offset = [anchorB.x - anchorA.x * scale[0], anchorB.y - anchorA.y * scale[1]];
    }

    gl.useProgram(this.program);
    if (this.uniforms.u_b_scale) gl.uniform2f(this.uniforms.u_b_scale, scale[0], scale[1]);
    if (this.uniforms.u_b_offset) gl.uniform2f(this.uniforms.u_b_offset, offset[0], offset[1]);
  }

  private bindEvents(): void {
    // Escutar no CONTAINER com { passive: true }
    const opts = { passive: true };
    this.container.addEventListener('mousemove', this.boundOnMouseMove, opts);
    this.container.addEventListener('mouseenter', this.boundOnMouseEnter, opts);
    this.container.addEventListener('mouseleave', this.boundOnMouseLeave, opts);
    this.container.addEventListener('touchstart', this.boundOnTouchStart, opts);
    this.container.addEventListener('touchmove', this.boundOnTouchMove, opts);
    this.container.addEventListener('touchend', this.boundOnTouchEnd, opts);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', this.boundOnWindowResize);
    }
  }

  private getNormalizedCoords(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / (rect.width || 1)));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / (rect.height || 1)));
    return { x, y };
  }

  private collapseTrail(x: number, y: number): void {
    this.targetMouse.x = x;
    this.targetMouse.y = y;
    this.prevHead.x = x;
    this.prevHead.y = y;
    for (let i = 0; i < TRAIL_COUNT; i++) {
      this.trailPoints[i].x = x;
      this.trailPoints[i].y = y;
    }
  }

  private onMouseMove(e: MouseEvent): void {
    const coords = this.getNormalizedCoords(e.clientX, e.clientY);
    this.targetMouse.x = coords.x;
    this.targetMouse.y = coords.y;
  }

  private onMouseEnter(e: MouseEvent): void {
    this.isHovered = true;
    const coords = this.getNormalizedCoords(e.clientX, e.clientY);
    this.collapseTrail(coords.x, coords.y);
    if (this.onStateChange) this.onStateChange(true);
  }

  private onMouseLeave(): void {
    this.isHovered = false;
    if (this.onStateChange) this.onStateChange(false);
  }

  private onTouchStart(e: TouchEvent): void {
    if (e.touches.length > 0) {
      this.isHovered = true;
      const coords = this.getNormalizedCoords(e.touches[0].clientX, e.touches[0].clientY);
      this.collapseTrail(coords.x, coords.y);
      if (this.onStateChange) this.onStateChange(true);
    }
  }

  private onTouchMove(e: TouchEvent): void {
    if (e.touches.length > 0) {
      const coords = this.getNormalizedCoords(e.touches[0].clientX, e.touches[0].clientY);
      this.targetMouse.x = coords.x;
      this.targetMouse.y = coords.y;
    }
  }

  private onTouchEnd(): void {
    this.isHovered = false;
    if (this.onStateChange) this.onStateChange(false);
  }

  public resize(): void {
    if (!this.gl || !this.canvas || !this.container) return;

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;

    // Raio responsivo calibrado
    if (this.customRadius !== undefined) {
      this.radius = this.customRadius;
    } else if (width < 768) {
      this.radius = 0.095;
    } else if (width < 1200) {
      this.radius = 0.082;
    } else {
      this.radius = 0.072;
    }

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);

    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    if (this.program && this.uniforms.u_resolution) {
      this.gl.useProgram(this.program);
      this.gl.uniform2f(this.uniforms.u_resolution, this.canvas.width, this.canvas.height);
      if (this.uniforms.u_image_resolution) {
        this.gl.uniform2f(this.uniforms.u_image_resolution, this.imageAspectWidth, this.imageAspectHeight);
      }
    }
  }

  private startLoop(): void {
    const render = () => {
      if (this.isDestroyed) return;
      this.updatePhysicsAndDraw();
      this.animationFrameId = requestAnimationFrame(render);
    };
    this.animationFrameId = requestAnimationFrame(render);
  }

  private updatePhysicsAndDraw(): void {
    if (!this.gl || !this.program) return;

    const time = (performance.now() - this.startTime) * 0.001;

    // A) Cabeça persegue o mouse (lerp exponencial)
    const head = this.trailPoints[0];
    head.x += (this.targetMouse.x - head.x) * this.mouseDamping;
    head.y += (this.targetMouse.y - head.y) * this.mouseDamping;

    // B) Velocidade instantânea, suavizada (alimenta o esticamento)
    const dx = head.x - this.prevHead.x;
    const dy = head.y - this.prevHead.y;
    const instantSpeed = Math.sqrt(dx * dx + dy * dy);
    this.currentSpeed += (instantSpeed - this.currentSpeed) * 0.25;
    this.prevHead.x = head.x;
    this.prevHead.y = head.y;

    // C) Cada ponto persegue o anterior — corrente elástica
    for (let i = 1; i < TRAIL_COUNT; i++) {
      const damping = Math.min(0.55, this.trailDamping + (i / TRAIL_COUNT) * 0.08);
      this.trailPoints[i].x += (this.trailPoints[i - 1].x - this.trailPoints[i].x) * damping;
      this.trailPoints[i].y += (this.trailPoints[i - 1].y - this.trailPoints[i].y) * damping;
    }

    // D) Ciclo de vida do progresso — entra rápido, sai devagar
    if (this.isHovered) {
      this.currentProgress += (1.0 - this.currentProgress) * 0.16;
    } else {
      this.currentProgress += (0.0 - this.currentProgress) * 0.09;
    }
    if (this.currentProgress < 0.0001 && !this.isHovered) {
      this.currentProgress = 0.0;
    }

    // E) Raios afinando ao longo da cauda + expansão por velocidade
    for (let i = 0; i < TRAIL_COUNT; i++) {
      this.trailArray[i * 2] = this.trailPoints[i].x;
      this.trailArray[i * 2 + 1] = this.trailPoints[i].y;
      const t = i / (TRAIL_COUNT - 1);
      const taper = Math.pow(1.0 - t, 1.15); // 1.0 -> ~0
      const speedExpansion = 1.0 + Math.min(this.currentSpeed * 12.0, 0.45); // teto de +45%
      this.radiiArray[i] = this.radius * taper * speedExpansion;
    }

    // F) Enviar uniforms e desenhar 6 vértices
    const gl = this.gl;
    gl.useProgram(this.program);

    if (this.uniforms.u_trail) gl.uniform2fv(this.uniforms.u_trail, this.trailArray);
    if (this.uniforms.u_radii) gl.uniform1fv(this.uniforms.u_radii, this.radiiArray);
    if (this.uniforms.u_speed) gl.uniform1f(this.uniforms.u_speed, this.currentSpeed);
    if (this.uniforms.u_time) gl.uniform1f(this.uniforms.u_time, time);
    if (this.uniforms.u_progress) gl.uniform1f(this.uniforms.u_progress, this.currentProgress);
    if (this.uniforms.u_edge_softness) gl.uniform1f(this.uniforms.u_edge_softness, this.edgeSoftness);
    if (this.uniforms.u_noise_scale) gl.uniform1f(this.uniforms.u_noise_scale, this.noiseScale);
    if (this.uniforms.u_noise_strength) gl.uniform1f(this.uniforms.u_noise_strength, this.noiseStrength);
    if (this.uniforms.u_noise_speed) gl.uniform1f(this.uniforms.u_noise_speed, this.noiseSpeed);
    if (this.uniforms.u_refraction_strength) gl.uniform1f(this.uniforms.u_refraction_strength, this.refractionStrength);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  public destroy(): void {
    this.isDestroyed = true;

    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    } else {
      window.removeEventListener('resize', this.boundOnWindowResize);
    }

    const opts = { passive: true } as EventListenerOptions;
    this.container.removeEventListener('mousemove', this.boundOnMouseMove, opts);
    this.container.removeEventListener('mouseenter', this.boundOnMouseEnter, opts);
    this.container.removeEventListener('mouseleave', this.boundOnMouseLeave, opts);
    this.container.removeEventListener('touchstart', this.boundOnTouchStart, opts);
    this.container.removeEventListener('touchmove', this.boundOnTouchMove, opts);
    this.container.removeEventListener('touchend', this.boundOnTouchEnd, opts);

    if (this.gl) {
      if (this.texA) this.gl.deleteTexture(this.texA);
      if (this.texB) this.gl.deleteTexture(this.texB);
      if (this.positionBuffer) this.gl.deleteBuffer(this.positionBuffer);
      if (this.program) this.gl.deleteProgram(this.program);
      if (this.vertexShader) this.gl.deleteShader(this.vertexShader);
      if (this.fragmentShader) this.gl.deleteShader(this.fragmentShader);
      this.gl = null;
    }
  }
}
