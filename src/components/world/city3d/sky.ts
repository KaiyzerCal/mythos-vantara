// What surrounds the city: a painted sky, the sea, a far skyline, flying traffic and small drifting lights.
import * as THREE from "three";
import { Batch, clock, seeded, surface, tint } from "./kit";

export interface Mood {
  zenith: string; high: string; low: string; horizon: string; cloud: string; cloudLit: string;
  fog: string; deep: string; sun: string; sunPower: number; sunAt: THREE.Vector3; above: string; below: string; fill: number; night: boolean;
}
/** Two lights for the city: a violet dusk while it is day for you, and a moonlit night. */
export function moodFor(hour: number): Mood {
  const night = hour >= 19 || hour < 6;
  return night
    ? { zenith: "#03051a", high: "#0a1140", low: "#1c2a6e", horizon: "#39509c", cloud: "#141b46", cloudLit: "#4d6bc0", fog: "#131b45", deep: "#040818", sun: "#a9c4ff", sunPower: 2.3, sunAt: new THREE.Vector3(-0.42, 0.66, 0.62), above: "#8f9ff0", below: "#4a3a70", fill: 2, night }
    : { zenith: "#141c5c", high: "#3b3c9c", low: "#a2559f", horizon: "#ff9d78", cloud: "#4a3a86", cloudLit: "#ffb08a", fog: "#4b3a7c", deep: "#0a2c66", sun: "#ffc890", sunPower: 4.1, sunAt: new THREE.Vector3(-0.5, 0.58, 0.64), above: "#b4b8ff", below: "#7a5a80", fill: 2.7, night };
}

const SPAN = 97; // degrees from straight up to just under the horizon

