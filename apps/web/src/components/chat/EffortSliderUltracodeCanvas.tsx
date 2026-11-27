import { useEffect, useEffectEvent, useRef } from "react";

import { observeResize } from "~/lib/observeResize";
import { hexToRgb } from "./effortSlider.logic";

const ULTRA_VERT = `#version 300 es
layout(location=0) in vec2 a_pos;
out vec2 v_uv;
void main(){ v_uv=a_pos*0.5+0.5; gl_Position=vec4(a_pos,0.0,1.0); }
`;

const ULTRA_FRAG_SIM = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 fc;
uniform float u_time, u_slider, u_elapsed;
uniform vec3 u_ember, u_glow, u_core;
uniform sampler2D u_back;
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
void main(){
  vec2 uv=v_uv;
  vec2 g=uv*vec2(72.0,6.0);
  vec2 id=floor(g);
  vec2 cf=fract(g);
  float h=hash(id);
  vec2 ap=abs(cf-0.5);
  float cell=smoothstep(0.34,0.22,max(ap.x*0.9,ap.y));
  vec3 prev=texture(u_back,uv).rgb;
  float fade_mask = smoothstep(0.0, 0.45, uv.x);
  vec3 decay = prev * 0.90 * fade_mask;
  float act=smoothstep(0.95,1.0,u_slider);
  if(act<0.01||u_elapsed<0.0){ fc=vec4(decay,1.0); return; }
  float t=u_time;
  float cellDelay = h * 1.2;
  float cellAge   = max(u_elapsed - cellDelay, 0.0);
  float ignited   = step(0.001, cellAge);
  float cellSpd   = 0.85 + h * 0.30;
  float eased = 1.0 - pow(1.0 - clamp(cellAge / 2.5, 0.0, 1.0), 3.0);
  float dist  = eased * u_slider * cellSpd * ignited;
  float cellOff = (h - 0.5) * 0.05;
  float front   = max(u_slider - dist - cellOff, 0.02);
  float tail    = max(u_slider - front, 0.001);
  float inZ   = step(front - 0.003, uv.x) * step(uv.x, u_slider + 0.003);
  float dn    = clamp(max(u_slider - uv.x, 0.0) / tail, 0.0, 1.0);
  float bright = pow(1.0 - dn, 0.65);
  bright = max(bright, 0.04 * ignited) * inZ;
  bright *= 1.0 - smoothstep(0.94, 1.05, dn);
  float es = mix(0.15, 0.5, min(u_elapsed / 1.0, 1.0));
  float vy = abs(uv.y - 0.5) * 2.0;
  float vf = pow(max(1.0 - vy * vy * 0.45, 0.0), 0.75);
  float ts = mix(0.85, 1.0, min(u_elapsed / 1.5, 1.0));
  float f1 = sin(uv.x * 30.0 + t * 15.0 * ts + h * 6.28);
  float f2 = sin(uv.x * 17.0 + t * 8.0 * ts + h * 3.14);
  float f3 = sin(uv.x * 52.0 + t * 25.0 * ts + h * 10.0);
  float flame = smoothstep(0.08, 0.92, (f1 + f2 * 0.5 + f3 * 0.25) * 0.35 + 0.5);
  float r1 = sin(dn * 16.0 - t * 5.0 * ts + h * 3.0);
  float r2 = sin(dn * 8.0 - t * 2.5 * ts + h * 5.0);
  float rhythm = smoothstep(-0.15, 0.55, r1) * (r2 * 0.5 + 0.5);
  rhythm = pow(max(rhythm, 0.0), 1.2);
  float avgSpd = dist / max(cellAge, 0.001);
  float age    = max(cellAge - max(u_slider - uv.x, 0.0) / max(avgSpd, 0.001), 0.0);
  float flash  = step(0.0, age) * exp(-age * 3.2);
  float sp  = fract(t * (0.38 + h * 0.15) + h * 7.0);
  float sX  = u_slider - sp * tail;
  float sY  = 0.5 + sin(sp * 11.0 + h * 6.28) * 0.28;
  float spark = smoothstep(0.014, 0.0, abs(uv.x - sX))
              * smoothstep(0.18, 0.0, abs(uv.y - sY))
              * (1.0 - sp) * (1.0 - sp) * es;
  float energy = bright * vf * (flame * 0.42 + rhythm * 0.38)
               + flash * bright * vf * 0.55
               + spark * 0.7 * inZ;
  energy *= es;
  float edgeBase = exp(-pow((uv.x - front) * 18.0, 2.0));
  float ef1 = sin(uv.x * 45.0 + t * 20.0 * ts + h * 6.28) * 0.5 + 0.5;
  float ef2 = sin(uv.x * 28.0 + t * 11.0 * ts + h * 3.14) * 0.5 + 0.5;
  float edge = edgeBase * (0.25 + ef1 * ef2 * 1.5) * 1.6 * act * es;
  float leadD    = front - uv.x;
  float leadZone = smoothstep(0.07, 0.0, leadD) * step(0.0, leadD) * vf;
  float h2       = hash(id + vec2(99.0, 33.0));
  float leadF    = sin(leadD * 100.0 + t * 20.0 * ts + h2 * 6.28) * 0.5 + 0.5;
  float leadSpark = leadZone * step(0.6, h2) * leadF * act * es * 0.5;
  float total = energy + edge + leadSpark;
  vec3 ember = u_ember;
  vec3 wpur  = u_glow;
  vec3 wht   = u_core;
  float temp = 1.0 - dn;
  vec3 col   = mix(ember, wpur, temp);
  col        = mix(col, wht, pow(temp, 4.5));
  col       *= total;
  float pulse = sin(t * 2.8) * 0.15 + 1.0;
  float core  = exp(-pow((uv.x - u_slider) * 16.0, 2.0));
  col += wht * core * 2.2 * pulse * act * es;
  col += wpur * exp(-pow((uv.x - u_slider) * 3.5, 2.0)) * 0.12 * act * es;
  col *= cell;
  col *= fade_mask;
  fc = vec4(min(decay + col, vec3(1.5)), 1.0);
}
`;

const ULTRA_FRAG_BLUR = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 fc;
uniform sampler2D u_tex;
uniform vec2 u_dir, u_res;
uniform float u_ext;
vec3 s(vec2 uv){
  vec3 c=texture(u_tex,uv).rgb;
  return u_ext>0.5 && dot(c,vec3(0.2126,0.7152,0.0722))<0.3 ? vec3(0.0) : c;
}
void main(){
  vec2 o=u_dir*1.8/u_res;
  vec3 r=s(v_uv)*0.227027;
  r+=s(v_uv+o)*0.194595;    r+=s(v_uv-o)*0.194595;
  r+=s(v_uv+o*2.0)*0.121622;r+=s(v_uv-o*2.0)*0.121622;
  r+=s(v_uv+o*3.0)*0.054054;r+=s(v_uv-o*3.0)*0.054054;
  fc=vec4(r,1.0);
}
`;

