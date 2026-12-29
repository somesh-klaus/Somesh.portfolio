/* The circuit board. One long board, nine stops, one camera that follows the current between them.
   y is up, +z is towards the viewer, and one unit is roughly a centimetre on a very large board. */
(function () {
  "use strict";

  const TAU = Math.PI * 2;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const SW = [6.5, 9.1]; // where the power switch sits
  const smooth = (t) => t * t * t * (t * (t * 6 - 15) + 10);

  /* at: position on the board. look: offset of the point the camera looks at. az, el: camera angle in degrees.
     w, h: size that has to fit in the free part of the screen. side: which half the part sits in. */
  const STOPS = [
    { id: "top", at: [0, 0], look: [0, 0, 0.4], az: 0, el: 60, w: 27, h: 9, side: 0 },
    { id: "glasses", at: [38, 4], look: [0, 2.6, 0.6], az: -20, el: 24, w: 13, h: 9.5, side: 1 },
    { id: "cart", at: [42, 40], look: [0, 3, 0.8], az: 24, el: 27, w: 13.5, h: 11.5, side: -1 },
    { id: "mood", at: [6, 44], look: [0, 2.3, 0.4], az: -14, el: 28, w: 11.5, h: 8, side: 1 },
    { id: "library", at: [-30, 42], look: [0, 3, 0.4], az: 20, el: 24, w: 12, h: 8.5, side: -1 },
    { id: "services", at: [-34, 78], look: [0, 3.3, 0.4], az: -18, el: 22, w: 13, h: 9, side: 1 },
    { id: "journey", at: [6, 82], look: [0, 0.4, 0.4], az: 16, el: 42, w: 12, h: 9, side: -1, pan: 13 },
    { id: "about", at: [46, 82], look: [0, 0.4, -1], az: 0, el: 60, w: 18.4, h: 10, side: 1 },
    { id: "contact", at: [50, 118], look: [0, 1.0, 0.4], az: 18, el: 36, w: 13, h: 12, side: -1 },
  ];

  window.startBoard = async function (canvas, { still, onPick }) {
    const [THREE, { mergeGeometries }, { RoundedBoxGeometry }, { RoomEnvironment }] = await Promise.all([
      import("three"),
      import("three/addons/utils/BufferGeometryUtils.js"),
      import("three/addons/geometries/RoundedBoxGeometry.js"),
      import("three/addons/environments/RoomEnvironment.js"),
    ]);
    await Promise.allSettled([document.fonts.load("600 40px Barlow"), document.fonts.load("600 40px 'Barlow Condensed'")]);

    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x052418);
    scene.fog = new THREE.Fog(0x052418, 42, 120);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 200);

    const key = new THREE.DirectionalLight(0xfff0d8, 2.4);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -19, right: 19, top: 19, bottom: -19, near: 1, far: 70 });
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.03;
    key.shadow.autoUpdate = false;
    scene.add(key, key.target);

    // A fixed sequence, so the board is laid out the same way on every visit.
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    /* ---------- materials ---------- */

    const std = (color, roughness = 0.5, metalness = 0, more = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more });
    const M = {
      gold: std(0xffc552, 0.24, 1),
      tin: std(0xdfe3e6, 0.3, 1),
      steel: std(0xb9c0c5, 0.22, 1),
      alu: std(0xcfd4d8, 0.42, 1),
      black: std(0x15171a, 0.48),
      gloss: std(0x0c0d0f, 0.16),
      grey: std(0x3a3f45, 0.6),
      white: std(0xf1efe6, 0.5),
      blue: std(0x0f4fa8, 0.4),
      redPcb: std(0xa81622, 0.4),
      red: std(0xd8202c, 0.4),
      yellow: std(0xffc31f, 0.35),
      orange: std(0xf0701c, 0.45),
      greenWire: std(0x1fa35a, 0.45),
      blueWire: std(0x2b6fe0, 0.45),
      track: std(0x158052, 0.34),
      glass: std(0xcfeaf5, 0.04, 0.1, { transparent: true, opacity: 0.2, depthWrite: false }),
    };

    /* ---------- a small kit for building parts and merging them by material ---------- */

    const q = new THREE.Quaternion(), e = new THREE.Euler();
    const compose = (pos, rot, scale) =>
      new THREE.Matrix4().compose(V(...pos), q.setFromEuler(e.set(...rot)).clone(), typeof scale === "number" ? V(scale, scale, scale) : V(...scale));

    class Kit {
      constructor(parent) {
        this.parent = parent;
        this.lists = new Map();
        this.base = new THREE.Matrix4();
      }
      at(pos = [0, 0, 0], rot = [0, 0, 0], scale = 1) {
        this.base = compose(pos, rot, scale);
        return this;
      }
      add(mat, geo, pos = [0, 0, 0], rot = [0, 0, 0], scale = 1) {
        const g = geo.index ? geo.toNonIndexed() : geo.clone();
        for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(name)) g.deleteAttribute(name);
        g.clearGroups();
        g.applyMatrix4(compose(pos, rot, scale)).applyMatrix4(this.base);
        if (!this.lists.has(mat)) this.lists.set(mat, []);
        this.lists.get(mat).push(g);
        return this;
      }
      box(mat, size, pos, rot, r = 0) {
        return this.add(mat, r ? new RoundedBoxGeometry(...size, 3, r) : new THREE.BoxGeometry(...size), pos, rot);
      }
      cyl(mat, r, h, pos, rot, r2 = r, seg = 32) {
        return this.add(mat, new THREE.CylinderGeometry(r2, r, h, seg), pos, rot);
      }
      ball(mat, r, pos, scale = 1) {
        return this.add(mat, new THREE.SphereGeometry(r, 24, 16), pos, [0, 0, 0], scale);
      }
      tube(mat, points, r, { closed = false, seg = 40, sides = 10, straight = false } = {}) {
        const pts = points.map((p) => V(...p));
        let path;
        if (straight) {
          path = new THREE.CurvePath();
          for (let i = 0; i < pts.length - 1; i++) path.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
        } else path = new THREE.CatmullRomCurve3(pts, closed, "centripetal");
        return this.add(mat, new THREE.TubeGeometry(path, seg, r, sides, closed));
      }
      flush() {
        for (const [mat, list] of this.lists) {
          const mesh = new THREE.Mesh(mergeGeometries(list), mat);
          mesh.castShadow = !mat.transparent;
          mesh.receiveShadow = true;
          this.parent.add(mesh);
        }
        this.lists.clear();
      }
    }

    const drawn = (w, h, paint) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const texture = new THREE.CanvasTexture(c);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      const redraw = (...args) => {
        const g = c.getContext("2d");
        g.clearRect(0, 0, w, h);
        paint(g, w, h, ...args);
        texture.needsUpdate = true;
      };
      return { texture, redraw };
    };

    // White print on the board, the way part numbers are printed on real ones.
    function print(parent, text, x, z, size = 0.8, { rot = 0, align = "center", colour = "#eef4ee", y = 0.03 } = {}) {
      const g = document.createElement("canvas").getContext("2d");
      const px = 72, font = `600 ${px}px Barlow, sans-serif`;
      g.font = font;
      const w = Math.ceil(g.measureText(text).width) + 12, h = Math.ceil(px * 1.25);
      const t = drawn(w, h, (c) => {
        c.font = font;
        c.fillStyle = colour;
        c.textBaseline = "middle";
        c.fillText(text, 6, h / 2);
      });
      t.redraw();
      const W = (w / px) * size, H = (h / px) * size;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ map: t.texture, transparent: true, roughness: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      mesh.rotation.set(-Math.PI / 2, 0, rot);
      const shift = align === "left" ? W / 2 : align === "right" ? -W / 2 : 0;
      mesh.position.set(x + shift * Math.cos(rot), y, z - shift * Math.sin(rot));
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    }

    /* ---------- copper: bevelled tracks, plus a glow that carries the current ---------- */

    // Shift a polyline sideways, with mitred corners.
    function offset(points, d, closed) {
      const n = points.length;
      return points.map((p, i) => {
        const a = points[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = points[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
        const dir = (u, v) => {
          const l = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1;
          return [(v[0] - u[0]) / l, (v[1] - u[1]) / l];
        };
        const d1 = a === p ? dir(p, b) : dir(a, p), d2 = b === p ? d1 : dir(p, b);
        const nx = -(d1[1] + d2[1]), ny = d1[0] + d2[0], l = Math.hypot(nx, ny) || 1;
        const k = d / Math.max(0.3, (nx * -d1[1] + ny * d1[0]) / l);
        return [p[0] + (nx / l) * k, p[1] + (ny / l) * k];
      });
    }

    const copper = new Map(); // material -> { pos, nor }
    const glow = { pos: [], dist: [], side: [] };

    // Points are [x, z]. from: how far along the current this track starts.
    function track(points, width, mat, { closed = false, from = 0, height = 0.05, live = true } = {}) {
      if (!copper.has(mat)) copper.set(mat, { pos: [], nor: [] });
      const out = copper.get(mat);
      const pts = closed ? [...points, points[0]] : points;
      const edge = (d) => {
        const o = offset(points, d, closed);
        return closed ? [...o, o[0]] : o;
      };
      const rails = [[-width / 2, 0.005], [-width * 0.36, height], [width * 0.36, height], [width / 2, 0.005]].map(([d, y]) => edge(d).map(([x, z]) => [x, y, z]));
      const glowRails = [edge(-width * 1.9), edge(width * 1.9)];
      let dist = from;
      for (let i = 0; i < pts.length - 1; i++) {
        const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        const sx = -(pts[i + 1][1] - pts[i][1]) / len, sz = (pts[i + 1][0] - pts[i][0]) / len;
        [[-0.75, 0.66], [0, 1], [0.75, 0.66]].forEach(([s, up], r) => {
          const a = rails[r][i], b = rails[r + 1][i], c = rails[r + 1][i + 1], d = rails[r][i + 1];
          for (const p of [a, b, c, a, c, d]) {
            out.pos.push(...p);
            out.nor.push(sx * s, up, sz * s);
          }
        });
        if (live) {
          const y = height + 0.03;
          const [a, b, c, d] = [glowRails[0][i], glowRails[1][i], glowRails[1][i + 1], glowRails[0][i + 1]];
          for (const [p, side, at] of [[a, -1, 0], [b, 1, 0], [c, 1, len], [a, -1, 0], [c, 1, len], [d, -1, len]]) {
            glow.pos.push(p[0], y, p[1]);
            glow.side.push(side);
            glow.dist.push(dist + at);
          }
        }
        dist += len;
      }
      return dist;
    }

    const bundle = (points, count, pitch, width, mat, opts) => {
      let end = 0;
      for (let i = 0; i < count; i++) {
        const line = offset(points, (i - (count - 1) / 2) * pitch, opts.closed);
        end = Math.max(end, track(line, width, mat, opts));
        if (!opts.closed && opts.pads) for (const p of [line[0], line[line.length - 1]]) vias.push([p[0], p[1], width * 1.15]);
      }
      return end;
    };
    const vias = []; // x, z, radius

    /* ---------- the name, routed like a bus: every stroke is five parallel tracks ---------- */

    const LETTERS = {
      S: { w: 4, lines: [[[4, 6], [1, 6], [0, 5], [0, 4], [1, 3], [3, 3], [4, 2], [4, 1], [3, 0], [0, 0]]] },
      O: { w: 4, closed: true, lines: [[[1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1], [0, 5]]] },
      M: { w: 6, lines: [[[0, 0], [0, 5], [1, 6], [5, 6], [6, 5], [6, 0]], [[3, 4.7], [3, 0]]] },
      E: { w: 4, lines: [[[4, 6], [1, 6], [0, 5], [0, 1], [1, 0], [4, 0]], [[1.25, 3], [3.6, 3]]] },
      H: { w: 4, lines: [[[0, 6], [0, 0]], [[4, 6], [4, 0]], [[1.25, 3], [2.75, 3]]] },
    };
    const S = 0.6, GAP = 2.7;
    const total = [..."SOMESH"].reduce((s, l) => s + LETTERS[l].w + GAP, -GAP);
    let pen = -total / 2;
    [..."SOMESH"].forEach((ch, i) => {
      const L = LETTERS[ch];
      for (const line of L.lines) {
        bundle(line.map(([x, y]) => [(x + pen) * S, (3 - y) * S]), 5, 0.36 * S, 0.21 * S, M.gold, { closed: L.closed, from: 4 + i * 5, height: 0.07, pads: true });
      }
      pen += L.w + GAP;
    });

    /* ---------- the bus that links every stop ---------- */

    // 45 degree corners only, like a real layout.
    function route(a, b, lane) {
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const c = 4;
      if (Math.abs(dx) > Math.abs(dz)) {
        const mid = (a[0] + b[0]) / 2, s = Math.sign(dx), t = Math.sign(dz) || 1, m = Math.abs(dz) / 2;
        return [[a[0], a[1] + lane], [mid - s * m, a[1] + lane], [mid + s * m, a[1] + lane + t * m * 2], [b[0], b[1] + lane]];
      }
      const s = Math.sign(dz), t = Math.sign(dx) || 1, m = Math.abs(dx);
      return [[a[0], a[1] + lane], [a[0], b[1] + lane - s * (m + c)], [a[0] + t * m, b[1] + lane - s * c], [b[0], b[1] + lane]];
    }
    const LANE = 5.2; // the bus passes in front of each part
    const spine = [[-19, LANE]];
    for (let i = 0; i < STOPS.length - 1; i++) {
      for (const p of route(STOPS[i].at, STOPS[i + 1].at, LANE)) {
        const l = spine[spine.length - 1];
        if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.5) spine.push(p);
      }
    }
    spine.push([STOPS[8].at[0] + 14, STOPS[8].at[1] + LANE]);
    const straight = spine.filter((p, i) => {
      if (!i || i === spine.length - 1) return true;
      const a = spine[i - 1], b = spine[i + 1];
      return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 0.01;
    });
    bundle(straight, 7, 0.34, 0.17, M.track, { from: 0, height: 0.035, pads: true });

    const busGap = (x, z) => {
      let best = 1e9;
      for (let i = 0; i < straight.length - 1; i++) {
        const [a, b] = [straight[i], straight[i + 1]];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz), 0, 1);
        best = Math.min(best, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t));
      }
      return best;
    };
    const inStop = (x, z, m = 0) => (Math.abs(x - SW[0]) < 4.4 + m && Math.abs(z - SW[1]) < 2 + m) || STOPS.some((s, i) => Math.abs(x - s.at[0]) < (i === 0 ? 14 : i === 6 ? 17 : 9) + m && Math.abs(z - s.at[1]) < 6 + m);

    /* ---------- the board itself ---------- */

    const weave = drawn(512, 512, (g, w) => {
      g.fillStyle = "#07482d";
      g.fillRect(0, 0, w, w);
      for (let i = 0; i < w; i += 8) {
        g.fillStyle = `rgba(255,255,255,${0.008 + (i % 16 ? 0.008 : 0)})`;
        g.fillRect(i, 0, 4, w);
        g.fillStyle = `rgba(0,0,0,${0.02 + (i % 16 ? 0.012 : 0)})`;
        g.fillRect(0, i, w, 4);
      }
    });
    weave.redraw();
    weave.texture.wrapS = weave.texture.wrapT = THREE.RepeatWrapping;
    weave.texture.repeat.set(70, 70);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), std(0xffffff, 0.36, 0, { map: weave.texture }));
    board.rotation.x = -Math.PI / 2;
    board.position.set(8, 0, 58);
    board.receiveShadow = true;
    scene.add(board);

    // Filler routing: short bundles that keep clear of the stops and the bus.
    const routed = [];
    for (let i = 0; i < 700; i++) {
      const x = Math.round(-62 + rnd() * 140), z = Math.round(-22 + rnd() * 160);
      const flip = rnd() < 0.5, a = 3 + rnd() * 7, k = (1 + rnd() * 3) * (rnd() < 0.5 ? -1 : 1), b = 2 + rnd() * 6;
      const pts = [[0, 0], [a, 0], [a + Math.abs(k), k], [a + Math.abs(k) + b, k]].map(([u, v]) => (flip ? [x + v, z + u] : [x + u, z + v]));
      const lanes = 1 + Math.floor(rnd() * 5), cells = new Set();
      for (let s = 0; s < pts.length - 1; s++) {
        const [p, r] = [pts[s], pts[s + 1]], n = Math.ceil(Math.hypot(r[0] - p[0], r[1] - p[1]) / 0.7);
        for (let j = 0; j <= n; j++) cells.add([lerp(p[0], r[0], j / n), lerp(p[1], r[1], j / n)]);
      }
      if ([...cells].some(([u, v]) => busGap(u, v) < 2 || inStop(u, v, 0.8) || routed.some(([a, b]) => Math.abs(a - u) < 1.7 && Math.abs(b - v) < 1.7))) continue;
      routed.push(...cells);
      bundle(pts, lanes, 0.3, 0.13, M.track, { height: 0.025, live: false, pads: true });
    }

    for (const [mat, { pos, nor }] of copper) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
      const mesh = new THREE.Mesh(g, mat.clone());
      mesh.material.side = THREE.DoubleSide;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }

    const current = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uFront: { value: 0 } },
      vertexShader: `attribute float aDist, aSide; varying float vD, vS, vF;
        void main(){ vD = aDist; vS = aSide; vec4 p = modelViewMatrix * vec4(position, 1.); vF = smoothstep(80., 25., -p.z); gl_Position = projectionMatrix * p; }`,
      fragmentShader: `uniform float uTime, uFront; varying float vD, vS, vF;
        void main(){
          float on = smoothstep(uFront, uFront - 1.5, vD);
          float edge = exp(-pow((vD - uFront) / 1.6, 2.));
          float p = fract((vD - uTime * 9.) / 15.);
          float q = fract(p + .37);
          float pulse = pow(p, 14.) * smoothstep(1., .95, p) + .5 * pow(q, 22.) * smoothstep(1., .96, q);
          float core = exp(-vS * vS * 9.);
          float a = core * (on * (.1 + pulse * 1.15) + edge * 1.4) * vF;
          gl_FragColor = vec4(vec3(1., .8, .38) * a, 1.);
        }`,
    });
    {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(glow.pos, 3));
      g.setAttribute("aDist", new THREE.Float32BufferAttribute(glow.dist, 1));
      g.setAttribute("aSide", new THREE.Float32BufferAttribute(glow.side, 1));
      scene.add(new THREE.Mesh(g, current));
    }

    /* ---------- small parts scattered over the board ---------- */

    const dummy = new THREE.Object3D();
    function many(geo, mat, places, colours) {
      const mesh = new THREE.InstancedMesh(geo, mat, places.length);
      places.forEach(({ x, y = 0, z, r = 0, s = 1 }, i) => {
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, r, 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        if (colours) mesh.setColorAt(i, new THREE.Color(colours[i % colours.length]));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      scene.add(mesh);
      return mesh;
    }
    const geoOf = (build) => {
      const holder = new THREE.Group(), k = new Kit(holder);
      build(k);
      k.flush();
      return holder.children[0].geometry;
    };

    const ring = new THREE.RingGeometry(0.45, 1, 14).rotateX(-Math.PI / 2);
    const viaMesh = many(ring, M.gold, vias.map(([x, z, s]) => ({ x, z, y: 0.075, s })));
    viaMesh.castShadow = false;
    const holes = many(new THREE.CircleGeometry(0.46, 10).rotateX(-Math.PI / 2), M.gloss, vias.map(([x, z, s]) => ({ x, z, y: 0.074, s })));
    holes.castShadow = false;

    const spots = { smd: [], chip: [], can: [], led: [] };
    const taken = [];
    for (let i = 0; i < 2600; i++) {
      const kind = i < 160 ? "chip" : i < 420 ? "can" : i < 700 ? "led" : "smd";
      const size = { chip: 2.6, can: 1.1, led: 0.8, smd: 0.75 }[kind];
      const x = -60 + rnd() * 136, z = -20 + rnd() * 156;
      if (busGap(x, z) < 1.6 + size || inStop(x, z, size)) continue;
      if (taken.some(([u, v, s]) => Math.abs(u - x) < s + size && Math.abs(v - z) < s + size)) continue;
      taken.push([x, z, size]);
      spots[kind].push({ x, z, r: (Math.floor(rnd() * 4) * Math.PI) / 2 });
    }
    // a few set by hand, to frame the name
    for (const [kind, x, z, r] of [["chip", -10.5, -5.2, 0], ["can", -14.6, -3.2, 0], ["can", -14.6, -0.9, 0], ["can", 14.4, -3.4, 0], ["led", -5.6, -4.6, 0], ["led", -4.4, -4.6, 0], ["led", -3.2, -4.6, 0], ["chip", 9.6, -5.2, 0], ["smd", 0, -4.8, 0], ["smd", 1.6, -4.8, 0], ["smd", 3.2, -4.8, 0], ["smd", 4.8, -4.8, 0], ["smd", 14.4, 0.6, Math.PI / 2], ["smd", 14.4, 2.2, Math.PI / 2]]) spots[kind].push({ x, z, r });

    many(geoOf((k) => k.box(M.black, [0.62, 0.26, 0.42], [0, 0.17, 0])), std(0xffffff, 0.5), spots.smd, ["#1b1d20", "#b48a5a", "#1b1d20", "#8f7a63", "#23262a"]);
    many(geoOf((k) => k.box(M.tin, [0.18, 0.28, 0.44], [-0.36, 0.16, 0]).box(M.tin, [0.18, 0.28, 0.44], [0.36, 0.16, 0])), M.tin, spots.smd);
    many(geoOf((k) => k.box(M.black, [2.9, 0.42, 1.9], [0, 0.34, 0], undefined, 0.07).cyl(M.black, 0.12, 0.02, [-1.15, 0.56, 0.6])), M.black, spots.chip);
    many(geoOf((k) => {
      for (let i = 0; i < 7; i++) for (const s of [-1, 1]) k.box(M.tin, [0.16, 0.06, 0.5], [-1.2 + i * 0.4, 0.05, s * 1.2]).box(M.tin, [0.16, 0.3, 0.07], [-1.2 + i * 0.4, 0.18, s * 1.0]);
    }), M.tin, spots.chip);
    many(geoOf((k) => k.cyl(M.alu, 0.72, 1.5, [0, 0.9, 0])), M.alu, spots.can);
    many(geoOf((k) => k.box(M.black, [1.6, 0.18, 1.6], [0, 0.1, 0], undefined, 0.05).add(M.black, new THREE.CylinderGeometry(0.725, 0.725, 0.02, 32, 1, false, 0, 2), [0, 1.655, 0])), M.black, spots.can);

    const ledMats = [[0xff3b2f, 0xff2a1c], [0x3dff8a, 0x18ff66], [0xffc04a, 0xffa51f]].map(([c, em]) => std(c, 0.25, 0, { emissive: em, emissiveIntensity: 0 }));
    const dome = geoOf((k) => k.cyl(M.red, 0.26, 0.4, [0, 0.3, 0]).add(M.red, new THREE.SphereGeometry(0.26, 20, 10, 0, TAU, 0, Math.PI / 2), [0, 0.5, 0]).cyl(M.red, 0.32, 0.08, [0, 0.08, 0]));
    ledMats.forEach((m, i) => many(dome, m, spots.led.filter((_, j) => j % 3 === i)));

    /* ---------- the parts at each stop ---------- */

    const live = {}; // everything that moves or lights up
    const groups = STOPS.map((s) => {
      const g = new THREE.Group();
      g.position.set(s.at[0], 0, s.at[1]);
      scene.add(g);
      return g;
    });
    const stop = (id) => groups[STOPS.findIndex((s) => s.id === id)];
    const loose = (parent, mat, geo, pos = [0, 0, 0]) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const frame = (parent, w, h, x, z) => {
      const k = new Kit(parent), t = 0.05;
      k.box(M.white, [w, 0.01, t], [x, 0.012, z - h / 2]).box(M.white, [w, 0.01, t], [x, 0.012, z + h / 2]);
      k.box(M.white, [t, 0.01, h], [x - w / 2, 0.012, z]).box(M.white, [t, 0.01, h], [x + w / 2, 0.012, z]);
      k.flush();
    };

    // 0. power switch
    {
      const g = stop("top"), k = new Kit(g);
      k.box(M.steel, [2.4, 0.9, 1.5], [SW[0], 0.45, SW[1]], undefined, 0.08);
      k.cyl(M.steel, 0.42, 0.3, [SW[0], 1.0, SW[1]]).cyl(M.gold, 0.55, 0.1, [SW[0], 0.92, SW[1]], undefined, 0.55, 6);
      k.flush();
      const lever = new THREE.Group();
      lever.position.set(SW[0], 1.05, SW[1]);
      const lk = new Kit(lever);
      lk.cyl(M.steel, 0.17, 1.3, [0, 0.65, 0], undefined, 0.24).ball(M.steel, 0.27, [0, 1.3, 0]);
      lk.flush();
      g.add(lever);
      live.lever = lever;
      const hit = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 3.6), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.set(SW[0], 1.4, SW[1]);
      hit.userData.pick = "power";
      g.add(hit);
      print(g, "ON", SW[0] + 2.2, SW[1] + 0.1, 0.7, { align: "left" });
      print(g, "OFF", SW[0] - 2.2, SW[1] + 0.1, 0.7, { align: "right" });
      print(g, "SW1", SW[0], SW[1] + 1.5, 0.45);
      print(g, "SOMESH DEVARAJA   REV 2027", 12, 3.4, 0.55, { align: "right" });
      print(g, "CHENNAI, INDIA", -12, 3.4, 0.55, { align: "left" });
    }

    // 1. smart glasses, modelled on the team's prototype
    {
      const g = stop("glasses"), k = new Kit(g);
      const K = 2.5, base = [[-0.4, 1.75, -0.6], [0, 0.12, 0], K];
      k.at(...base);
      const rim = (x) => Array.from({ length: 28 }, (_, i) => {
        const a = (i / 28) * TAU, c = Math.cos(a), s = Math.sin(a);
        return [x + Math.sign(c) * Math.abs(c) ** 0.6 * 0.62, -0.2 + Math.sign(s) * Math.abs(s) ** 0.6 * 0.43, 0];
      });
      for (const s of [-1, 1]) {
        k.tube(M.gloss, rim(s * 0.78), 0.055, { closed: true, seg: 90, sides: 12 });
        k.tube(M.gloss, [[s * 1.4, 0.02, 0], [s * 1.5, 0.05, -0.25], [s * 1.5, 0.05, -1.5], [s * 1.47, -0.3, -2.0]], 0.055);
        const lens = new THREE.Shape(rim(s * 0.78).map(([x, y]) => new THREE.Vector2(x, y)));
        k.add(M.glass, new THREE.ShapeGeometry(lens), [0, 0, 0.01]);
      }
      k.tube(M.gloss, [[-0.18, -0.1, 0], [0, 0.03, 0.05], [0.18, -0.1, 0]], 0.06);
      k.box(M.black, [0.22, 0.4, 0.1], [0, 0.2, 0.04]);
      // the ultrasonic sensor
      k.box(M.blue, [1.8, 0.74, 0.06], [0, 0.62, 0.12], undefined, 0.02);
      for (const s of [-1, 1]) {
        k.add(M.steel, new THREE.CylinderGeometry(0.31, 0.31, 0.46, 40, 1, true), [s * 0.47, 0.62, 0.38], [Math.PI / 2, 0, 0]);
        k.add(M.steel, new THREE.RingGeometry(0.25, 0.31, 40), [s * 0.47, 0.62, 0.61]);
        k.add(M.grey, new THREE.CircleGeometry(0.26, 32), [s * 0.47, 0.62, 0.54]);
        k.add(M.steel, new THREE.CylinderGeometry(0.1, 0.1, 0.03, 24), [s * 0.47, 0.62, 0.55], [Math.PI / 2, 0, 0]);
        for (const y of [0.32, 0.92]) k.add(M.gold, new THREE.RingGeometry(0.02, 0.045, 14), [s * 0.82, y, 0.155]);
      }
      k.box(M.tin, [0.24, 0.1, 0.09], [0, 0.88, 0.18]);
      // breadboard on the arm
      k.box(M.white, [0.2, 0.62, 1.0], [1.68, 0.06, -0.62], undefined, 0.02).box(M.blue, [0.07, 0.34, 0.66], [1.82, 0.06, -0.62]).box(M.black, [0.06, 0.18, 0.18], [1.87, 0.06, -0.6]);
      [M.red, M.black, M.yellow, M.greenWire].forEach((m, i) => {
        k.tube(m, [[-0.15 + i * 0.1, 0.98, 0.1], [0.3 + i * 0.1, 1.2 + i * 0.05, -0.05], [1.25, 0.85 + i * 0.09, -0.15], [1.72, 0.55, -0.3 - i * 0.18], [1.74, 0.3, -0.32 - i * 0.18]], 0.022, { sides: 8 });
      });
      k.at();
      [M.red, M.black].forEach((m, i) => k.tube(m, [[4.2, 1.3, -2.4 + i * 0.3], [5.4, 0.9, -1.8 + i * 0.3], [5.5, 0.7, 0.4], [4.8 + i * 0.4, 0.5, 2.6]], 0.06));
      // buzzer and bar of lights
      k.cyl(M.black, 0.95, 0.9, [-4.7, 0.47, 2.6]).cyl(M.gloss, 0.2, 0.02, [-4.7, 0.93, 2.6]);
      k.box(M.black, [7.2, 0.5, 0.9], [0.6, 0.27, 2.7], undefined, 0.06).box(M.black, [1.0, 0.6, 0.6], [5, 0.3, 2.7]);
      k.flush();
      live.bar = Array.from({ length: 10 }, (_, i) => {
        const c = i < 5 ? 0x2dff7a : i < 8 ? 0xffb52e : 0xff3322;
        return loose(g, std(new THREE.Color(c).multiplyScalar(0.16), 0.35, 0, { emissive: c, emissiveIntensity: 0 }), new THREE.BoxGeometry(0.48, 0.16, 0.62), [-2.55 + i * 0.7, 0.52, 2.7]);
      });
      print(g, "FAR", -3.0, 3.6, 0.45, { align: "left" });
      print(g, "NEAR", 4.2, 3.6, 0.45, { align: "right" });
      print(g, "BZ1", -4.7, 3.9, 0.45);
      frame(g, 13, 8.4, 0.2, 0);
    }

    // 2. smart cart on a load cell
    {
      const g = stop("cart"), k = new Kit(g);
      k.box(M.alu, [6.4, 0.7, 1.1], [0.6, 0.75, -1.2], undefined, 0.08);
      for (const x of [0.2, 1.0]) k.cyl(M.black, 0.36, 1.12, [x, 0.75, -1.2], [Math.PI / 2, 0, 0]);
      k.box(M.steel, [1.4, 0.4, 1.5], [-2.2, 0.2, -1.2]);
      [M.red, M.black, M.greenWire, M.white].forEach((m, i) => k.tube(m, [[-2.4, 0.9, -0.9 + i * 0.1], [-4, 0.7, 0.1 + i * 0.2], [-4.6 + i * 0.25, 0.3, 1.6]], 0.05));
      // display
      k.box(M.greenWire, [7, 0.14, 2.9], [0.6, 0.55, 3.2], [0.42, 0, 0], 0.03).box(M.black, [6.2, 0.3, 1.9], [0.6, 0.72, 3.27], [0.42, 0, 0], 0.04);
      // card reader with its coil
      k.box(M.blue, [2.9, 0.14, 4.2], [-6.2, 0.25, -0.4], undefined, 0.03);
      k.flush();
      for (let i = 0; i < 4; i++) {
        const w = 1.2 - i * 0.14, d = 1.2 - i * 0.14, c = new Kit(g), y = 0.335;
        for (const s of [-1, 1]) c.box(M.gold, [w * 2, 0.02, 0.06], [-6.2, y, -1.1 + s * d]).box(M.gold, [0.06, 0.02, d * 2], [-6.2 + s * w, y, -1.1]);
        c.flush();
      }
      print(g, "RFID", -6.2, 1.1, 0.6, { y: 0.34 });
      print(g, "LOAD CELL", 3.2, 0.1, 0.5);
      const lcd = drawn(1024, 300, (c, w, h, a = "SMART CART", b = "SCAN AN ITEM", bad = false) => {
        c.fillStyle = bad ? "#c4281a" : "#1846d8";
        c.fillRect(0, 0, w, h);
        c.font = "600 92px 'Courier New', monospace";
        c.textAlign = "center";
        c.textBaseline = "middle";
        [a, b].forEach((line, row) => {
          for (let i = 0; i < 16; i++) {
            const x = 32 + i * 60, y = 26 + row * 128;
            c.fillStyle = "rgba(0,0,0,.14)";
            c.fillRect(x, y, 54, 116);
            c.fillStyle = "#f2f6ff";
            c.fillText(line.padEnd(16)[i], x + 27, y + 60);
          }
        });
      });
      lcd.redraw();
      live.lcd = lcd;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(5.7, 1.62), new THREE.MeshBasicMaterial({ map: lcd.texture, toneMapped: false }));
      face.position.set(0.6, 0.875, 3.335);
      face.rotation.x = -Math.PI / 2 + 0.42;
      g.add(face);
      live.lcdFace = face;

      // cart: chrome wire basket that sinks a little under weight
      const cart = new THREE.Group();
      cart.position.set(2.0, 1.1, -1.2);
      g.add(cart);
      const c = new Kit(cart), y = 1.35;
      c.box(M.grey, [4.6, 0.18, 3.2], [0, 0.12, 0], undefined, 0.05);
      const top = [[-2.4, y + 2.4, 1.35], [2.2, y + 2.4, 1.15], [2.2, y + 2.4, -1.15], [-2.4, y + 2.4, -1.35]];
      const low = [[-1.6, y, 0.95], [1.75, y, 0.85], [1.75, y, -0.85], [-1.6, y, -0.95]];
      const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
      const wire = (a, b, r) => c.tube(M.steel, [a, b], r, { straight: true, seg: 1, sides: 8 });
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4, n = i % 2 ? 6 : 11;
        wire(top[i], top[j], 0.085);
        wire(low[i], low[j], 0.07);
        for (const t of [0.33, 0.66]) wire(mix(top[i], low[i], t), mix(top[j], low[j], t), 0.035);
        for (let s = 0; s <= n; s++) wire(mix(top[i], top[j], s / n), mix(low[i], low[j], s / n), 0.035);
      }
      for (let s = 0; s <= 6; s++) wire(mix(low[0], low[3], s / 6), mix(low[1], low[2], s / 6), 0.035);
      c.tube(M.red, [[-3.0, y + 3.0, 1.3], [-3.0, y + 3.0, -1.3]], 0.14, { straight: true, seg: 1, sides: 14 });
      for (const s of [-1, 1]) {
        wire([-2.4, y + 2.4, s * 1.35], [-3.0, y + 3.0, s * 1.3], 0.075);
        for (const x of [-1.5, 1.6]) {
          wire([x, y, s * 0.85], [x, 0.6, s * 1.0], 0.06);
          c.cyl(M.black, 0.34, 0.2, [x, 0.55, s * 1.05], [Math.PI / 2, 0, 0]).cyl(M.steel, 0.14, 0.24, [x, 0.55, s * 1.05], [Math.PI / 2, 0, 0]);
        }
      }
      c.flush();
      live.cart = cart;
      const goods = [[-1.0, 0.5, 0.35], [0.1, 0.5, -0.3], [1.1, 0.5, 0.25], [-0.6, 1.4, -0.3], [0.55, 1.4, 0.3], [-0.1, 2.15, 0]];
      live.goods = goods.map(([x, dy, z], i) => {
        const item = new THREE.Group(), it = new Kit(item);
        if (i % 3 === 0) it.ball(M.red, 0.55, [0, 0, 0], [1, 0.86, 1]).box(M.greenWire, [0.5, 0.06, 0.1], [0, 0.47, 0]).box(M.greenWire, [0.1, 0.06, 0.5], [0, 0.47, 0]).cyl(M.greenWire, 0.04, 0.2, [0, 0.55, 0]);
        else if (i % 3 === 1) it.box(M.white, [0.95, 1.15, 0.7], [0, 0.05, 0], undefined, 0.05).box(M.blueWire, [0.96, 0.4, 0.71], [0, 0, 0], undefined, 0.02);
        else it.ball(M.orange, 0.55, [0, 0, 0]).cyl(M.greenWire, 0.05, 0.1, [0, 0.55, 0]);
        it.flush();
        item.position.set(x, y + dy, z);
        item.rotation.set(0, i * 0.8, 0);
        item.userData = { rest: y + dy, drop: -1 };
        item.visible = false;
        cart.add(item);
        return item;
      });
      frame(g, 16, 9.6, -0.6, 0.2);
    }

    // 3. sentiment: a panel meter
    {
      const g = stop("mood"), tilt = -0.42;
      const unit = new THREE.Group();
      unit.position.set(0, 2.9, 0);
      unit.rotation.x = tilt;
      g.add(unit);
      const k = new Kit(unit);
      k.box(M.black, [9.2, 5.9, 1.3], [0, 0, -0.7], undefined, 0.3);
      k.box(M.gloss, [8.8, 1.3, 0.2], [0, -2.15, 0.05], undefined, 0.08);
      k.cyl(M.steel, 0.3, 0.1, [0, -2.1, 0.2], [Math.PI / 2, 0, 0]).box(M.black, [0.42, 0.07, 0.06], [0, -2.1, 0.26]);
      k.flush();
      const dial = drawn(1240, 640, (c, w, h) => {
        c.fillStyle = "#f6efd9";
        c.fillRect(0, 0, w, h);
        const cx = w / 2, cy = h * 1.12, R = 520;
        const arc = (a, b, col, wd) => {
          c.strokeStyle = col;
          c.lineWidth = wd;
          c.beginPath();
          c.arc(cx, cy, R, -Math.PI / 2 + a, -Math.PI / 2 + b);
          c.stroke();
        };
        arc(-0.86, -0.13, "#d3301f", 20);
        arc(-0.13, 0.13, "#1a1c1e", 6);
        arc(0.13, 0.86, "#138a4b", 20);
        c.strokeStyle = c.fillStyle = "#1a1c1e";
        for (let i = -10; i <= 10; i++) {
          const a = (i / 10) * 0.86 - Math.PI / 2, r1 = R + 16, r2 = R + (i % 5 ? 36 : 58);
          c.lineWidth = i % 5 ? 4 : 8;
          c.beginPath();
          c.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
          c.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
          c.stroke();
        }
        c.font = "600 58px Barlow, sans-serif";
        c.textAlign = "center";
        c.fillText("neutral", cx, 88);
        c.fillText("negative", 250, h - 60);
        c.fillText("positive", w - 250, h - 60);
      });
      dial.redraw();
      const face = new THREE.Mesh(new THREE.PlaneGeometry(8.3, 4.28), std(0xffffff, 0.8, 0, { map: dial.texture }));
      face.position.set(0, 0.55, -0.02);
      face.receiveShadow = true;
      unit.add(face);
      const needle = new THREE.Group();
      needle.position.set(0, -2.1, 0.12);
      const nk = new Kit(needle);
      nk.box(M.gloss, [0.07, 4.15, 0.04], [0, 2.07, 0]);
      nk.flush();
      unit.add(needle);
      live.needle = needle;
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(8.5, 4.4), M.glass);
      pane.position.set(0, 0.55, 0.3);
      unit.add(pane);
      const legs = new Kit(g);
      for (const s of [-1, 1]) legs.box(M.steel, [0.3, 3.4, 0.3], [s * 3.6, 1.6, -2.1]).box(M.steel, [0.6, 0.12, 1.2], [s * 3.6, 0.06, -2.1]);
      for (const s of [-1, 1]) legs.tube(s < 0 ? M.black : M.red, [[s * 2.6, 1.2, -1.5], [s * 4.8, 0.7, -1.2], [s * 5.4, 0.4, 1], [s * 4.6, 0.15, 3.2]], 0.09);
      legs.flush();
      print(g, "M1", -5.4, 3.6, 0.5);
      frame(g, 12.6, 8, 0, 0);
    }

    // 4 and 5. displays showing the real sites
    const textures = {};
    const loader = new THREE.TextureLoader();
    for (const [name, src] of Object.entries(window.SCREENS || {})) {
      textures[name] = loader.load(src);
      textures[name].colorSpace = THREE.SRGBColorSpace;
      textures[name].anisotropy = 8;
    }
    function display(id, pcb, w, h, first, label) {
      const g = stop(id), unit = new THREE.Group();
      unit.position.set(0, h / 2 + 0.75, 0);
      unit.rotation.x = -0.3;
      g.add(unit);
      const k = new Kit(unit);
      k.box(pcb, [w + 1.9, h + 1.0, 0.16], [0, 0, -0.32], undefined, 0.06);
      k.box(M.gloss, [w + 0.4, h + 0.4, 0.34], [0, 0, -0.1], undefined, 0.1);
      for (const x of [-1, 1]) for (const y of [-1, 1]) k.cyl(M.gold, 0.26, 0.05, [x * (w / 2 + 0.6), y * (h / 2 + 0.16), -0.23], [Math.PI / 2, 0, 0]).cyl(M.steel, 0.15, 0.16, [x * (w / 2 + 0.6), y * (h / 2 + 0.16), -0.18], [Math.PI / 2, 0, 0], 0.15, 6);
      k.box(M.orange, [2.4, 0.5, 0.03], [0, -h / 2 - 0.36, -0.22]);
      k.flush();
      const mat = new THREE.MeshBasicMaterial({ map: textures[first], color: 0x050607, toneMapped: false });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      screen.position.z = 0.085;
      unit.add(screen);
      const s = new Kit(g);
      for (const x of [-1, 1]) s.box(M.steel, [0.24, h * 0.75, 0.24], [x * w * 0.36, h * 0.37, -1.9], [-0.25, 0, 0]);
      s.box(M.black, [w * 0.8, 0.7, 0.7], [0, 0.35, 0.75]);
      for (let i = 0; i < 9; i++) s.box(M.gold, [0.12, 0.05, 0.7], [(i - 4) * w * 0.085, 0.04, 1.4]);
      s.flush();
      print(g, label, 0, 2.6, 0.55);
      frame(g, w + 4, 8, 0, -0.2);
      return mat;
    }
    live.library = display("library", M.redPcb, 9, 5.15, "library.jpg", "DS1  DIGITAL LIBRARY");
    live.services = display("services", M.black, 9.6, 6, "services.jpg", "DS2  SOMESH SERVICES");

    // 6. journey: five chips with engraved lids
    {
      const g = stop("journey");
      live.chips = [["SRM", "B.TECH ECE", "2023–2027"], ["ETDC", "TEST LAB", "JUN 2025"], ["A.M. JAIN", "SCHOOL", "2021–2023"], ["VERILOG", "HDL", "UDEMY"], ["PYTHON", "UI/UX", "LERNX"]].map((lines, i) => {
        const chip = new THREE.Group();
        chip.position.set((i - 2) * 6.5, 0, 0);
        const k = new Kit(chip);
        k.box(M.black, [5, 0.85, 3.1], [0, 0.85, 0], undefined, 0.1);
        for (let p = 0; p < 8; p++) for (const s of [-1, 1]) k.box(M.tin, [0.3, 0.08, 0.5], [-2.1 + p * 0.6, 0.85, s * 1.7]).box(M.tin, [0.3, 0.9, 0.08], [-2.1 + p * 0.6, 0.44, s * 1.92]).box(M.tin, [0.14, 0.3, 0.07], [-2.1 + p * 0.6, 0.0, s * 1.92]);
        k.add(M.gloss, new THREE.CylinderGeometry(0.36, 0.36, 0.02, 24, 1, false, 0, Math.PI), [-2.5, 1.28, 0]);
        k.flush();
        const lid = drawn(800, 480, (c, w, h) => {
          c.fillStyle = "#c9cdc9";
          c.textBaseline = "alphabetic";
          c.font = "600 176px 'Barlow Condensed', sans-serif";
          c.fillText(lines[0], 70, 210);
          c.font = "600 78px 'Barlow Condensed', sans-serif";
          c.fillText(lines[1], 74, 316);
          c.fillText(lines[2], 74, 408);
        });
        lid.redraw();
        const p = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 2.76), std(0xffffff, 0.7, 0, { map: lid.texture, transparent: true, depthWrite: false }));
        p.rotation.x = -Math.PI / 2;
        p.position.set(0.15, 1.285, 0);
        chip.add(p);
        g.add(chip);
        const lamp = loose(g, std(0x5c3a0c, 0.3, 0, { emissive: 0xffa21f, emissiveIntensity: 0 }), dome, [(i - 2) * 6.5, 0, 3.1]);
        print(g, "U" + (i + 1), (i - 2) * 6.5 + 0.9, 3.15, 0.5);
        return { chip, lamp };
      });
    }

    // 7. about: two switch banks, one row per skill with its name level beside it, all of them on
    {
      const g = stop("about"), k = new Kit(g);
      const skills = ["PYTHON", "C", "JAVASCRIPT", "HTML", "CSS", "PHP", "OPENCV", "MEDIAPIPE", "MYSQL", "SUPABASE", "FIREBASE", "GIT"];
      const spot = (i) => [i < 6 ? -7 : 1.9, -4.55 + (i % 6) * 1.34];
      for (const x of [-7, 1.9]) k.box(M.red, [2.5, 1.0, 8.2], [x, 0.55, -1.2], undefined, 0.08);
      skills.forEach((s, i) => {
        const [x, z] = spot(i);
        k.box(M.gloss, [1.6, 0.04, 0.6], [x, 1.06, z]);
        for (const d of [-1.45, 1.45]) k.box(M.tin, [0.5, 0.08, 0.26], [x + d, 0.05, z]);
        print(g, s, x + 1.95, z, 0.84, { align: "left" });
      });
      k.flush();
      live.sliders = skills.map((_, i) => {
        const [x, z] = spot(i);
        const m = loose(g, M.white, new RoundedBoxGeometry(0.62, 0.3, 0.52, 2, 0.05), [x - 0.45, 1.18, z]);
        m.userData.x = x;
        return m;
      });
      frame(g, 18, 9.6, 0, -1.2);
    }

    // 8. contact: one big button and an antenna
    {
      const g = stop("contact"), k = new Kit(g);
      k.box(M.black, [5.6, 1.5, 5.6], [0, 0.75, 0.6], undefined, 0.2);
      k.cyl(M.steel, 2.45, 0.2, [0, 1.55, 0.6], undefined, 2.35, 48);
      for (const x of [-1, 1]) for (const z of [-1, 1]) k.cyl(M.steel, 0.26, 0.08, [x * 2.35, 1.52, 0.6 + z * 2.35]);
      const pts = [];
      for (let i = 0; i < 9; i++) pts.push(...(i % 2 ? [[-5 + i * 1.25, -3], [-5 + (i + 1) * 1.25, -3]] : [[-5 + i * 1.25, -5], [-5 + (i + 1) * 1.25, -5]]));
      const flat = pts.flatMap((p, i) => (i && Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) < 0.01 ? [] : [p]));
      for (let i = 0; i < flat.length - 1; i++) {
        const [a, b] = [flat[i], flat[i + 1]];
        k.box(M.gold, [Math.abs(b[0] - a[0]) + 0.3, 0.06, Math.abs(b[1] - a[1]) + 0.3], [(a[0] + b[0]) / 2, 0.035, (a[1] + b[1]) / 2]);
      }
      k.flush();
      const cap = new THREE.Group();
      cap.position.set(0, 1.6, 0.6);
      const c = new Kit(cap);
      c.cyl(M.yellow, 2.05, 0.95, [0, 0.45, 0], undefined, 1.95, 64).add(M.yellow, new THREE.SphereGeometry(4.9, 48, 12, 0, TAU, 0, 0.409), [0, -3.57, 0]);
      c.flush();
      const word = print(cap, "HI", 0, 0, 1.7, { colour: "#1b1503", y: 1.345 });
      word.material.polygonOffsetFactor = -8;
      g.add(cap);
      live.cap = cap;
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 3, 16), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.set(0, 1.6, 0.6);
      hit.userData.pick = "hi";
      g.add(hit);
      live.waves = Array.from({ length: 4 }, () => {
        const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 8, 72), new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0, depthWrite: false }));
        m.position.set(0, 0.6, -4);
        m.rotation.x = -Math.PI / 2;
        g.add(m);
        return m;
      });
      print(g, "ANT1", -6.3, -2.6, 0.5);
    }

    /* ---------- camera ---------- */

    const state = { t: 0, local: 0, on: false, reach: 0, score: 0, load: 0, power: 0, front: -3, pressed: -9, chip: -1 };
    let at = 0, local = 0, W = 1, H = 1;
    const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
    const RAD = Math.PI / 180;

    function pose(i, pan) {
      const s = STOPS[i], wide = W / H > 1.05;
      const tan = Math.tan((camera.fov / 2) * RAD), aspect = W / H;
      const fw = i === 0 ? (wide ? 0.95 : 0.96) : wide ? 0.5 : 0.92, fh = i === 0 ? 0.52 : wide ? 0.72 : 0.4;
      return {
        x: s.at[0] + s.look[0] + (s.pan ? lerp(-s.pan, s.pan, pan) : 0), y: s.look[1], z: s.at[1] + s.look[2],
        az: s.az, el: s.el,
        dist: Math.max(s.w / (2 * tan * aspect * fw), s.h / (2 * tan * fh)),
        sx: wide ? s.side * 0.44 : 0, sy: i === 0 ? (wide ? 0.3 : 0.36) : wide ? 0.02 : 0.46,
      };
    }

    function place(dt) {
      const k = still ? 1 : 1 - Math.exp(-dt * 5.5);
      at += (state.t - at) * k;
      local += (state.local - local) * k;
      if (Math.abs(state.t - at) < 1e-4) at = state.t;
      const i = clamp(Math.floor(at), 0, STOPS.length - 2), f = still ? Math.round(at - i) : smooth(clamp(at - i, 0, 1));
      const a = pose(i, STOPS[i].pan && f > 0 ? 1 : local), b = pose(i + 1, STOPS[i + 1].pan && f < 1 ? 0 : local);
      const p = {};
      for (const key in a) p[key] = lerp(a[key], b[key], f);
      p.dist *= 1 + 0.3 * Math.sin(f * Math.PI);
      p.el += 9 * Math.sin(f * Math.PI);
      pointer.sx += (pointer.x - pointer.sx) * k;
      pointer.sy += (pointer.y - pointer.sy) * k;
      const az = (p.az + (still ? 0 : pointer.sx * 5)) * RAD, el = (p.el - (still ? 0 : pointer.sy * 3)) * RAD;
      camera.position.set(p.x + Math.sin(az) * Math.cos(el) * p.dist, p.y + Math.sin(el) * p.dist, p.z + Math.cos(az) * Math.cos(el) * p.dist);
      camera.lookAt(p.x, p.y, p.z);
      camera.setViewOffset(W, H, (-p.sx * W) / 2, (p.sy * H) / 2, W, H);
      key.target.position.set(p.x, 0, p.z);
      key.position.set(p.x - 15, 26, p.z + 9);
      groups.forEach((g) => (g.visible = Math.hypot(g.position.x - p.x, g.position.z - p.z) < 48));
      return i + Math.round(f);
    }

    function resize() {
      W = canvas.clientWidth || 1;
      H = canvas.clientHeight || 1;
      renderer.setPixelRatio(ratio());
      renderer.setSize(W, H, false);
      camera.aspect = W / H;
      camera.updateProjectionMatrix();
    }
    let quality = 1;
    const ratio = () => Math.min(window.devicePixelRatio || 1, 1.75) * quality;

    /* ---------- every frame ---------- */

    const v = V(0, 0, 0), dark = new THREE.Color(0x050607), lit = new THREE.Color(0xffffff);
    let slow = 0, tick = false;
    function draw(now, dt) {
      const t = now / 1000, k = still ? 1 : 1 - Math.exp(-dt * 7);
      state.power += ((state.on ? 1 : 0) - state.power) * (still ? 1 : 1 - Math.exp(-dt * 2.6));
      if (state.on) state.front = still ? 1e4 : state.front + dt * (26 + Math.max(0, state.front) * 0.9);
      const P = state.power;
      current.uniforms.uTime.value = still ? 0 : t;
      current.uniforms.uFront.value = Math.min(state.front, 1e4);
      key.intensity = lerp(0.35, 3.1, P);
      scene.environmentIntensity = lerp(0.14, 0.5, P);
      renderer.toneMappingExposure = lerp(0.85, 1.08, P);
      ledMats.forEach((m, i) => (m.emissiveIntensity = P * (0.75 + (still ? 0 : 0.3 * Math.sin(t * (1.6 + i * 0.7) + i)))));
      live.lever.rotation.z += ((state.on ? -0.5 : 0.5) - live.lever.rotation.z) * (still ? 1 : 1 - Math.exp(-dt * 16));

      const here = place(dt);

      // glasses: the nearer the pointer, the more lights
      live.bar.forEach((m, i) => (m.material.emissiveIntensity += ((P > 0.5 && state.reach * 10 > i ? 0.95 : 0) - m.material.emissiveIntensity) * k));
      live.cart.position.y += (1.1 - state.load * 0.32 - live.cart.position.y) * k;
      for (const g of live.goods) {
        const d = g.userData;
        if (d.drop < 0) continue;
        d.drop += dt;
        const u = still ? 1 : Math.min(1, d.drop / 0.75);
        const bounce = u < 0.55 ? 1 - (u / 0.55) ** 2 : 0.16 * Math.sin(((u - 0.55) / 0.45) * Math.PI);
        g.position.y = d.rest + bounce * 6;
        if (u === 1) d.drop = -1;
      }
      const sway = still ? 0 : Math.sin(t * 7) * 0.006;
      live.needle.rotation.z += (-(P > 0.3 ? state.score : -1) * 0.86 + sway - live.needle.rotation.z) * (still ? 1 : 1 - Math.exp(-dt * 4));
      for (const m of [live.library, live.services]) m.color.lerpColors(dark, lit, P);
      live.lcdFace.material.color.lerpColors(dark, lit, P);
      live.chips.forEach(({ chip, lamp }, i) => {
        const hot = state.chip === i;
        chip.position.y += ((hot ? 0.55 : 0) - chip.position.y) * k;
        lamp.material.emissiveIntensity += ((hot ? 1.1 : 0) - lamp.material.emissiveIntensity) * k;
      });
      live.sliders.forEach((m, i) => (m.position.x += (m.userData.x + (here === 7 && at > 6.7 ? 0.45 : -0.45) - m.position.x) * (still ? 1 : 1 - Math.exp(-dt * (9 - (i % 6) * 1.1)))));
      const since = t - state.pressed;
      live.cap.position.y = 1.6 - 0.5 * Math.exp(-(((since - 0.12) / 0.1) ** 2));
      live.waves.forEach((m, i) => {
        const age = still ? -1 : since - 0.15 - i * 0.28;
        const on = age > 0 && age < 1.8;
        m.visible = on;
        if (on) {
          m.scale.setScalar(1 + age * 11);
          m.position.y = 0.6 + age * 2.2;
          m.material.opacity = 0.9 * (1 - age / 1.8);
        }
      });
      // Shadows refresh every second frame, which nobody can see and halves their cost.
      key.shadow.needsUpdate = still || (tick = !tick);
      renderer.render(scene, camera);

      // Step the resolution down if this machine keeps missing frames.
      slow = dt > 0.037 && dt < 0.09 ? slow + 1 : Math.max(0, slow - 2);
      if (slow > 45 && quality > 0.7) {
        quality -= 0.15;
        slow = 0;
        resize();
      }
      return here;
    }

    /* ---------- pointer ---------- */

    const ray = new THREE.Raycaster();
    const picks = [];
    scene.traverse((o) => o.userData.pick && picks.push(o));
    const pickAt = (x, y) => {
      ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera);
      // Hidden helpers are skipped by rendering, not by the ray.
      return ray.intersectObjects(picks.filter((o) => o.parent.visible), false)[0]?.object.userData.pick;
    };
    const screenOf = (id, y) => {
      const s = STOPS.find((o) => o.id === id);
      v.set(s.at[0], y, s.at[1]).project(camera);
      return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
    };

    resize();
    draw(performance.now(), 0);
    return {
      STOPS, draw, resize, pickAt, screenOf, state,
      point(x, y) {
        pointer.x = (x / W) * 2 - 1;
        pointer.y = (y / H) * 2 - 1;
      },
      jump() {
        at = state.t;
        local = state.local;
      },
      power(instant) {
        state.on = true;
        if (instant) {
          state.power = 1;
          state.front = 1e4;
        }
      },
      lcd: (a, b, bad) => live.lcd.redraw(a, b, bad),
      goods(count) {
        live.goods.forEach((g, i) => {
          const show = i < count;
          if (show && !g.visible) g.userData.drop = 0;
          g.visible = show;
        });
      },
      screen(id, name) {
        live[id].map = textures[name];
      },
      press() {
        state.pressed = performance.now() / 1000;
        onPick?.("pressed");
      },
      info: () => ({ ...renderer.info.render, quality }),
    };
  };
})();