/** The sky is painted once into a picture, so drawing it costs the phone almost nothing. */
function paintSky(mood: Mood, wide: number) {
  const W = wide, H = wide / 4, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!, rand = seeded(11);
  const fade = g.createLinearGradient(0, 0, 0, H);
  const at = (deg: number) => (90 - deg) / SPAN; // height above the horizon to a place in the picture
  for (const [deg, color] of [[90, mood.zenith], [45, mood.high], [16, mood.low], [3, mood.horizon], [-2, mood.fog]] as [number, string][]) fade.addColorStop(at(deg), color);
  g.fillStyle = fade; g.fillRect(0, 0, W, H);
  const sunU = (Math.atan2(mood.sunAt.z, -mood.sunAt.x) / (Math.PI * 2) + 1) % 1, sunY = at((Math.asin(mood.sunAt.y / mood.sunAt.length()) * 180) / Math.PI) * H;
  const spot = (x: number, y: number, rx: number, ry: number, color: string, a: number) => {
    g.save(); g.translate(x, y); g.scale(rx, ry);
    const s = g.createRadialGradient(0, 0, 0, 0, 0, 1), k = new THREE.Color(color).convertLinearToSRGB();
    const css = `${Math.round(k.r * 255)},${Math.round(k.g * 255)},${Math.round(k.b * 255)}`;
    s.addColorStop(0, `rgba(${css},${a})`); s.addColorStop(0.4, `rgba(${css},${a * 0.35})`); s.addColorStop(1, `rgba(${css},0)`);
    g.fillStyle = s; g.fillRect(-1, -1, 2, 2); g.restore();
  };
  // a milky band and stars, thinning towards the horizon
  g.globalCompositeOperation = "lighter";
  for (let i = 0; i < 46; i++) { const u = i / 46; spot(u * W, H * (0.3 + 0.16 * Math.sin(u * Math.PI * 2 + 1)), W * 0.05, H * (0.07 + rand() * 0.09), i % 3 ? "#5a63d8" : "#b055c0", mood.night ? 0.2 : 0.07); }
  for (let i = 0; i < (mood.night ? 1500 : 420); i++) {
    const y = Math.pow(rand(), 1.3) * H * 0.82, big = rand() < 0.05, band = Math.abs(y / H - 0.3) < 0.15;
    g.fillStyle = `rgba(${rand() < 0.3 ? "255,220,190" : "205,222,255"},${(0.3 + rand() * 0.7) * (1 - y / H) * (band ? 1 : 0.8)})`;
    const r = (big ? 1.5 : 0.75) * (W / 2048 + 0.35); g.beginPath(); g.ellipse(rand() * W, y, r / Math.max(0.3, Math.sin((y / H) * 1.69)), r, 0, 0, 7); g.fill();
  }
  // curtains of northern light at night
  if (mood.night) for (let band = 0; band < 2; band++) for (let x = 0; x < W; x += 2) {
    const u = x / W, y = H * (0.6 - band * 0.1 + 0.07 * Math.sin(u * 12.57 + band * 2) + 0.03 * Math.sin(u * 50.3)), h = H * (0.2 + 0.08 * Math.sin(u * 87.96 + band));
    const a = g.createLinearGradient(0, y - h, 0, y), k = Math.max(0, Math.sin(u * 12.57 + band * 1.7)) * 0.2;
    a.addColorStop(0, "rgba(140,70,255,0)"); a.addColorStop(0.5, `rgba(90,120,255,${k * 0.6})`); a.addColorStop(0.9, `rgba(60,255,200,${k})`); a.addColorStop(1, "rgba(60,255,200,0)");
    g.fillStyle = a; g.fillRect(x, y - h, 2, h);
  }
  for (const turn of [-1, 0, 1]) spot((sunU + turn) * W, sunY, W * 0.2, H * 0.75, mood.sun, mood.night ? 0.28 : 0.5);
  g.globalCompositeOperation = "source-over";

  // clouds from layered noise that joins up at the seam
  const w = 512, h = 128, cloud = document.createElement("canvas"); cloud.width = w; cloud.height = h;
  const cg = cloud.getContext("2d")!, px = cg.createImageData(w, h);
  const grid = Array.from({ length: 4 }, () => Float32Array.from({ length: 64 * 64 }, rand));
  const noise = (x: number, y: number) => {
    let sum = 0, amp = 0.55, fx = 8;
    for (let o = 0; o < 4; o++, amp *= 0.5, fx *= 2) {
      const gx = (x * fx) % fx, gy = y * fx * 0.9, x0 = Math.floor(gx), y0 = Math.floor(gy), tx = gx - x0, ty = gy - y0;
      const s = (v: number) => v * v * (3 - 2 * v), v = (i: number, j: number) => grid[o][((j % 64) * 64) + (((x0 + i) % fx) % 64)];
      sum += amp * THREE.MathUtils.lerp(THREE.MathUtils.lerp(v(0, y0), v(1, y0), s(tx)), THREE.MathUtils.lerp(v(0, y0 + 1), v(1, y0 + 1), s(tx)), s(ty));
    }
    return sum;
  };
  const dark = new THREE.Color(mood.cloud).convertLinearToSRGB(), lit = new THREE.Color(mood.cloudLit).convertLinearToSRGB();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = y / h, n = noise(x / w, v * 1.7), cover = THREE.MathUtils.smoothstep(n, 0.5, 0.78) * THREE.MathUtils.smoothstep(v, 0.25, 0.7) * (1 - THREE.MathUtils.smoothstep(v, 0.9, 0.95));
    const edge = THREE.MathUtils.clamp((n - noise(x / w, v * 1.7 - 0.05)) * 3.2 + 0.35, 0, 1), i = (y * w + x) * 4;
    px.data[i] = (dark.r + (lit.r - dark.r) * edge) * 255; px.data[i + 1] = (dark.g + (lit.g - dark.g) * edge) * 255; px.data[i + 2] = (dark.b + (lit.b - dark.b) * edge) * 255; px.data[i + 3] = cover * 215;
  }
  cg.putImageData(px, 0, 0);
  g.imageSmoothingQuality = "high"; g.drawImage(cloud, 0, 0, W, H);
  // the moon or the low sun, and a faint ringed planet
  const body = (u: number, y: number, r: number, inner: string, outer: string) => { const s = g.createRadialGradient(u * W - r * 0.3, y - r * 0.3, 0, u * W, y, r); s.addColorStop(0, inner); s.addColorStop(1, outer); g.fillStyle = s; g.beginPath(); g.ellipse(u * W, y, r * 1.25, r, 0, 0, 7); g.fill(); };
  body(sunU, sunY, H * 0.045, mood.night ? "#ffffff" : "#fff6dc", mood.night ? "#b9ccff" : "#ffd694");
  const planet = (sunU + 0.42) % 1;
  g.globalAlpha = 0.75; body(planet, H * 0.6, H * 0.09, mood.night ? "#5a62c8" : "#c987c9", mood.night ? "#141a4c" : "#5b4aa4");
  g.strokeStyle = mood.night ? "#8fa4ff" : "#ffc6b0"; g.lineWidth = H * 0.008; g.beginPath(); g.ellipse(planet * W, H * 0.6, H * 0.22, H * 0.03, -0.3, 0, 7); g.stroke(); g.globalAlpha = 1;
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace; map.wrapS = THREE.RepeatWrapping; map.generateMipmaps = false; map.minFilter = THREE.LinearFilter;
  return map;
}