const ULTRA_FRAG_COMP = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 fc;
uniform sampler2D u_scene, u_glow;
void main(){
  vec3 s=texture(u_scene,v_uv).rgb;
  vec3 g=texture(u_glow,v_uv).rgb;
  fc=vec4(1.0-exp(-(s+g*1.2+s*g*0.35)*1.15),1.0);
}
`;

interface RenderTarget {
  readonly fbo: WebGLFramebuffer;
  readonly tex: WebGLTexture;
}

function startUltracode(canvas: HTMLCanvasElement, color: string, fail: () => void): () => void {
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error("WebGL2 unavailable");

  let disposed = false;
  let frame = 0;
  let targets: Array<RenderTarget> = [];
  let stopResize = () => {};
  let intersection: IntersectionObserver | undefined;
  let visible = true;
  let started = performance.now();
  const programs: Array<WebGLProgram> = [];
  const shaders: Array<WebGLShader> = [];
  let vao: WebGLVertexArrayObject | null = null;
  let buffer: WebGLBuffer | null = null;

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const lost = (event: Event) => {
    event.preventDefault();
    stop();
    fail();
  };

  let drawHandler: (time: number) => void = () => {};

  const wake = () => {
    stop();
    if (!disposed && visible && !document.hidden) {
      frame = requestAnimationFrame(drawHandler);
    }
  };

  const visibility = () => wake();

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    stop();
    stopResize();
    intersection?.disconnect();
    document.removeEventListener("visibilitychange", visibility);
    canvas.removeEventListener("webglcontextlost", lost);
    for (const target of targets) {
      gl.deleteFramebuffer(target.fbo);
      gl.deleteTexture(target.tex);
    }
    targets = [];
    for (const program of programs) gl.deleteProgram(program);
    for (const shader of shaders) gl.deleteShader(shader);
    if (buffer) gl.deleteBuffer(buffer);
    if (vao) gl.deleteVertexArray(vao);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };

  const abort = () => {
    cleanup();
    fail();
  };

  try {
    const compileShader = (type: number, source: string): WebGLShader => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Shader allocation failed");
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error("Effect shader compilation failed");
      }
      return shader;
    };

    const vertex = compileShader(gl.VERTEX_SHADER, ULTRA_VERT);

    const createProgram = (source: string) => {
      const program = gl.createProgram();
      if (!program) throw new Error("Program allocation failed");
      programs.push(program);
      gl.attachShader(program, vertex);
      gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, source));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error("Effect program link failed");
      }
      const uniforms = new Map<string, WebGLUniformLocation | null>();
      return {
        id: program,
        u(name: string) {
          if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name));
          return uniforms.get(name) ?? null;
        },
      };
    };

    const sim = createProgram(ULTRA_FRAG_SIM);
    const blur = createProgram(ULTRA_FRAG_BLUR);
    const comp = createProgram(ULTRA_FRAG_COMP);

    vao = gl.createVertexArray();
    buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error("Geometry allocation failed");
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const [r, g, b] = hexToRgb(color).map((value) => value / 255) as [number, number, number];
    const ember: readonly [number, number, number] = [r * 0.32, g * 0.32, b * 0.32];
    const glow: readonly [number, number, number] = [r, g, b];
    const core: readonly [number, number, number] = [
      r + (1 - r) * 0.85,
      g + (1 - g) * 0.85,
      b + (1 - b) * 0.85,
    ];

    const makeTarget = (): RenderTarget => {
      const fbo = gl.createFramebuffer();
      const tex = gl.createTexture();
      if (!fbo || !tex) throw new Error("Framebuffer allocation failed");
      const target = { fbo, tex };
      targets.push(target);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        canvas.width,
        canvas.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("Effect framebuffer unavailable");
      }
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return target;
    };

    const resize = () => {
      if (disposed) return;
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(bounds.width * ratio));
      const height = Math.max(1, Math.round(bounds.height * ratio));
      if (width === canvas.width && height === canvas.height && targets.length === 4) return;
      canvas.width = width;
      canvas.height = height;
      for (const target of targets) {
        gl.deleteFramebuffer(target.fbo);
        gl.deleteTexture(target.tex);
      }
      targets = [];
      for (let i = 0; i < 4; i++) makeTarget();
      started = performance.now();
    };

    const pass = (program: ReturnType<typeof createProgram>, target: RenderTarget | null) => {
      gl.useProgram(program.id);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
    };

    const bindTexture = (tex: WebGLTexture, unit: number) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    };

    const render = (time: number) => {
      if (targets.length < 4 || !vao) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindVertexArray(vao);
      const targetA = targets[0]!;
      const targetB = targets[1]!;
      const targetH = targets[2]!;
      const targetV = targets[3]!;

      pass(sim, targetB);
      gl.uniform1f(sim.u("u_time"), time / 1000);
      gl.uniform1f(sim.u("u_elapsed"), (time - started) / 1000);
      gl.uniform1f(sim.u("u_slider"), 1);
      gl.uniform3f(sim.u("u_ember"), ember[0], ember[1], ember[2]);
      gl.uniform3f(sim.u("u_glow"), glow[0], glow[1], glow[2]);
      gl.uniform3f(sim.u("u_core"), core[0], core[1], core[2]);
      bindTexture(targetA.tex, 0);
      gl.uniform1i(sim.u("u_back"), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      pass(blur, targetH);
      gl.uniform2f(blur.u("u_res"), canvas.width, canvas.height);
      gl.uniform2f(blur.u("u_dir"), 1, 0);
      gl.uniform1f(blur.u("u_ext"), 1);
      bindTexture(targetB.tex, 0);
      gl.uniform1i(blur.u("u_tex"), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      pass(blur, targetV);
      gl.uniform2f(blur.u("u_dir"), 0, 1);
      gl.uniform1f(blur.u("u_ext"), 0);
      bindTexture(targetH.tex, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      pass(comp, null);
      bindTexture(targetB.tex, 0);
      gl.uniform1i(comp.u("u_scene"), 0);
      bindTexture(targetV.tex, 1);
      gl.uniform1i(comp.u("u_glow"), 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      targets[0] = targetB;
      targets[1] = targetA;
    };

    drawHandler = (time: number) => {
      frame = 0;
      if (disposed || document.hidden || !visible) return;
      try {
        render(time);
        frame = requestAnimationFrame(drawHandler);
      } catch {
        abort();
      }
    };

    resize();
    stopResize = observeResize(canvas, () => {
      try {
        resize();
      } catch {
        abort();
      }
    });
    if (typeof IntersectionObserver !== "undefined") {
      intersection = new IntersectionObserver((entries) => {
        visible = entries[0]?.isIntersecting !== false;
        wake();
      });
      intersection.observe(canvas);
    }
    canvas.addEventListener("webglcontextlost", lost);
    document.addEventListener("visibilitychange", visibility);
    wake();
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function EffortSliderUltracodeCanvas(props: {
  readonly color: string;
  readonly onFailure: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleFailure = useEffectEvent(() => {
    props.onFailure();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the canvas WebGL2 context, framebuffers, and RAF loop until unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let dispose: (() => void) | undefined;
    let active = true;
    // Settle asynchronously so a style-change reset cannot erase an immediate fallback.
    const fail = () => {
      void Promise.resolve().then(() => {
        if (active) handleFailure();
      });
    };
    try {
      dispose = startUltracode(canvas, props.color, fail);
    } catch {
      fail();
    }
    return () => {
      active = false;
      dispose?.();
    };
  }, [props.color]);

  return <canvas ref={canvasRef} className="t3-effort-slider-ultracode" aria-hidden="true" />;
}
