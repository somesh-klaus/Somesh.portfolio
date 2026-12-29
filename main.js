(function () {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const root = document.documentElement;
  const EMAIL = "someshdevaraja@gmail.com";
  let board = null; // stays null if WebGL or the 3D library is missing; the page still reads fine

  /* ---------- power ---------- */

  const powerBtn = $("#power");
  let powered = false;
  function power(instant) {
    if (powered) return;
    powered = true;
    powerBtn.textContent = "follow the current";
    board?.power(instant);
  }
  powerBtn.addEventListener("click", () => {
    if (powered) $("#glasses").scrollIntoView();
    power();
  });

  /* ---------- where the camera should be: hold at each section, travel between them ---------- */

  const sections = $$("main > section");
  const steps = $$("#journey li");
  let spans = [];
  function measure() {
    spans = sections.map((el) => {
      const r = el.getBoundingClientRect(), top = r.top + scrollY;
      return [top, top + r.height];
    });
  }
  function follow() {
    const vh = innerHeight, eye = scrollY + vh / 2;
    let t = 0, local = 0;
    spans.forEach(([top, bottom], i) => {
      const a = i ? top + vh * 0.3 : -1e9, b = i === spans.length - 1 ? 1e9 : bottom - vh * 0.42;
      if (eye >= a) {
        t = i;
        local = clamp((eye - top - vh * 0.75) / Math.max(1, bottom - top - vh * 1.35), 0, 1);
        if (eye > b) t = i + clamp((eye - b) / Math.max(1, spans[i + 1][0] + vh * 0.3 - b), 0, 1);
      }
    });
    if (scrollY > vh * 0.3) power();
    let on = -1;
    if (Math.round(t) === 6) {
      let best = 1e9;
      steps.forEach((li, i) => {
        const r = li.getBoundingClientRect(), d = Math.abs(r.top + r.height / 2 - vh * 0.52);
        if (d < best) [best, on] = [d, i];
      });
    }
    steps.forEach((li, i) => li.classList.toggle("on", i === on));
    if (board) Object.assign(board.state, { t, local: on < 0 ? local : on / 4, chip: on });
    return t;
  }

  /* ---------- map ---------- */

  let route, marks = [];
  function drawMap() {
    const at = board.STOPS.map((s) => [s.at[0] + 45, s.at[1] + 10]);
    const d = "M" + at.map((p) => p.join(" ")).join("L");
    $("#map").innerHTML = `<svg viewBox="0 0 104 136"><path d="${d}"/><path class="done" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" d="${d}"/>${at
      .map(([x, y], i) => `<a href="#${board.STOPS[i].id}" aria-label="${$("h1, h2", sections[i]).textContent}"><title>${$("h1, h2", sections[i]).textContent}</title><rect x="${x - 9}" y="${y - 9}" width="18" height="18"/><circle cx="${x}" cy="${y}" r="5"/></a>`)
      .join("")}</svg>`;
    route = $("#map .done");
    marks = $$("#map a");
    const len = [0];
    for (let i = 1; i < at.length; i++) len.push(len[i - 1] + Math.hypot(at[i][0] - at[i - 1][0], at[i][1] - at[i - 1][1]));
    drawMap.len = len.map((l) => l / len[len.length - 1]);
  }
  let marked = -1;
  function moveMap(t) {
    const i = Math.min(Math.floor(t), sections.length - 2), f = t - i, l = drawMap.len;
    route?.setAttribute("stroke-dashoffset", (1 - (l[i] + (l[i + 1] - l[i]) * f)).toFixed(4));
    const here = Math.round(t);
    if (here === marked) return;
    marked = here;
    marks.forEach((m, k) => (k === here ? m.setAttribute("aria-current", "true") : m.removeAttribute("aria-current")));
    const tab = here === 0 ? "" : here < 6 ? "#glasses" : "#" + board.STOPS[here].id;
    $$("header nav a").forEach((a) => (a.getAttribute("href") === tab ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
  }

  /* ---------- smart cart ---------- */

  const ITEMS = [500, 1000, 250, 500, 1000, 250]; // grams, in the order they drop
  let basket = [];
  const kg = (g) => (g >= 1000 ? g / 1000 + " kg" : g + " g");
  function weigh() {
    const sum = (list) => list.reduce((s, g) => s + g.grams, 0);
    const scanned = sum(basket.filter((g) => g.scanned)), weight = sum(basket), gap = weight - scanned, full = basket.length === ITEMS.length;
    const el = $("#verdict");
    el.classList.toggle("bad", gap > 0);
    el.textContent = !basket.length ? "the cart is empty."
      : gap ? `scanned ${kg(scanned)}, but the scale reads ${kg(weight)}. checkout is blocked.`
      : `scanned ${kg(scanned)}, and the scale agrees. ready to pay.`;
    $("#scan").disabled = $("#sneak").disabled = full;
    if (!board) return;
    board.goods(basket.length);
    board.state.load = Math.min(1, weight / 3500);
    if (!basket.length) board.lcd();
    else if (gap) board.lcd("NOT SCANNED", "EXTRA " + kg(gap).toUpperCase(), true);
    else board.lcd("SCANNED " + kg(scanned).toUpperCase(), "WEIGHT OK");
  }
  const addItem = (scanned) => {
    if (basket.length < ITEMS.length) basket.push({ grams: ITEMS[basket.length], scanned });
    weigh();
  };
  $("#scan").addEventListener("click", () => addItem(true));
  $("#sneak").addEventListener("click", () => addItem(false));
  $("#empty").addEventListener("click", () => {
    basket = [];
    weigh();
  });

  /* ---------- sentiment ---------- */

  const words = (s) => new Set(s.split(" "));
  const STOP = words("a an the this that these those is am are was were be been being i me my mine we us our you your he she it its they them their and or but if so as of at by for with about to from in on out up down then than there here have has had do does did will would can could should just very really too also what which who when where how all any some such own same im ive its");
  const GOOD = words("good great love loved loves lovely like liked likes nice amazing awesome brilliant excellent fantastic wonderful perfect best better happy glad fun fast quick easy smooth beautiful clean clear helpful friendly useful reliable solid strong impressive impressed enjoy enjoyed enjoyable recommend recommended works worked worth win smart cool superb delightful pleased comfortable affordable cheap fresh bright crisp favourite favorite thanks thank outstanding insane");
  const POOR = words("bad worse worst hate hated hates awful terrible horrible poor slow late broken break broke breaks bug bugs buggy crash crashes crashed ugly confusing confused hard difficult annoying annoyed boring useless waste wasted expensive overpriced noisy loud dirty rude sad angry disappointed disappointing disappointment fail failed fails failure problem problems issue issues wrong weak cheaply damaged missing never refund return returned laggy lag stuck uncomfortable unreliable");
  const FLIP = words("not no never dont doesnt didnt isnt wasnt cant couldnt wont wouldnt hardly without");

  const say = $("#say");
  let moodTimer;
  function judge() {
    const list = say.value.toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}]+/gu) || [];
    let flip = 0, good = 0, poor = 0, common = 0;
    for (const w of list) {
      if (FLIP.has(w)) flip = 3;
      else if (GOOD.has(w) || POOR.has(w)) {
        GOOD.has(w) !== flip > 0 ? good++ : poor++;
        flip = 0;
      } else if (STOP.has(w)) common++;
      flip = Math.max(0, flip - 1);
    }
    const score = good + poor ? (good - poor) / (good + poor) : 0;
    if (board) board.state.score = clamp(score, -1, 1);
    // Wait for a pause in typing, so screen readers hear one result instead of one per key.
    clearTimeout(moodTimer);
    moodTimer = setTimeout(() => {
      const label = score > 0.15 ? "positive" : score < -0.15 ? "negative" : "neutral";
      $("#moodtext").textContent = list.length ? `${label}. ${good} positive, ${poor} negative, ${common} common words ignored.` : "type a sentence to see how it reads.";
    }, 250);
  }
  say.addEventListener("input", judge);

  /* ---------- library screens ---------- */

  let admin = false;
  $("#flip").addEventListener("click", (e) => {
    admin = !admin;
    e.currentTarget.textContent = admin ? "show the student side" : "show the admin side";
    board?.screen("library", admin ? "library-admin.jpg" : "library.jpg");
  });
  $("#flip").removeAttribute("aria-pressed");

  /* ---------- pictures ---------- */

  $$("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
  const viewer = $("#viewer");
  let shots = [], shot = 0, album = "";
  function showShot(i) {
    shot = (i + shots.length) % shots.length;
    const a = shots[shot], alt = a.dataset.alt || $("img", a).alt;
    const img = $("img", viewer);
    img.src = a.href;
    img.alt = alt;
    $("#viewer-title").textContent = album + ", " + alt;
    $("#viewer-count").textContent = shots.length > 1 ? `${shot + 1} of ${shots.length}` : "";
    $$("[data-step]", viewer).forEach((b) => (b.hidden = shots.length < 2));
  }
  $$("[data-gallery]").forEach((group) => {
    const links = $$('a[href$=".jpg"]', group);
    links.forEach((a, i) => a.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      shots = links;
      album = group.dataset.gallery;
      showShot(i);
      viewer.showModal();
    }));
  });
  $$("[data-step]", viewer).forEach((b) => b.addEventListener("click", () => showShot(shot + +b.dataset.step)));
  viewer.addEventListener("click", (e) => e.target === viewer && viewer.close());
  viewer.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") showShot(shot - 1);
    if (e.key === "ArrowRight") showShot(shot + 1);
  });

  /* ---------- contact ---------- */

  async function copy(button, text, fallbackEl) {
    const label = (button.dataset.label ??= button.textContent);
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "copied";
    } catch {
      getSelection().selectAllChildren(fallbackEl);
      button.textContent = "selected, now copy it";
    }
    setTimeout(() => (button.textContent = label), 2300);
  }
  $("#copy").addEventListener("click", (e) => copy(e.currentTarget, EMAIL, $(".email")));

  const form = $("#call"), draft = $("#draft");
  const days = [];
  for (const d = new Date(new Date().setHours(12, 0, 0, 0)); days.length < 6; ) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() % 6) days.push(new Date(d));
  }
  const chip = (group, value, text, checked) => {
    const label = document.createElement("label"), input = document.createElement("input"), span = document.createElement("span");
    Object.assign(input, { type: "radio", name: group, value, defaultChecked: checked, required: true });
    span.textContent = text;
    label.append(input, span);
    return label;
  };
  $("#days").append(...days.map((d, i) => chip("day", i, d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).toLowerCase(), !i)));
  $("#times").append(...[600, 690, 780, 870, 960, 1050].map((min, i) => {
    const t = new Date(2026, 0, 5, 0, min);
    return chip("time", min, t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase(), !i);
  }));
  const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "long" }).formatToParts(days[0]).find((p) => p.type === "timeZoneName").value;
  $("#zone").textContent = `suggest a time and i’ll reply to confirm. times are in ${zone.toLowerCase()}.`;

  const when = (d, timeZone) => d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" });
  form.addEventListener("input", () => (draft.hidden = true));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const at = new Date(days[f.day]);
    at.setHours(0, +f.time);
    const here = when(at), chennai = when(at, "Asia/Kolkata");
    const body = ["Hi Somesh,", "", "Could we have a 30-minute intro call?", "Preferred time: " + here,
      ...(here === chennai ? [] : ["Chennai time: " + chennai]),
      ...(f.note.trim() ? ["", f.note.trim()] : []), "", "Thanks,", f.name.trim(), f.email.trim()].join("\n");
    $("#draft-text").textContent = body;
    $("#draft-open").href = `mailto:${EMAIL}?subject=${encodeURIComponent("Intro call request from " + f.name.trim())}&body=${encodeURIComponent(body.replaceAll("\n", "\r\n"))}`;
    draft.hidden = false;
    $("p", draft).focus();
  });
  $("#draft-copy").addEventListener("click", (e) => copy(e.currentTarget, $("#draft-text").textContent, $("#draft-text")));

  form.addEventListener("submit", () => board?.press());
  $(".email").addEventListener("click", () => board?.press());

  /* ---------- start ---------- */

  weigh();
  judge();
  measure();
  addEventListener("resize", () => {
    measure();
    board?.resize();
  });
  new ResizeObserver(measure).observe(document.body);

  let reach = 0;
  const sense = (e) => {
    if (!board) return;
    if (e.pointerType === "mouse") board.point(e.clientX, e.clientY);
    const [x, y] = board.screenOf("glasses", 3.3);
    reach = clamp(1.12 - Math.hypot(e.clientX - x, e.clientY - y) / (Math.min(innerWidth, innerHeight) * 0.85), 0, 1);
    if (e.pointerType === "mouse") root.classList.toggle("pickable", !e.target.closest(".copy > *, header, nav, dialog") && !!board.pickAt(e.clientX, e.clientY));
  };
  addEventListener("pointermove", sense, { passive: true });
  addEventListener("pointerdown", sense, { passive: true });
  document.addEventListener("click", (e) => {
    if (!board || e.target.closest(".copy > *, header, nav, dialog")) return;
    const hit = board.pickAt(e.clientX, e.clientY);
    if (hit === "power") power();
    if (hit === "hi") board.press();
  });

  let last = 0;
  function frame(now) {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    const t = follow();
    if (board) {
      board.state.reach = reach;
      moveMap(t);
      board.draw(now, Math.min(dt, 0.1));
    }
    requestAnimationFrame(frame);
  }
  window.startBoard($("#board"), { still }).then((b) => {
    board = window.board = b;
    drawMap();
    if (powered || scrollY > innerHeight * 0.3) {
      powered = false;
      power(true);
    }
    weigh();
    judge();
    follow();
    board.jump();
    root.classList.add("ready");
  }, (err) => {
    console.error("The 3D board could not start:", err);
    powerBtn.hidden = true;
  }).finally(() => requestAnimationFrame(frame));
})();