export function makeSky(mood: Mood, wide: number) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(320, 40, 18, 0, Math.PI * 2, 0, (SPAN * Math.PI) / 180), new THREE.MeshBasicMaterial({ map: paintSky(mood, wide), side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
  m.renderOrder = -10;
  return m;
}

/** Mountains and a far city on the other shore. */
export function makeSkyline(mood: Mood) {
  const c = document.createElement("canvas"); c.width = 2048; c.height = 256;
  const g = c.getContext("2d")!, rand = seeded(29);
  const base = new THREE.Color(mood.horizon);
  for (let layer = 0; layer < 3; layer++) {
    g.fillStyle = `#${base.clone().lerp(new THREE.Color(mood.fog), 0.45 + layer * 0.25).getHexString()}`;
    if (layer < 2) {
      g.beginPath(); g.moveTo(0, 256);
      for (let x = 0; x <= 2048; x += 8) { const a = (x / 2048) * Math.PI * 2; g.lineTo(x, 256 - (layer ? 60 : 105) - Math.sin(a * 3 + layer) * 24 - Math.sin(a * 7 + layer * 2) * 18 - Math.abs(Math.sin(a * 19 + layer)) * 20 - Math.abs(Math.sin(a * 53)) * 7); }
      g.lineTo(2048, 256); g.fill();
    } else for (let i = 0; i < 120; i++) {
      const near = Math.abs(((i / 120) * 3) % 1 - 0.5) * 2, w = 8 + rand() * 20, h = 18 + rand() * 40 + (1 - near) * 75 * rand(), x = (i / 120) * 2048 + rand() * 12;
      g.fillRect(x, 256 - h, w, h); if (rand() < 0.3) g.fillRect(x + w / 2 - 1, 256 - h - 18, 2, 18);
      const keep: string = `${g.fillStyle}`;
      for (let y = 256 - h + 4; y < 250; y += 5) for (let k = 2; k < w - 2; k += 4) if (rand() < 0.35) { g.fillStyle = ["#ffd890", "#8fe3ff", "#ff9fd0"][Math.floor(rand() * 3)]; g.fillRect(x + k, y, 2, 2); }
      g.fillStyle = keep;
    }
  }
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = THREE.RepeatWrapping; map.repeat.x = 2;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(190, 190, 44, 48, 1, true), new THREE.MeshBasicMaterial({ map, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
  m.position.y = 20; m.renderOrder = -9;
  return m;
}

const WATER_NOISE = () => {
  const n = 128, c = document.createElement("canvas"); c.width = c.height = n;
  const g = c.getContext("2d")!, px = g.createImageData(n, n), rand = seeded(3);
  const waves = Array.from({ length: 22 }, () => { const o = 1 + Math.floor(rand() * 7); return { x: Math.round((rand() - 0.5) * 2 * o), y: Math.round((rand() - 0.5) * 2 * o), p: rand() * 7, a: 1 / o }; });
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let dx = 0, dy = 0;
    for (const w of waves) { const k = Math.cos(((x * w.x + y * w.y) / n) * Math.PI * 2 + w.p) * w.a; dx += k * w.x; dy += k * w.y; }
    const i = (y * n + x) * 4; px.data[i] = 128 + dx * 14; px.data[i + 1] = 128 + dy * 14; px.data[i + 2] = 0; px.data[i + 3] = 255;
  }
  g.putImageData(px, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
};

/** The sea: rippling, mirroring sky and sun, and holding the city's neon near the shore. */
export function makeSea(mood: Mood) {
  const uniforms = {
    uTime: clock, uNoise: { value: WATER_NOISE() }, uDeep: { value: new THREE.Color(mood.deep) }, uHorizon: { value: tint(mood.low, mood.deep, 0.5) }, uZenith: { value: new THREE.Color(mood.high) },
    uFog: { value: new THREE.Color(mood.fog) }, uSun: { value: new THREE.Color(mood.sun) }, uSunAt: { value: mood.sunAt.clone().normalize() }, uCity: { value: new THREE.Vector4(8.5, 8.5, 8.5, 8.5) },
  };
  const m = new THREE.Mesh(new THREE.CircleGeometry(300, 48), new THREE.ShaderMaterial({
    uniforms,
    vertexShader: "varying vec3 vAt; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vAt = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `
      varying vec3 vAt; uniform float uTime; uniform sampler2D uNoise; uniform vec3 uDeep, uHorizon, uZenith, uFog, uSun, uSunAt; uniform vec4 uCity;
      void main(){
        vec3 eye = vAt - cameraPosition; float far = length(eye); eye /= far;
        vec2 a = texture2D(uNoise, vAt.xz * vec2(.13, .1) + uTime * vec2(.012, .008)).xy - .5;
        vec2 b = texture2D(uNoise, vAt.zx * vec2(.43, .36) - uTime * vec2(.017, .021)).xy - .5;
        vec2 tilt = (a * .2 + b * .24) * mix(1., .3, smoothstep(20., 120., far));
        vec3 n = normalize(vec3(tilt.x, 1., tilt.y)), r = reflect(eye, n); r.y = abs(r.y);
        float f = .06 + .94 * pow(1. - max(dot(-eye, n), 0.), 4.);
        vec3 sky = mix(uHorizon, uZenith, smoothstep(.02, .55, r.y));
        vec3 col = mix(uDeep, sky, clamp(f * .85 + .08, 0., 1.));
        col += uSun * (pow(max(dot(r, uSunAt), 0.), 260.) * 2.2 + pow(max(dot(r, uSunAt), 0.), 18.) * .1);
        vec2 q = abs(vAt.xz - uCity.xy) - uCity.zw; float shore = length(max(q, 0.)) + min(max(q.x, q.y), 0.);
        float wave = shore + (a.x + b.y) * 1.3;
        col += mix(vec3(.05, .5, .62), vec3(.5, .2, .62), .5 + .5 * sin(vAt.x * .35 + vAt.z * .22)) * exp(-max(wave, 0.) * .34) * .34;
        col += vec3(.55, .85, .95) * (smoothstep(.16, .0, abs(fract(wave * .55 - uTime * .12) - .5) - .02) * .12) * exp(-max(shore, 0.) * .9);
        gl_FragColor = vec4(mix(col, uFog, smoothstep(60., 190., far) * .85), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  m.rotation.x = -Math.PI / 2; m.position.y = -0.85;
  return { mesh: m, fit: (size: number) => uniforms.uCity.value.set(size / 2, size / 2, size / 2, size / 2) };
}

/** Small rocks with palms, buoys and boats around the city. */
export function makeIslets(palm: (b: Batch, x: number, y: number, z: number, h: number, rand: () => number) => void, low: boolean) {
  const b = new Batch(), rand = seeded(77);
  const spots: [number, number, number][] = [[-9, 2, 2.3], [-7, 19, 1.7], [29, -7, 2.6], [12, -11, 2], [47, 12, 2.9], [14, 46, 2.7], [44, 40, 3.4], [-16, -12, 3.6], [-20, 34, 3]];
  for (const [x, z, r] of spots) {
    const rock = new THREE.IcosahedronGeometry(r, low ? 1 : 2), p = rock.attributes.position;
    for (let i = 0; i < p.count; i++) { const k = 0.85 + 0.3 * Math.abs(Math.sin(p.getX(i) * 3.1 + p.getZ(i) * 2.3 + x)); p.setXYZ(i, p.getX(i) * k, p.getY(i) * 0.34 * k, p.getZ(i) * k); }
    rock.computeVertexNormals();
    b.add(rock, "#5a5478", { x, y: -0.8, z });
    b.add(new THREE.CylinderGeometry(r * 0.62, r * 0.8, 0.14, 12), "#4f8f5c", { x, y: r * 0.27 - 0.78, z, cell: 40 });
    for (let i = 0; i < (low ? 1 : 3); i++) palm(b, x + (rand() - 0.5) * r, r * 0.27 - 0.75, z + (rand() - 0.5) * r, 1.3 + rand() * 0.9, rand);
    b.tube(0.03, 0.03, 0.5, x + r * 0.4, r * 0.27 - 0.72, z, "#2b3350").ball(0.09, x + r * 0.4, r * 0.27 - 0.18, z, "#ffd27a", { glow: 1.6, ao: false });
  }
  return b;
}

export interface Mote { at: [number, number, number]; go: [number, number, number]; fall?: number; life: number; size: number; color: THREE.ColorRepresentation; n?: number; spread?: number }
/** Smoke, sparks, fountain drops and fireflies, all moved by the graphics chip itself. */
export function makeMotes(list: Mote[], soft: boolean) {
  const at: number[] = [], go: number[] = [], col: number[] = [], info: number[] = [], rand = seeded(5), c = new THREE.Color();
  for (const m of list) for (let i = 0; i < (m.n ?? 1); i++) {
    const s = m.spread ?? 0; c.set(m.color);
    at.push(m.at[0] + (rand() - 0.5) * s, m.at[1], m.at[2] + (rand() - 0.5) * s);
    go.push(m.go[0] + (rand() - 0.5) * 0.25 * (Math.abs(m.go[1]) + 0.2), m.go[1] * (0.8 + rand() * 0.4), m.go[2] + (rand() - 0.5) * 0.25 * (Math.abs(m.go[1]) + 0.2));
    col.push(c.r, c.g, c.b); info.push(m.life * (0.8 + rand() * 0.4), rand() * 50, m.size, m.fall ?? 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3)); g.setAttribute("go", new THREE.Float32BufferAttribute(go, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setAttribute("info", new THREE.Float32BufferAttribute(info, 4));
  const points = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { uTime: clock, uTall: { value: 800 } }, transparent: true, depthWrite: false, vertexColors: true, blending: soft ? THREE.NormalBlending : THREE.AdditiveBlending,
    vertexShader: `attribute vec3 go; attribute vec4 info; uniform float uTime, uTall; varying vec4 vTone;
      void main(){ float age = mod(uTime + info.y, info.x), k = age / info.x;
        vec3 p = position + go * age; p.y -= info.w * age * age * .5; p.x += sin(age * 1.7 + info.y) * .06 * age; 
        vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        gl_PointSize = min(90., info.z * ${soft ? "(.5 + k * 1.8)" : "1."} * uTall / -mv.z); vTone = vec4(color, sin(3.1416 * k) * ${soft ? ".3" : "1."}); }`,
    fragmentShader: `varying vec4 vTone; void main(){ float d = length(gl_PointCoord - .5) * 2.; float a = ${soft ? "smoothstep(1., .1, d)" : "pow(max(0., 1. - d), 1.8)"};
      gl_FragColor = vec4(vTone.rgb, a * vTone.a);
      #include <colorspace_fragment>
      }`,
  }));
  points.frustumCulled = false;
  return points;
}

/** Little craft that follow the streets high above the roofs. */
export function makeTraffic(count: number) {
  const b = new Batch();
  b.add(new THREE.CapsuleGeometry(0.09, 0.3, 3, 8), "#dfe6f5", { rx: Math.PI / 2, ao: false, cell: 6 });
  b.add(new THREE.SphereGeometry(0.085, 8, 6), "#12203f", { y: 0.05, z: 0.07, sz: 1.5, ao: false });
  b.box(0.34, 0.025, 0.12, 0, -0.02, -0.08, "#aab6d2", { ao: false });
  for (const s of [-1, 1]) b.ball(0.035, s * 0.17, -0.01, -0.12, "#45e0ff", { glow: 2.5, ao: false }, 6);
  b.ball(0.035, 0, 0, 0.25, "#fff3c4", { glow: 2.5, ao: false }, 6);
  b.add(new THREE.ConeGeometry(0.045, 0.7, 6), "#ff5aa0", { z: -0.58, rx: -Math.PI / 2, glow: 0.9, ao: false });
  const mesh = new THREE.InstancedMesh(b.geometry(), surface(), count);
  mesh.frustumCulled = false;
  const rand = seeded(91), cars = Array.from({ length: count }, (_, i) => ({ lane: Math.floor(rand() * 12), across: i % 2 === 0, way: rand() < 0.5 ? 1 : -1, high: 4.3 + rand() * 1.9, speed: 1.6 + rand() * 1.8, off: rand() * 60 }));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  return { mesh, fly(t: number, size: number) {
    cars.forEach((c, i) => {
      const lanes = Math.max(1, Math.round((size - 1) / 4) + 1), line = (c.lane % lanes) * 4 + 0.5 + c.way * 0.16, span = size + 36;
      const along = ((c.off + t * c.speed) % span) * c.way + (c.way > 0 ? -18 : size + 18), y = c.high + Math.sin(t * 0.8 + c.off) * 0.08;
      p.set(c.across ? along : line, y, c.across ? line : along);
      q.setFromAxisAngle(up, c.across ? (c.way * Math.PI) / 2 : c.way > 0 ? 0 : Math.PI);
      mesh.setMatrixAt(i, m.compose(p, q, one));
    });
    mesh.instanceMatrix.needsUpdate = true;
  } };
}
