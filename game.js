(() => {
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;

  const PLAY_TOP = 20;              // highest the pig's top edge can go (the ground is deadly, so no floor clamp)
  const PIG_MIN_X = 40;             // furthest back the pig can fly in the window
  const PIG_MAX_X = W - 90;         // furthest forward (leaves some runway to see hazards coming)
  const PIG_MAX_SPEED_X = 5;        // horizontal px per frame
  const PIG_MAX_SPEED = 6;          // vertical px per frame
  const PIG_HALF_H = 16;            // used to keep the sprite inside the play area
  const START_SPEED = 5;
  const MAX_SPEED = 13;
  const EAGLE_W = 56;
  const EAGLE_H = 30;
  const EAGLE_MIN_Y = 40;           // eagles fly between these heights, which always
  const EAGLE_MAX_Y = 180;          // leaves room to slip above or below them
  const SUN = { x: 560, y: 62, r: 20 };   // the sun by day / moon by night: touching it is fatal
  const PIG_MAX_Y = H - 14;         // bottom wall (matters when the ground has dropped out of view)

  // The big cloud zone. The cloud is a deadly horizontal band across the middle of the sky.
  // While it passes, the whole view slides (camS) so the pig always has about the same
  // amount of room: above the cloud the cloud becomes the floor and the sky opens up;
  // below it the cloud becomes the ceiling and the ground stays where it is.
  const ZONE_Y = 120;               // top of the band in normal screen coordinates
  const ZONE_H = 60;                // thickness of the band
  const SHIFT_ABOVE = 142;          // view shift when flying over  -> cloud top sits at y = 262
  const SHIFT_BELOW = -135;         // view shift when flying under -> cloud bottom sits at y = 45
  const SHIFT_RATE = 3;             // px per frame the view slides
  const ZONE_SECONDS = 30;          // roughly how long the cloud takes to pass
  const ZONE_FIRST_SCORE = 600;     // score at which the first big cloud appears
  const ZONE_SPAWN_AHEAD = 1400;    // the big cloud starts this far beyond the right edge

  // ---------- State ----------
  const pig = { x: 100, y: H / 2, vx: 0, vy: 0, frame: 0 };

  let obstacles = [];               // eagles, trees, clouds and the big-cloud zone hazards
  let speed, score, distanceToNext, gameOver, lastTime, nightness, hillOffset;
  let camS = 0;                     // current vertical view shift (0 = normal)
  let zone = null;                  // the big cloud obstacle while one is active
  let nextZoneScore = ZONE_FIRST_SCORE;
  let zoneNext = 0;                 // distance until the next zone hazard spawns
  let zoneSide = 0;                 // -1 = pig chose above the cloud, 1 = below, 0 = undecided
  let started = false;
  let gameOverAt = 0;
  let highScore = Number(localStorage.getItem("pigHighScore") || 0);

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function reset() {
    obstacles = [];
    speed = START_SPEED;
    score = 0;
    distanceToNext = 450;
    pig.x = 100;
    pig.y = H / 2;
    pig.vx = 0;
    pig.vy = 0;
    nightness = 0;
    hillOffset = 0;
    gameOver = false;
    camS = 0;
    zone = null;
    zoneSide = 0;
    nextZoneScore = ZONE_FIRST_SCORE;
    zoneNext = 0;
  }

  // ---------- Input ----------
  const UP_KEYS = ["ArrowUp", "KeyW", "Space"];
  const DOWN_KEYS = ["ArrowDown", "KeyS"];
  const LEFT_KEYS = ["ArrowLeft", "KeyA"];
  const RIGHT_KEYS = ["ArrowRight", "KeyD"];
  const MOVE_KEYS = [...UP_KEYS, ...DOWN_KEYS, ...LEFT_KEYS, ...RIGHT_KEYS];
  const keys = {};
  let pointer = null;                // canvas-space {x, y} of a held finger/mouse, or null

  function restartIfReady() {
    if (performance.now() - gameOverAt > 400) {
      reset();
      started = true;
    }
  }

  function toCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (W / rect.width),
      y: (e.clientY - rect.top) * (H / rect.height),
    };
  }

  window.addEventListener("keydown", (e) => {
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys[e.code] = true;
    if (gameOver) {
      if (e.code === "Space" || e.code === "KeyR" || e.code === "Enter") restartIfReady();
      return;
    }
    if (MOVE_KEYS.includes(e.code)) started = true;
  });
  window.addEventListener("keyup", (e) => { keys[e.code] = false; });
  window.addEventListener("blur", () => {
    for (const k in keys) keys[k] = false;
    pointer = null;
  });

  // On touch devices the joystick steers; the canvas only starts / restarts the game.
  // With a mouse, click-and-hold on the canvas still flies the pig toward the pointer.
  const isTouch = document.documentElement.classList.contains("touch");

  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (gameOver) { restartIfReady(); return; }
    started = true;
    if (isTouch) return;
    canvas.setPointerCapture(e.pointerId);
    pointer = toCanvasPos(e);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointer !== null) pointer = toCanvasPos(e);
  });
  const releasePointer = () => { pointer = null; };
  canvas.addEventListener("pointerup", releasePointer);
  canvas.addEventListener("pointercancel", releasePointer);

  // ---------- On-screen joystick (touch devices) ----------
  // joy.x / joy.y are -1..1 (analog). They feed the same movement code as the keys.
  const joy = { x: 0, y: 0, id: null };
  const JOY_DEAD_ZONE = 0.18;
  const pad = document.getElementById("pad");
  const stick = document.getElementById("stick");
  const knob = document.getElementById("knob");
  const swapBtn = document.getElementById("swap");

  function moveJoystick(e) {
    const r = stick.getBoundingClientRect();
    const radius = r.width / 2;
    let dx = (e.clientX - (r.left + radius)) / radius;
    let dy = (e.clientY - (r.top + radius)) / radius;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }                 // keep the stick inside its circle
    // The knob follows the finger (up to ~60% of the radius so it stays inside the ring)
    knob.style.transform = "translate(" + (dx * radius * 0.6) + "px," + (dy * radius * 0.6) + "px)";
    // Dead zone in the middle, then rescale so the output still reaches full strength at the edge
    const mag = Math.min(len, 1);
    const scaled = mag < JOY_DEAD_ZONE ? 0 : (mag - JOY_DEAD_ZONE) / (1 - JOY_DEAD_ZONE);
    joy.x = mag === 0 ? 0 : (dx / mag) * scaled;
    joy.y = mag === 0 ? 0 : (dy / mag) * scaled;
  }

  function releaseJoystick() {
    joy.x = 0; joy.y = 0; joy.id = null;
    knob.style.transform = "";
  }

  if (isTouch && pad) {
    pad.addEventListener("pointerdown", (e) => {
      if (e.target === swapBtn) return;
      e.preventDefault();
      if (joy.id !== null) return;                          // already tracking one finger
      joy.id = e.pointerId;
      try { pad.setPointerCapture(e.pointerId); } catch (err) { /* capture is only a convenience */ }
      if (gameOver) restartIfReady(); else started = true;
      moveJoystick(e);
    });
    pad.addEventListener("pointermove", (e) => {
      if (e.pointerId === joy.id) { e.preventDefault(); moveJoystick(e); }
    });
    const endJoystick = (e) => { if (e.pointerId === joy.id) releaseJoystick(); };
    pad.addEventListener("pointerup", endJoystick);
    pad.addEventListener("pointercancel", endJoystick);
    window.addEventListener("blur", releaseJoystick);

    // Swap sides (remembered for next time)
    const applySide = (swapped) => document.body.classList.toggle("swap", swapped);
    applySide(localStorage.getItem("pigJoystickSide") === "right");
    swapBtn.addEventListener("click", () => {
      const swapped = !document.body.classList.contains("swap");
      applySide(swapped);
      localStorage.setItem("pigJoystickSide", swapped ? "right" : "left");
    });

    // Stop iOS pinch-zoom and double-tap zoom
    document.addEventListener("gesturestart", (e) => e.preventDefault());
    document.addEventListener("dblclick", (e) => e.preventDefault());
  }

  // ---------- Full screen button ----------
  // Android and iPad can go full screen from a button. iPhone Safari can't for web pages,
  // so the button stays hidden there (use Share > Add to Home Screen; see manifest.webmanifest).
  function setupFullscreen() {
    const btn = document.getElementById("fs");
    const root = document.documentElement;
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    const allowed = document.fullscreenEnabled || document.webkitFullscreenEnabled;
    const installed = window.matchMedia("(display-mode: fullscreen), (display-mode: standalone)").matches
      || navigator.standalone;
    if (!btn || !request || !exit || !allowed || installed) return;

    const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    const sync = () => { btn.textContent = isFull() ? "EXIT" : "FULL"; };
    btn.hidden = false;
    sync();
    btn.addEventListener("click", () => {
      if (isFull()) { exit.call(document); return; }
      let result;
      try { result = request.call(root); } catch (err) { return; }
      // Android can also lock the screen to landscape once it is full screen
      Promise.resolve(result).then(() => screen.orientation.lock("landscape")).catch(() => {});
    });
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);

    // Turning the device to portrait leaves full screen (the game is paused there anyway)
    const portrait = window.matchMedia("(orientation: portrait)");
    const onTurn = () => { if (portrait.matches && isFull()) exit.call(document); };
    if (portrait.addEventListener) portrait.addEventListener("change", onTurn);
    else if (portrait.addListener) portrait.addListener(onTurn);
  }
  if (isTouch) setupFullscreen();

  // The game is paused while a touch device is held in portrait (the page shows a rotate hint)
  const portraitQuery = window.matchMedia("(orientation: portrait)");
  const isPaused = () => isTouch && portraitQuery.matches;

  // ---------- Terrain ----------
  // Ground height at a given world x. This one function is used for BOTH drawing
  // and collision, so what you see is exactly what the pig can crash into.
  // Shape of the hills only; planted hazards (trees, spires) store their y relative to this.
  function groundBase(wx) {
    return H - 24 + Math.sin(wx / 60) * 6 + Math.sin(wx / 23) * 2;
  }

  // Everything below is in WORLD coordinates; the screen y is the world y plus camS.
  // Going over the cloud (camS > 0) the ground slides off the bottom of the screen.
  // Going under it (camS < 0) the ground must stay at the bottom of the screen, so in
  // world terms it sits lower by -camS. Planted things (trees, spires) follow the ground.
  function groundLift() { return Math.max(-camS, 0); }
  function groundY(wx) { return groundBase(wx) + groundLift(); }
  function worldY(o) { return o.planted ? o.y + groundLift() : o.y; }

  // ---------- Hazards ----------
  // Every hazard has one or more hit boxes, given relative to its x / y.
  function makeEagle(x, y) {
    return {
      type: "eagle", x, y, w: EAGLE_W, h: EAGLE_H, phase: Math.random() * 1000,
      boxes: [{ x: 8, y: 8, w: EAGLE_W - 14, h: EAGLE_H - 14 }],
    };
  }

  function makeCloud(x) {
    const w = 70 + Math.random() * 40;
    const h = 30;
    const y = 30 + Math.random() * 70;     // upper sky only: always leaves room to fly beneath
    return { type: "cloud", x, y, w, h, boxes: [{ x: 4, y: 4, w: w - 8, h: h - 6 }] };
  }

  function makeTree(x, tallH) {
    const h = tallH || [48, 66, 86][Math.floor(Math.random() * 3)];
    const w = Math.round(20 + h * 0.45);
    const y = groundBase(x + w / 2 + hillOffset) - h;   // planted on the ground
    return {
      type: "tree", planted: true, x, y, w, h,
      // Stepped boxes that follow the three-tier pine silhouette (see drawTree)
      boxes: [
        { x: w * 0.32, y: h * 0.10, w: w * 0.36, h: h * 0.30 },     // top tier
        { x: w * 0.22, y: h * 0.38, w: w * 0.56, h: h * 0.30 },     // middle tier
        { x: w * 0.14, y: h * 0.62, w: w * 0.72, h: h * 0.26 },     // bottom tier
        { x: w / 2 - 4, y: h * 0.88, w: 8,       h: h * 0.12 + 4 }, // trunk
      ],
    };
  }

  function spawnEagles(x) {
    const randomY = () => EAGLE_MIN_Y + Math.random() * (EAGLE_MAX_Y - EAGLE_MIN_Y);

    // Sometimes aim at the pig's current height so camping in one spot doesn't work
    const first = Math.random() < 0.35
      ? clamp(pig.y - EAGLE_H / 2 + (Math.random() - 0.5) * 30, EAGLE_MIN_Y, EAGLE_MAX_Y)
      : randomY();
    obstacles.push(makeEagle(x, first));

    // Later on, flocks of two, always at least 100px apart vertically so there is a gap
    if (score > 150 && Math.random() < 0.5) {
      let y2 = randomY();
      for (let tries = 0; tries < 20 && Math.abs(y2 - first) < 100; tries++) y2 = randomY();
      if (Math.abs(y2 - first) >= 100) obstacles.push(makeEagle(x + 30 + Math.random() * 50, y2));
    }
  }

  function spawnEvent() {
    const x = W + 20;
    const before = obstacles.length;
    const roll = Math.random();

    if (roll < 0.4) {
      spawnEagles(x);
    } else if (roll < 0.75) {
      // A tree, or a small cluster of them (up to 3 once the score is higher)
      let count = 1;
      if (Math.random() < 0.4) count = score > 300 && Math.random() < 0.4 ? 3 : 2;
      let tx = x;
      for (let i = 0; i < count; i++) {
        const t = makeTree(tx);
        obstacles.push(t);
        tx += t.w + 6 + Math.random() * 24;
      }
    } else {
      obstacles.push(makeCloud(x));
      if (score > 200 && Math.random() < 0.35) obstacles.push(makeCloud(x + 140 + Math.random() * 80));
    }

    // Space events out by the width of what was just spawned, plus a gap that grows
    // with speed, so there is always time to react and room to get through.
    let right = x;
    for (const o of obstacles.slice(before)) right = Math.max(right, o.x + o.w);
    distanceToNext = (right - x) + 280 + speed * 18 + Math.random() * 220;
  }

  // ---------- Big cloud zone ----------
  // All of these use world coordinates (screen y = world y + camS).
  // Above the cloud the visible sky runs from about world y -142 to 120.
  // Below the cloud the visible space runs from about 180 down to the (lowered) ground.
  function makeBigCloud(x, len) {
    return {
      type: "bigcloud", x, y: ZONE_Y, w: len, h: ZONE_H,
      boxes: [{ x: 6, y: 4, w: len - 12, h: ZONE_H - 10 }],
    };
  }

  function makeBalloon(x) {
    const y0 = -120 + Math.random() * 140;                  // always leaves a way past
    return {
      type: "balloon", x, y: y0, y0, w: 40, h: 56, phase: Math.random() * 6,
      boxes: [{ x: 6, y: 2, w: 28, h: 38 }, { x: 14, y: 40, w: 12, h: 14 }],
    };
  }

  function makePlane(x) {
    const y0 = -115 + Math.random() * 190;
    return {
      type: "plane", x, y: y0, w: 64, h: 26, extra: 3,      // flies faster than the world scrolls
      boxes: [{ x: 4, y: 6, w: 54, h: 16 }, { x: 24, y: 0, w: 14, h: 26 }],
    };
  }

  function makeSpire(x) {
    const h = 100 + Math.random() * 40;
    const w = 46;
    const y = groundBase(x + w / 2 + hillOffset) - h;
    return {
      type: "spire", planted: true, x, y, w, h,
      boxes: [
        { x: w * 0.38, y: 0,        w: w * 0.24, h: h * 0.35 },
        { x: w * 0.25, y: h * 0.33, w: w * 0.50, h: h * 0.33 },
        { x: w * 0.08, y: h * 0.64, w: w * 0.84, h: h * 0.36 + 4 },
      ],
    };
  }

  // Only hazards for the side the pig chose are spawned (the other side is off-screen anyway)
  function spawnZoneHazard() {
    const x = W + 20;
    let o;
    if (zoneSide < 0) {                                     // up in the sky
      o = Math.random() < 0.55 ? makeBalloon(x) : makePlane(x);
    } else {                                                // down near the ground
      const r = Math.random();
      if (r < 0.4) o = makeTree(x, 110 + Math.floor(Math.random() * 40));
      else if (r < 0.7) o = makeSpire(x);
      else o = makeEagle(x, 215 + Math.random() * 115);
    }
    obstacles.push(o);
    zoneNext = o.w + 260 + speed * 16 + Math.random() * 180;
  }

  function spawnZone() {
    const len = ZONE_SECONDS * 60 * Math.min(MAX_SPEED, speed + 1.8);   // speed keeps rising while crossing
    zone = makeBigCloud(W + ZONE_SPAWN_AHEAD, len);         // starts a long way off-screen
    obstacles.push(zone);
    zoneSide = 0;
    zoneNext = 0;
  }

  // Slides the view (camS) towards where it should be. The pig stays where it is on the
  // screen and the world slides past it, so the pig always has about the same room to fly in.
  function updateCamera(dt) {
    let target = 0;
    if (zone) {
      // Commit to above or below as the cloud gets close, based on where the pig is flying
      // (early enough that the view has finished sliding before the cloud arrives)
      if (zoneSide === 0 && zone.x - pig.x < 55 * speed + 80) {
        zoneSide = pig.y < ZONE_Y + ZONE_H / 2 ? -1 : 1;
      }
      target = zoneSide < 0 ? SHIFT_ABOVE : zoneSide > 0 ? SHIFT_BELOW : 0;
    }
    const step = SHIFT_RATE * dt;
    camS += clamp(target - camS, -step, step);

    // The cloud has been passed: the view slides back to normal
    if (zone && zone.x + zone.w < pig.x - 25) {
      zone = null;
      zoneSide = 0;
      nextZoneScore = score + 700 + Math.random() * 500;
      distanceToNext = 450;
    }
  }

  // Does the (screen-space) box (px1, py1)-(px2, py2) touch any hazard, the sun/moon, or the ground?
  function hitsSomething(px1, py1, px2, py2) {
    for (const o of obstacles) {
      const oy = worldY(o) + camS;                  // world -> screen
      for (const b of o.boxes) {
        const bx1 = o.x + b.x, bx2 = bx1 + b.w;
        const by1 = oy + b.y, by2 = by1 + b.h;
        if (px1 < bx2 && px2 > bx1 && py1 < by2 && py2 > by1) return true;
      }
    }

    // Sun / moon (circle vs rectangle)
    const nx = clamp(SUN.x, px1, px2), ny = clamp(SUN.y, py1, py2);
    const r = SUN.r + 2;
    if ((nx - SUN.x) ** 2 + (ny - SUN.y) ** 2 < r * r) return true;

    // Ground: check the lowest point of the pig against the terrain beneath it
    for (let x = px1; x <= px2 + 4; x += 4) {
      if (py2 >= groundY(Math.min(x, px2) + hillOffset) + camS) return true;
    }
    return false;
  }

  // ---------- Update ----------
  function endGame() {
    gameOver = true;
    gameOverAt = performance.now();
    pig.vy = -3;                       // little hop before the pig drops
    const s = Math.floor(score);
    if (s > highScore) {
      highScore = s;
      localStorage.setItem("pigHighScore", String(highScore));
    }
  }

  function update(dt) {
    // dt is measured in "60fps frames"
    pig.frame += dt * 0.25;

    if (!started) {
      pig.y = H / 2 + Math.sin(performance.now() / 300) * 6;   // idle bobbing
      hillOffset += START_SPEED * dt * 0.5;                    // gentle idle scroll
      return;
    }

    if (gameOver) {
      // Knocked out: the pig tumbles down to the ground and stops there
      pig.vy += 0.5 * dt;
      pig.y += pig.vy * dt;
      const floor = groundY(pig.x + hillOffset) + camS - 12;
      if (pig.y > floor) { pig.y = floor; pig.vy = 0; }
      return;
    }

    speed = Math.min(MAX_SPEED, speed + 0.002 * dt);
    score += speed * dt * 0.1;
    hillOffset += speed * dt;

    // Pig movement: keyboard first, otherwise follow a held pointer
    let dirX = 0, dirY = 0;
    if (UP_KEYS.some(k => keys[k])) dirY -= 1;
    if (DOWN_KEYS.some(k => keys[k])) dirY += 1;
    if (LEFT_KEYS.some(k => keys[k])) dirX -= 1;
    if (RIGHT_KEYS.some(k => keys[k])) dirX += 1;
    if (joy.id !== null) {                  // joystick: analog, so a gentle push is a gentle move
      if (dirX === 0) dirX = joy.x;
      if (dirY === 0) dirY = joy.y;
    }
    if (pointer !== null) {
      if (dirY === 0) dirY = clamp((pointer.y - pig.y) / 25, -1, 1);
      if (dirX === 0) dirX = clamp((pointer.x - pig.x) / 25, -1, 1);
    }

    const smoothing = 1 - Math.pow(0.75, dt);
    pig.vy += (dirY * PIG_MAX_SPEED - pig.vy) * smoothing;
    pig.vx += (dirX * PIG_MAX_SPEED_X - pig.vx) * smoothing;
    pig.y += pig.vy * dt;
    pig.x += pig.vx * dt;

    // The window edges (and the top of the sky) are walls; everything else is deadly
    if (pig.y < PLAY_TOP + PIG_HALF_H) { pig.y = PLAY_TOP + PIG_HALF_H; pig.vy = 0; }
    if (pig.x < PIG_MIN_X) { pig.x = PIG_MIN_X; pig.vx = 0; }
    if (pig.x > PIG_MAX_X) { pig.x = PIG_MAX_X; pig.vx = 0; }

    // Hazards scroll with the world. A big cloud takes over the spawning while it is active.
    if (!zone && score >= nextZoneScore) spawnZone();
    if (zone) {
      if (zone.x < W) {                       // the cloud has arrived: spawn its hazards
        zoneNext -= speed * dt;
        if (zoneNext <= 0) spawnZoneHazard();
      }
    } else {
      distanceToNext -= speed * dt;
      if (distanceToNext <= 0) spawnEvent();
    }
    for (const o of obstacles) {
      o.x -= (speed + (o.extra || 0)) * dt;
      if (o.type === "balloon") o.y = o.y0 + Math.sin(o.phase + performance.now() / 600) * 14;
    }
    obstacles = obstacles.filter(o => o.x + o.w > -10);

    updateCamera(dt);
    // Bottom wall (the ground is off-screen while flying over the big cloud)
    if (pig.y > PIG_MAX_Y) { pig.y = PIG_MAX_Y; pig.vy = 0; }
    // While the view slides back down the sky, the rising ground gently pushes the pig up
    if (camS > 0 && !zone) pig.y = Math.min(pig.y, groundY(pig.x + hillOffset) + camS - 26);

    // Day / night cycle every 700 points
    const nightTarget = Math.floor(score / 700) % 2 === 1 ? 1 : 0;
    nightness += (nightTarget - nightness) * 0.02 * dt;

    // Collision (the pig's hit box is slightly smaller than the sprite to be forgiving)
    if (hitsSomething(pig.x - 16, pig.y - 9, pig.x + 22, pig.y + 11)) endGame();
  }

  // ---------- Drawing ----------
  function mix(a, b, t) {
    const pa = a.match(/\w\w/g).map(h => parseInt(h, 16));
    const pb = b.match(/\w\w/g).map(h => parseInt(h, 16));
    return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  function drawPig() {
    const flapUp = Math.floor(pig.frame) % 2 === 0;
    const tilt = clamp(pig.vy * 0.04, -0.3, 0.4);   // nose up when climbing, down when diving

    ctx.save();
    ctx.translate(pig.x, pig.y);
    ctx.rotate(gameOver ? 0.6 : tilt);

    // Far wing (behind the body)
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#999";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (flapUp) { ctx.moveTo(-8, -6); ctx.lineTo(-20, -26); ctx.lineTo(0, -12); }
    else        { ctx.moveTo(-8, -6); ctx.lineTo(-22, 8);   ctx.lineTo(0, -4); }
    ctx.closePath();
    ctx.fill(); ctx.stroke();

    // Curly tail
    ctx.strokeStyle = "#e58fa3";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-18, -2);
    ctx.quadraticCurveTo(-26, -8, -21, -12);
    ctx.quadraticCurveTo(-17, -15, -20, -9);
    ctx.stroke();

    // Body
    ctx.fillStyle = "#f7a8b8";
    ctx.beginPath();
    ctx.ellipse(0, 0, 21, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f1919f";                       // belly shading
    ctx.beginPath();
    ctx.ellipse(0, 7, 16, 6, 0, 0, Math.PI);
    ctx.fill();

    // Little legs
    ctx.fillStyle = "#e58fa3";
    ctx.fillRect(-10, 11, 5, 5);
    ctx.fillRect(6, 11, 5, 5);

    // Ear
    ctx.beginPath();
    ctx.moveTo(8, -11); ctx.lineTo(14, -20); ctx.lineTo(17, -9);
    ctx.closePath();
    ctx.fill();

    // Snout
    ctx.fillStyle = "#f1919f";
    ctx.beginPath();
    ctx.ellipse(21, 2, 7, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#b85c70";
    ctx.fillRect(21, -1, 2, 3);
    ctx.fillRect(21, 4, 2, 3);

    // Eye (X when knocked out)
    ctx.strokeStyle = "#222";
    ctx.fillStyle = "#222";
    ctx.lineWidth = 1.5;
    if (gameOver) {
      ctx.beginPath();
      ctx.moveTo(10, -6); ctx.lineTo(16, 0);
      ctx.moveTo(16, -6); ctx.lineTo(10, 0);
      ctx.stroke();
    } else {
      ctx.beginPath(); ctx.arc(13, -3, 2.2, 0, Math.PI * 2); ctx.fill();
    }

    // Near wing (in front)
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#999";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (flapUp) { ctx.moveTo(-6, -2); ctx.lineTo(-24, -28); ctx.lineTo(6, -8); }
    else        { ctx.moveTo(-6, -2); ctx.lineTo(-26, 12);  ctx.lineTo(6, 2); }
    ctx.closePath();
    ctx.fill(); ctx.stroke();

    ctx.restore();
  }

  function drawEagle(o) {
    const flap = Math.floor((performance.now() + o.phase) / 140) % 2;
    ctx.save();
    ctx.translate(o.x, o.y);                       // top-left of a 56x30 box, flying left

    // Tail feathers
    ctx.fillStyle = "#4a3320";
    ctx.fillRect(40, 12, 16, 7);
    ctx.fillStyle = "#f4f4f4";
    ctx.fillRect(50, 12, 6, 7);

    // Body
    ctx.fillStyle = "#5b3d22";
    ctx.beginPath();
    ctx.ellipse(28, 16, 18, 8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Wings
    ctx.fillStyle = "#3f2a16";
    ctx.beginPath();
    if (flap) { ctx.moveTo(18, 12); ctx.lineTo(34, -4);  ctx.lineTo(44, 4);  ctx.lineTo(36, 14); }
    else      { ctx.moveTo(18, 18); ctx.lineTo(32, 34);  ctx.lineTo(44, 28); ctx.lineTo(36, 18); }
    ctx.closePath();
    ctx.fill();

    // White head
    ctx.fillStyle = "#f4f4f4";
    ctx.beginPath();
    ctx.arc(11, 12, 8, 0, Math.PI * 2);
    ctx.fill();

    // Hooked beak
    ctx.fillStyle = "#e8a817";
    ctx.beginPath();
    ctx.moveTo(4, 10); ctx.lineTo(-4, 13); ctx.lineTo(1, 18); ctx.lineTo(5, 15);
    ctx.closePath();
    ctx.fill();

    // Fierce eye
    ctx.fillStyle = "#111";
    ctx.fillRect(8, 9, 3, 3);
    ctx.fillStyle = "#c22";
    ctx.fillRect(5, 7, 7, 2);                      // angry brow

    ctx.restore();
  }

  // The ground uses groundY(), the same function the collision check uses
  function drawGround() {
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 4) ctx.lineTo(x, groundY(x + hillOffset) + camS);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = mix("8fc27a", "1d3626", nightness);
    ctx.fill();

    ctx.beginPath();
    for (let x = 0; x <= W; x += 4) {
      const y = groundY(x + hillOffset) + camS;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = mix("4f8a3c", "3d6b4a", nightness);
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  function drawSunOrMoon() {
    const { x, y, r } = SUN;
    // Sun (fades out as night arrives)
    if (nightness < 0.98) {
      ctx.globalAlpha = 1 - nightness;
      ctx.fillStyle = "#f7c531";
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#f7c531";
      ctx.lineWidth = 3;
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * (r + 2), y + Math.sin(a) * (r + 2));
        ctx.lineTo(x + Math.cos(a) * (r + 5), y + Math.sin(a) * (r + 5));
        ctx.stroke();
      }
    }
    // Moon (fades in)
    if (nightness > 0.02) {
      ctx.globalAlpha = nightness;
      ctx.fillStyle = "#f3efc8";
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#d9d4a4";
      ctx.beginPath(); ctx.arc(x - 6, y - 5, 4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + 7, y + 4, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + 1, y + 10, 2.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawCloud(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = mix("c9d6e6", "4a4a6a", nightness);
    ctx.beginPath(); ctx.ellipse(o.w / 2, 20, o.w / 2, 10, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(o.w * 0.3, 14, 12, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(o.w * 0.6, 13, 13, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawTree(o) {
    const { w, h } = o;
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = mix("6b4423", "3a2614", nightness);          // trunk
    ctx.fillRect(w / 2 - 4, h * 0.85, 8, h * 0.15 + 4);
    ctx.fillStyle = mix("2f7a3a", "163a22", nightness);          // three stacked tiers
    const tiers = [[0, 0.4, 0.28], [0.25, 0.7, 0.4], [0.5, 0.88, 0.5]];
    for (const [top, bottom, half] of tiers) {
      ctx.beginPath();
      ctx.moveTo(w / 2, h * top);
      ctx.lineTo(w / 2 + w * half, h * bottom);
      ctx.lineTo(w / 2 - w * half, h * bottom);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // The big cloud can be thousands of px long, so only the visible stretch is drawn
  function drawBigCloud(o) {
    const from = Math.max(o.x, -40), to = Math.min(o.x + o.w, W + 40);
    if (to <= from) return;
    const i0 = Math.floor((from - o.x) / 36), i1 = Math.ceil((to - o.x) / 36);
    ctx.fillStyle = mix("b9c8dc", "44445f", nightness);
    ctx.fillRect(Math.max(o.x + 6, -40), o.y + 20, Math.min(o.x + o.w - 6, W + 40) - Math.max(o.x + 6, -40), 20);
    for (let i = Math.max(i0, 0); i < i1 && i * 36 + 18 < o.w - 10; i++) {
      const cx = o.x + i * 36 + 18;
      ctx.beginPath(); ctx.arc(cx, o.y + 22, 13 + (i * 7) % 8, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 12, o.y + 38, 12 + (i * 5) % 7, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawBalloon(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.strokeStyle = "#6b4423"; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(10, 30); ctx.lineTo(14, 44);
    ctx.moveTo(30, 30); ctx.lineTo(26, 44);
    ctx.stroke();
    ctx.fillStyle = "#8a5a2b";
    ctx.fillRect(14, 44, 12, 10);                   // basket
    ctx.fillStyle = "#d94a3a";
    ctx.beginPath(); ctx.ellipse(20, 18, 16, 19, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f5d142";                      // stripes
    ctx.beginPath(); ctx.ellipse(20, 18, 6, 19, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawPlane(o) {
    ctx.save();
    ctx.translate(o.x, o.y);                        // 64x26, flying left
    ctx.fillStyle = "#3a6ea5";                      // tail fin
    ctx.beginPath(); ctx.moveTo(52, 14); ctx.lineTo(62, 2); ctx.lineTo(64, 16); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#e8e8ee";                      // body
    ctx.beginPath(); ctx.ellipse(32, 16, 28, 7, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#3a6ea5";                      // wing
    ctx.beginPath(); ctx.moveTo(26, 16); ctx.lineTo(40, 0); ctx.lineTo(44, 2); ctx.lineTo(38, 18); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#9ed0f0";                      // cockpit
    ctx.beginPath(); ctx.arc(22, 12, 4, 0, Math.PI * 2); ctx.fill();
    const len = Math.floor(performance.now() / 40) % 2 ? 11 : 7;   // spinning propeller
    ctx.fillStyle = "#333";
    ctx.fillRect(2, 16 - len, 2, len * 2);
    ctx.restore();
  }

  function drawSpire(o) {
    const { w, h } = o;
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = mix("7d7a85", "3a3a4a", nightness);
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 0); ctx.lineTo(w * 0.78, h * 0.4); ctx.lineTo(w, h);
    ctx.lineTo(0, h); ctx.lineTo(w * 0.22, h * 0.4);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = mix("a9a6b2", "55556a", nightness);     // lit side
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 0); ctx.lineTo(w * 0.22, h * 0.4); ctx.lineTo(0, h); ctx.lineTo(w * 0.35, h);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function drawObstacle(o) {
    // world -> screen: everything slides with the view; planted things also follow the ground
    ctx.save();
    ctx.translate(0, worldY(o) - o.y + camS);
    if (o.type === "eagle") drawEagle(o);
    else if (o.type === "tree") drawTree(o);
    else if (o.type === "bigcloud") drawBigCloud(o);
    else if (o.type === "balloon") drawBalloon(o);
    else if (o.type === "plane") drawPlane(o);
    else if (o.type === "spire") drawSpire(o);
    else drawCloud(o);
    ctx.restore();
  }

  function render() {
    const bg = mix("ffffff", "14142a", nightness);
    const fg = mix("333333", "e8e8e8", nightness);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    drawSunOrMoon();
    drawGround();
    for (const o of obstacles) drawObstacle(o);
    drawPig();

    // HUD
    ctx.fillStyle = fg;
    ctx.font = "bold 18px 'Courier New', monospace";
    ctx.textAlign = "right";
    ctx.fillText(
      "HI " + String(highScore).padStart(5, "0") + "  " + String(Math.floor(score)).padStart(5, "0"),
      W - 15, 28
    );

    // Big cloud hints: a warning while it approaches, a countdown while crossing it
    if (started && !gameOver && zone) {
      ctx.textAlign = "left";
      ctx.font = "bold 14px 'Courier New', monospace";
      if (zone.x > pig.x + 40) {
        if (zone.x < W + 700) {
          ctx.textAlign = "center";
          ctx.fillText("BIG CLOUD AHEAD: fly above or below it!", W / 2, 130);
        }
      } else {
        const secs = Math.max(0, Math.ceil((zone.x + zone.w - pig.x) / speed / 60));
        ctx.fillText("Cloud ends in " + secs + "s", 15, 28);
      }
    }

    ctx.textAlign = "center";
    if (!started) {
      ctx.font = "bold 22px 'Courier New', monospace";
      ctx.fillText(isTouch ? "Use the joystick to start" : "Press an arrow key or touch to start", W / 2, 90);
      ctx.font = "14px 'Courier New', monospace";
      ctx.fillText("Avoid eagles, trees, clouds, the sun/moon and the ground!", W / 2, 115);
    }
    if (gameOver) {
      ctx.font = "bold 36px 'Courier New', monospace";
      ctx.fillText("GAME OVER", W / 2, 110);
      ctx.font = "16px 'Courier New', monospace";
      ctx.fillText(isTouch ? "Tap the screen or joystick to restart" : "Press SPACE, R or tap to restart", W / 2, 140);
    }
  }

  // ---------- Main loop ----------
  function loop(t) {
    if (!lastTime) lastTime = t;
    const dt = Math.min((t - lastTime) / (1000 / 60), 3);   // clamp after tab switches
    lastTime = t;
    if (isPaused()) releaseJoystick();       // portrait: frozen until the device is rotated back
    else update(dt);
    render();
    requestAnimationFrame(loop);
  }

  reset();
  requestAnimationFrame(loop);
})();
