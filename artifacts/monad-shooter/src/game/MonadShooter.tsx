import { useEffect, useRef, useState } from "react";
import {
  getLeaderboard,
  isFirebaseConfigured,
  submitScore,
  type LeaderboardEntry,
} from "@/lib/leaderboard";

type EnemyType = "shramp" | "bob" | "moncock" | "emonad";

type Vec = { x: number; y: number };

type Bullet = {
  pos: Vec;
  vel: Vec;
  r: number;
  alive: boolean;
};

type Enemy = {
  type: EnemyType;
  pos: Vec;
  vel: Vec;
  hp: number;
  maxHp: number;
  size: number;
  score: number;
  alive: boolean;
  // per-type state
  zigPhase?: number;
  dashCooldown?: number;
  // boss-specific
  isBoss?: boolean;
  bossDashTimer?: number; // seconds until next dash
  bossDashing?: number; // seconds of dash remaining
  // visual hit flash (shared)
  flash?: number;
};

type Particle = {
  pos: Vec;
  vel: Vec;
  life: number;
  maxLife: number;
  color: string;
  size: number;
};

// === POWER-UPS ===
type PowerUpKind = "shield" | "triple" | "speed";
type PowerUp = {
  kind: PowerUpKind;
  pos: Vec;
  vel: Vec;
  size: number;
  alive: boolean;
  life: number; // despawn timer
};

const POWERUP_COLORS: Record<PowerUpKind, string> = {
  shield: "#4ad6ff",
  triple: "#ffe46b",
  speed: "#5cf07a",
};
const POWERUP_LABELS: Record<PowerUpKind, string> = {
  shield: "S",
  triple: "3x",
  speed: ">>",
};
const POWERUP_DURATION = 5; // seconds for triple/speed
const POWERUP_DROP_CHANCE = 0.18; // 18% from regular enemies
const BOSS_SPAWN_INTERVAL = 30; // seconds

type GameState = "menu" | "playing" | "gameover";

const BASE = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");

const ASSET_URLS: Record<string, string> = {
  chog: `${BASE}/assets/chog.png`,
  shramp: `${BASE}/assets/shramp.png`,
  bob: `${BASE}/assets/bob.png`,
  moncock: `${BASE}/assets/moncock.png`,
  emonad: `${BASE}/assets/emonad.png`,
};

const ENEMY_CONFIG: Record<
  EnemyType,
  {
    hp: number;
    speed: number;
    size: number;
    score: number;
    color: string;
  }
> = {
  shramp: { hp: 1, speed: 220, size: 44, score: 10, color: "#f4c430" },
  bob: { hp: 3, speed: 130, size: 56, score: 20, color: "#ff7a3a" },
  moncock: { hp: 6, speed: 110, size: 60, score: 40, color: "#a04ad6" },
  emonad: { hp: 14, speed: 150, size: 70, score: 100, color: "#7b2fbe" },
};

function loadImages(): Promise<Record<string, HTMLImageElement | null>> {
  const entries = Object.entries(ASSET_URLS);
  return Promise.all(
    entries.map(
      ([key, url]) =>
        new Promise<[string, HTMLImageElement | null]>((resolve) => {
          const img = new Image();
          img.onload = () => resolve([key, img]);
          img.onerror = () => resolve([key, null]);
          img.src = url;
        }),
    ),
  ).then((pairs) => Object.fromEntries(pairs));
}

const VIEW_W = 480;
const VIEW_H = 720;

export default function MonadShooter() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [gameState, setGameState] = useState<GameState>("menu");
  const [hud, setHud] = useState({ score: 0, hp: 100, time: 0 });
  const [finalScore, setFinalScore] = useState(0);
  const [finalTime, setFinalTime] = useState(0);
  const [name, setName] = useState("");
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [submitState, setSubmitState] = useState<
    "idle" | "submitting" | "remote" | "local" | "rejected"
  >("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Refs for the game loop (avoid re-renders inside loop)
  const stateRef = useRef<GameState>("menu");
  const imagesRef = useRef<Record<string, HTMLImageElement | null>>({});
  const keysRef = useRef<Set<string>>(new Set());
  const playerRef = useRef({
    pos: { x: VIEW_W / 2, y: VIEW_H - 90 },
    size: 56,
    speed: 320,
    hp: 100,
    maxHp: 100,
    fireCooldown: 0,
    iframes: 0,
    // === power-up state ===
    shield: false,
    tripleTimer: 0,
    speedTimer: 0,
  });
  const bulletsRef = useRef<Bullet[]>([]);
  const enemiesRef = useRef<Enemy[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const powerupsRef = useRef<PowerUp[]>([]);
  const scoreRef = useRef(0);
  const timeRef = useRef(0);
  const spawnTimerRef = useRef(0);
  const bossSpawnTimerRef = useRef(BOSS_SPAWN_INTERVAL);
  const screenShakeRef = useRef(0); // remaining shake intensity
  const hitFlashRef = useRef(0); // remaining player-hit screen flash time
  const audioCtxRef = useRef<AudioContext | null>(null);
  const starsRef = useRef<{ x: number; y: number; s: number; v: number }[]>(
    [],
  );

  useEffect(() => {
    stateRef.current = gameState;
  }, [gameState]);

  useEffect(() => {
    let cancelled = false;
    getLeaderboard().then((entries) => {
      if (!cancelled) setLeaderboard(entries);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let mounted = true;

    loadImages().then((imgs) => {
      if (!mounted) return;
      imagesRef.current = imgs;
    });

    // starfield
    starsRef.current = Array.from({ length: 80 }, () => ({
      x: Math.random() * VIEW_W,
      y: Math.random() * VIEW_H,
      s: Math.random() * 1.6 + 0.4,
      v: Math.random() * 40 + 20,
    }));

    const onKeyDown = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      keysRef.current.add(k);
      if (
        ["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)
      ) {
        e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase());
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      update(dt);
      render(ctx);

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      mounted = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetGame() {
    playerRef.current = {
      pos: { x: VIEW_W / 2, y: VIEW_H - 90 },
      size: 56,
      speed: 320,
      hp: 100,
      maxHp: 100,
      fireCooldown: 0,
      iframes: 0,
      shield: false,
      tripleTimer: 0,
      speedTimer: 0,
    };
    bulletsRef.current = [];
    enemiesRef.current = [];
    particlesRef.current = [];
    powerupsRef.current = [];
    scoreRef.current = 0;
    timeRef.current = 0;
    spawnTimerRef.current = 0;
    bossSpawnTimerRef.current = BOSS_SPAWN_INTERVAL;
    screenShakeRef.current = 0;
    hitFlashRef.current = 0;
    setHud({ score: 0, hp: 100, time: 0 });
    setSubmitState("idle");
    setSubmitError(null);
  }

  // === SOUND (lightweight WebAudio synth, no asset files) ===
  function getAudio(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!audioCtxRef.current) {
      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (Ctx) audioCtxRef.current = new Ctx();
      } catch {
        return null;
      }
    }
    return audioCtxRef.current;
  }
  function playTone(
    freq: number,
    dur: number,
    type: OscillatorType = "square",
    gain = 0.06,
    sweepTo?: number,
  ) {
    const ctx = getAudio();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    if (sweepTo !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(40, sweepTo),
        ctx.currentTime + dur,
      );
    }
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  }
  const sfx = {
    shoot: () => playTone(880, 0.05, "square", 0.03, 660),
    hit: () => playTone(420, 0.06, "square", 0.04, 320),
    death: () => playTone(220, 0.18, "sawtooth", 0.06, 80),
    playerHit: () => playTone(140, 0.25, "sawtooth", 0.09, 60),
    bossSpawn: () => {
      playTone(110, 0.4, "sawtooth", 0.1, 220);
      setTimeout(() => playTone(80, 0.5, "sawtooth", 0.1, 180), 120);
    },
    pickup: () => playTone(880, 0.12, "triangle", 0.06, 1500),
  };

  // === POWER-UPS ===
  function spawnPowerUp(x: number, y: number, kind?: PowerUpKind) {
    const kinds: PowerUpKind[] = ["shield", "triple", "speed"];
    const k = kind ?? kinds[Math.floor(Math.random() * kinds.length)];
    powerupsRef.current.push({
      kind: k,
      pos: { x, y },
      vel: { x: 0, y: 80 },
      size: 22,
      alive: true,
      life: 8,
    });
  }
  function applyPowerUp(kind: PowerUpKind) {
    const player = playerRef.current;
    if (kind === "shield") player.shield = true;
    else if (kind === "triple") player.tripleTimer = POWERUP_DURATION;
    else if (kind === "speed") player.speedTimer = POWERUP_DURATION;
    sfx.pickup();
  }

  // === BOSS ===
  function spawnBoss() {
    const cfg = ENEMY_CONFIG.emonad;
    const bossSize = 96; // bigger than normal emonad
    const boss: Enemy = {
      type: "emonad",
      pos: { x: VIEW_W / 2, y: -bossSize },
      vel: { x: 0, y: cfg.speed * 0.5 },
      hp: 40,
      maxHp: 40,
      size: bossSize,
      score: 250,
      alive: true,
      isBoss: true,
      bossDashTimer: 3 + Math.random() * 2,
      bossDashing: 0,
    };
    enemiesRef.current.push(boss);
    screenShakeRef.current = Math.max(screenShakeRef.current, 8);
    sfx.bossSpawn();
  }

  function startGame() {
    resetGame();
    setGameState("playing");
  }

  function pickEnemyType(t: number): EnemyType {
    // Difficulty windows. Emonad is reserved for the boss spawner.
    const pool: EnemyType[] = ["shramp"];
    if (t >= 10) pool.push("bob");
    if (t >= 20) pool.push("moncock");
    const weights: Record<Exclude<EnemyType, "emonad">, number> = {
      shramp: 5,
      bob: t >= 10 ? 3 : 0,
      moncock: t >= 20 ? 2 : 0,
    };
    const total = pool.reduce(
      (s, k) => s + (weights as Record<string, number>)[k],
      0,
    );
    let r = Math.random() * total;
    for (const k of pool) {
      r -= (weights as Record<string, number>)[k];
      if (r <= 0) return k;
    }
    return "shramp";
  }

  function spawnEnemy(type: EnemyType) {
    const cfg = ENEMY_CONFIG[type];
    const x = 30 + Math.random() * (VIEW_W - 60);
    const enemy: Enemy = {
      type,
      pos: { x, y: -cfg.size },
      vel: { x: 0, y: cfg.speed },
      hp: cfg.hp,
      maxHp: cfg.hp,
      size: cfg.size,
      score: cfg.score,
      alive: true,
    };
    if (type === "bob") enemy.zigPhase = Math.random() * Math.PI * 2;
    if (type === "moncock") enemy.dashCooldown = 1.5 + Math.random() * 1.5;
    enemiesRef.current.push(enemy);
  }

  function spawnParticles(x: number, y: number, color: string, count = 14) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 220;
      particlesRef.current.push({
        pos: { x, y },
        vel: { x: Math.cos(a) * sp, y: Math.sin(a) * sp },
        life: 0.5 + Math.random() * 0.4,
        maxLife: 0.9,
        color,
        size: 2 + Math.random() * 3,
      });
    }
  }

  function update(dt: number) {
    if (stateRef.current !== "playing") return;

    timeRef.current += dt;
    const t = timeRef.current;

    // Player movement
    const player = playerRef.current;
    const k = keysRef.current;
    let dx = 0;
    let dy = 0;
    if (k.has("arrowleft") || k.has("a")) dx -= 1;
    if (k.has("arrowright") || k.has("d")) dx += 1;
    if (k.has("arrowup") || k.has("w")) dy -= 1;
    if (k.has("arrowdown") || k.has("s")) dy += 1;
    if (dx !== 0 || dy !== 0) {
      const len = Math.hypot(dx, dy);
      dx /= len;
      dy /= len;
    }
    // Speed boost multiplier (power-up)
    const speedMult = player.speedTimer > 0 ? 1.5 : 1;
    player.pos.x += dx * player.speed * speedMult * dt;
    player.pos.y += dy * player.speed * speedMult * dt;
    player.pos.x = Math.max(player.size / 2, Math.min(VIEW_W - player.size / 2, player.pos.x));
    player.pos.y = Math.max(player.size / 2, Math.min(VIEW_H - player.size / 2, player.pos.y));

    // Auto-fire (and faster with space)
    player.fireCooldown -= dt;
    const firing = true; // always auto-fire
    const fireDelay = k.has(" ") ? 0.1 : 0.18;
    if (firing && player.fireCooldown <= 0) {
      const bx = player.pos.x;
      const by = player.pos.y - player.size / 2;
      // Triple-shot power-up: spread of 3 bullets
      if (player.tripleTimer > 0) {
        bulletsRef.current.push(
          { pos: { x: bx, y: by }, vel: { x: 0, y: -680 }, r: 5, alive: true },
          { pos: { x: bx, y: by }, vel: { x: -180, y: -660 }, r: 5, alive: true },
          { pos: { x: bx, y: by }, vel: { x: 180, y: -660 }, r: 5, alive: true },
        );
      } else {
        bulletsRef.current.push({
          pos: { x: bx, y: by },
          vel: { x: 0, y: -680 },
          r: 5,
          alive: true,
        });
      }
      sfx.shoot();
      player.fireCooldown = fireDelay;
    }
    if (player.iframes > 0) player.iframes -= dt;
    // Tick power-up timers
    if (player.tripleTimer > 0) player.tripleTimer = Math.max(0, player.tripleTimer - dt);
    if (player.speedTimer > 0) player.speedTimer = Math.max(0, player.speedTimer - dt);

    // Bullets
    for (const b of bulletsRef.current) {
      b.pos.x += b.vel.x * dt;
      b.pos.y += b.vel.y * dt;
      if (
        b.pos.y < -10 ||
        b.pos.y > VIEW_H + 10 ||
        b.pos.x < -10 ||
        b.pos.x > VIEW_W + 10
      ) {
        b.alive = false;
      }
    }

    // Spawn regular enemies
    spawnTimerRef.current -= dt;
    const spawnInterval = Math.max(0.25, 1.1 - t * 0.012);
    if (spawnTimerRef.current <= 0) {
      spawnTimerRef.current = spawnInterval;
      spawnEnemy(pickEnemyType(t));
    }

    // === BOSS spawner: every BOSS_SPAWN_INTERVAL seconds ===
    bossSpawnTimerRef.current -= dt;
    if (bossSpawnTimerRef.current <= 0) {
      bossSpawnTimerRef.current = BOSS_SPAWN_INTERVAL;
      spawnBoss();
    }

    // === Power-ups update ===
    for (const pu of powerupsRef.current) {
      pu.pos.x += pu.vel.x * dt;
      pu.pos.y += pu.vel.y * dt;
      pu.life -= dt;
      if (pu.pos.y > VIEW_H + pu.size || pu.life <= 0) pu.alive = false;
      // Player pickup check
      const ddx = pu.pos.x - player.pos.x;
      const ddy = pu.pos.y - player.pos.y;
      const rr = (pu.size / 2 + player.size / 2) * 0.85;
      if (pu.alive && ddx * ddx + ddy * ddy <= rr * rr) {
        applyPowerUp(pu.kind);
        pu.alive = false;
      }
    }

    // Tick screen-shake and player-hit flash decay
    if (screenShakeRef.current > 0)
      screenShakeRef.current = Math.max(0, screenShakeRef.current - dt * 30);
    if (hitFlashRef.current > 0)
      hitFlashRef.current = Math.max(0, hitFlashRef.current - dt);

    // Enemies
    for (const e of enemiesRef.current) {
      if (!e.alive) continue;
      // Decay hit-flash overlay timer (visual)
      if (e.flash && e.flash > 0) e.flash = Math.max(0, e.flash - dt);

      if (e.isBoss) {
        // === BOSS AI: slow tracker that dashes every 3-5s ===
        e.bossDashTimer = (e.bossDashTimer ?? 0) - dt;
        e.bossDashing = (e.bossDashing ?? 0) - dt;
        const dir = Math.atan2(player.pos.y - e.pos.y, player.pos.x - e.pos.x);
        if (e.bossDashing > 0) {
          // mid-dash: high speed toward last-locked direction
          const sp = 480;
          e.pos.x += Math.cos(dir) * sp * dt;
          e.pos.y += Math.sin(dir) * sp * dt;
        } else {
          // slow tracking
          const sp = 80;
          e.pos.x += Math.cos(dir) * sp * dt;
          e.pos.y += Math.sin(dir) * sp * dt;
          if (e.bossDashTimer <= 0) {
            e.bossDashing = 0.45;
            e.bossDashTimer = 3 + Math.random() * 2;
          }
        }
        // Boss stays inside the playfield (don't despawn off-screen)
        e.pos.x = Math.max(e.size / 2, Math.min(VIEW_W - e.size / 2, e.pos.x));
        e.pos.y = Math.max(e.size / 2, Math.min(VIEW_H - e.size / 2, e.pos.y));
        continue;
      }

      if (e.type === "shramp") {
        e.pos.y += e.vel.y * dt;
      } else if (e.type === "bob") {
        e.zigPhase = (e.zigPhase ?? 0) + dt * 4;
        e.pos.x += Math.sin(e.zigPhase) * 140 * dt;
        e.pos.y += e.vel.y * dt;
      } else if (e.type === "moncock") {
        e.dashCooldown = (e.dashCooldown ?? 0) - dt;
        if (e.dashCooldown <= 0) {
          const dir = Math.atan2(player.pos.y - e.pos.y, player.pos.x - e.pos.x);
          e.vel.x = Math.cos(dir) * 320;
          e.vel.y = Math.sin(dir) * 320;
          e.dashCooldown = 1.8;
          // decay back after a moment
          setTimeout(() => {
            if (e.alive) {
              e.vel.x = 0;
              e.vel.y = ENEMY_CONFIG.moncock.speed;
            }
          }, 350);
        }
        e.pos.x += e.vel.x * dt;
        e.pos.y += e.vel.y * dt;
      } else if (e.type === "emonad") {
        const dir = Math.atan2(player.pos.y - e.pos.y, player.pos.x - e.pos.x);
        const sp = ENEMY_CONFIG.emonad.speed;
        e.vel.x = Math.cos(dir) * sp;
        e.vel.y = Math.sin(dir) * sp;
        e.pos.x += e.vel.x * dt;
        e.pos.y += e.vel.y * dt;
      }
      // keep horizontally in bounds
      e.pos.x = Math.max(e.size / 2, Math.min(VIEW_W - e.size / 2, e.pos.x));
      if (e.pos.y > VIEW_H + e.size) e.alive = false;
    }

    // Bullet vs enemy
    for (const b of bulletsRef.current) {
      if (!b.alive) continue;
      for (const e of enemiesRef.current) {
        if (!e.alive) continue;
        const dx2 = b.pos.x - e.pos.x;
        const dy2 = b.pos.y - e.pos.y;
        const r = e.size / 2;
        if (dx2 * dx2 + dy2 * dy2 <= r * r) {
          b.alive = false;
          e.hp -= 1;
          // Hit-flash overlay + small particle burst on every bullet hit
          e.flash = 0.08;
          spawnParticles(b.pos.x, b.pos.y, "#ffffff", 5);
          if (e.hp <= 0) {
            e.alive = false;
            scoreRef.current += e.score;
            spawnParticles(e.pos.x, e.pos.y, ENEMY_CONFIG[e.type].color, 18);
            sfx.death();
            // Power-up drop: 100% from boss, ~18% from regular
            if (e.isBoss) {
              spawnPowerUp(e.pos.x, e.pos.y);
              screenShakeRef.current = Math.max(screenShakeRef.current, 8);
            } else if (Math.random() < POWERUP_DROP_CHANCE) {
              spawnPowerUp(e.pos.x, e.pos.y);
            }
          } else {
            sfx.hit();
          }
          break;
        }
      }
    }

    // Enemy vs player
    if (player.iframes <= 0) {
      for (const e of enemiesRef.current) {
        if (!e.alive) continue;
        const dx2 = player.pos.x - e.pos.x;
        const dy2 = player.pos.y - e.pos.y;
        const rr = (player.size / 2 + e.size / 2) * 0.7;
        if (dx2 * dx2 + dy2 * dy2 <= rr * rr) {
          // Shield power-up absorbs one hit (boss collision still pushes boss away, doesn't kill it)
          if (player.shield) {
            player.shield = false;
            player.iframes = 0.7;
            spawnParticles(player.pos.x, player.pos.y, "#4ad6ff", 22);
            sfx.pickup();
            if (!e.isBoss) {
              e.alive = false;
              spawnParticles(e.pos.x, e.pos.y, ENEMY_CONFIG[e.type].color, 12);
            }
            break;
          }
          const dmg = e.isBoss
            ? 25
            : e.type === "shramp"
              ? 10
              : e.type === "bob"
                ? 18
                : e.type === "moncock"
                  ? 28
                  : 40;
          player.hp -= dmg;
          player.iframes = 0.7;
          spawnParticles(player.pos.x, player.pos.y, "#ff3b6b", 18);
          // Trigger screen shake + brief screen flash on player damage
          screenShakeRef.current = Math.max(screenShakeRef.current, 6);
          hitFlashRef.current = 0.18;
          sfx.playerHit();
          if (!e.isBoss) {
            e.alive = false;
            spawnParticles(e.pos.x, e.pos.y, ENEMY_CONFIG[e.type].color, 12);
          }
          if (player.hp <= 0) {
            player.hp = 0;
            endGame();
          }
          break;
        }
      }
    }

    // Particles
    for (const p of particlesRef.current) {
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.vel.x *= 0.94;
      p.vel.y *= 0.94;
      p.life -= dt;
    }

    // Cleanup
    bulletsRef.current = bulletsRef.current.filter((b) => b.alive);
    enemiesRef.current = enemiesRef.current.filter((e) => e.alive);
    particlesRef.current = particlesRef.current.filter((p) => p.life > 0);
    powerupsRef.current = powerupsRef.current.filter((p) => p.alive);

    // Stars
    for (const s of starsRef.current) {
      s.y += s.v * dt;
      if (s.y > VIEW_H) {
        s.y = -2;
        s.x = Math.random() * VIEW_W;
      }
    }

    // HUD throttled state update
    setHud({
      score: scoreRef.current,
      hp: Math.max(0, Math.round(player.hp)),
      time: Math.floor(timeRef.current),
    });
  }

  function endGame() {
    setFinalScore(scoreRef.current);
    setFinalTime(Math.floor(timeRef.current));
    setGameState("gameover");
  }

  function render(ctx: CanvasRenderingContext2D) {
    // === Screen shake: offset the entire scene by a random amount ===
    const shake = screenShakeRef.current;
    const sx = shake > 0 ? (Math.random() - 0.5) * shake : 0;
    const sy = shake > 0 ? (Math.random() - 0.5) * shake : 0;

    ctx.save();
    ctx.translate(sx, sy);

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H);
    grad.addColorStop(0, "#0a0517");
    grad.addColorStop(1, "#1a0b3a");
    ctx.fillStyle = grad;
    ctx.fillRect(-20, -20, VIEW_W + 40, VIEW_H + 40);

    // Stars
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    for (const s of starsRef.current) {
      ctx.fillRect(s.x, s.y, s.s, s.s);
    }

    // Player
    const p = playerRef.current;
    const blink = p.iframes > 0 && Math.floor(p.iframes * 20) % 2 === 0;
    if (!blink) {
      drawSprite(ctx, "chog", p.pos.x, p.pos.y, p.size, "#7b2fbe");
    }
    // === Shield aura around player when shield power-up is active ===
    if (p.shield) {
      ctx.strokeStyle = "rgba(74,214,255,0.9)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.pos.x, p.pos.y, p.size / 2 + 6 + Math.sin(timeRef.current * 8) * 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(74,214,255,0.12)";
      ctx.beginPath();
      ctx.arc(p.pos.x, p.pos.y, p.size / 2 + 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bullets
    ctx.fillStyle = "#ffe46b";
    for (const b of bulletsRef.current) {
      ctx.beginPath();
      ctx.arc(b.pos.x, b.pos.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,228,107,0.4)";
      ctx.beginPath();
      ctx.arc(b.pos.x, b.pos.y, b.r * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffe46b";
    }

    // Enemies
    for (const e of enemiesRef.current) {
      drawSprite(ctx, e.type, e.pos.x, e.pos.y, e.size, ENEMY_CONFIG[e.type].color);
      // Boss aura
      if (e.isBoss) {
        ctx.strokeStyle = "rgba(255,80,140,0.7)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(e.pos.x, e.pos.y, e.size / 2 + 6, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Hit-flash overlay (white pulse on damage)
      if (e.flash && e.flash > 0) {
        ctx.globalAlpha = Math.min(0.7, e.flash * 8);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(
          e.pos.x - e.size / 2,
          e.pos.y - e.size / 2,
          e.size,
          e.size,
        );
        ctx.globalAlpha = 1;
      }
      if (e.maxHp > 1) {
        const w = e.size;
        const hpw = (e.hp / e.maxHp) * w;
        ctx.fillStyle = "rgba(0,0,0,0.5)";
        ctx.fillRect(e.pos.x - w / 2, e.pos.y - e.size / 2 - 8, w, 4);
        ctx.fillStyle = e.isBoss ? "#ff6b8a" : "#5cf07a";
        ctx.fillRect(e.pos.x - w / 2, e.pos.y - e.size / 2 - 8, hpw, 4);
      }
    }

    // === Power-ups ===
    for (const pu of powerupsRef.current) {
      const blinkPU = pu.life < 2 && Math.floor(pu.life * 8) % 2 === 0;
      if (blinkPU) continue;
      const color = POWERUP_COLORS[pu.kind];
      ctx.save();
      ctx.translate(pu.pos.x, pu.pos.y);
      ctx.rotate(timeRef.current * 2);
      ctx.fillStyle = color;
      ctx.strokeStyle = "white";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const s2 = pu.size;
      ctx.rect(-s2 / 2, -s2 / 2, s2, s2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "white";
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(POWERUP_LABELS[pu.kind], pu.pos.x, pu.pos.y);
      ctx.textBaseline = "alphabetic";
    }

    // Particles
    for (const part of particlesRef.current) {
      const a = Math.max(0, part.life / part.maxLife);
      ctx.globalAlpha = a;
      ctx.fillStyle = part.color;
      ctx.fillRect(part.pos.x, part.pos.y, part.size, part.size);
    }
    ctx.globalAlpha = 1;

    ctx.restore();

    // === Player-hit screen flash overlay (drawn on top, no shake) ===
    if (hitFlashRef.current > 0) {
      ctx.globalAlpha = Math.min(0.45, hitFlashRef.current * 2.5);
      ctx.fillStyle = "#ff3b6b";
      ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx.globalAlpha = 1;
    }

    // === Active power-up indicators (top-right of canvas) ===
    const buffs: { label: string; color: string; t?: number }[] = [];
    if (p.shield) buffs.push({ label: "SHIELD", color: POWERUP_COLORS.shield });
    if (p.tripleTimer > 0)
      buffs.push({ label: `3X ${p.tripleTimer.toFixed(1)}s`, color: POWERUP_COLORS.triple });
    if (p.speedTimer > 0)
      buffs.push({ label: `SPD ${p.speedTimer.toFixed(1)}s`, color: POWERUP_COLORS.speed });
    let by = 36;
    for (const buff of buffs) {
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.fillRect(VIEW_W - 110, by, 100, 18);
      ctx.fillStyle = buff.color;
      ctx.fillRect(VIEW_W - 110, by, 4, 18);
      ctx.fillStyle = "white";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(buff.label, VIEW_W - 100, by + 13);
      by += 22;
    }
  }

  function drawSprite(
    ctx: CanvasRenderingContext2D,
    key: string,
    x: number,
    y: number,
    size: number,
    fallback: string,
  ) {
    const img = imagesRef.current[key];
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
    } else {
      ctx.fillStyle = fallback;
      ctx.fillRect(x - size / 2, y - size / 2, size, size);
      ctx.fillStyle = "white";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(key, x, y + 4);
    }
  }

  async function handleSubmit() {
    if (submitState === "submitting" || submitState === "remote") return;
    setSubmitState("submitting");
    setSubmitError(null);
    const result = await submitScore(name, finalScore, finalTime);
    setLeaderboard(result.entries);
    setSubmitState(result.status);
    setSubmitError(result.error ?? null);
  }

  return (
    <div
      ref={wrapRef}
      style={{
        minHeight: "100vh",
        background: "radial-gradient(ellipse at top, #2b1466 0%, #07030f 70%)",
        color: "white",
        fontFamily:
          "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        padding: "20px 12px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 16,
      }}
    >
      <header style={{ textAlign: "center" }}>
        <h1
          style={{
            margin: 0,
            fontSize: 28,
            letterSpacing: 2,
            color: "#c9a8ff",
            textShadow: "0 0 16px rgba(155,89,255,0.5)",
          }}
        >
          MONAD SHOOTER
        </h1>
        <p style={{ margin: "4px 0 0", fontSize: 12, opacity: 0.7 }}>
          WASD / Arrows to move · Space for rapid fire
        </p>
      </header>

      <div style={{ display: "flex", gap: 24, flexWrap: "wrap", justifyContent: "center", alignItems: "flex-start" }}>
        <div style={{ position: "relative" }}>
          <canvas
            ref={canvasRef}
            width={VIEW_W}
            height={VIEW_H}
            style={{
              display: "block",
              borderRadius: 12,
              boxShadow:
                "0 0 0 1px rgba(155,89,255,0.4), 0 20px 60px rgba(0,0,0,0.6)",
              background: "#07030f",
              maxWidth: "100%",
              height: "auto",
            }}
          />

          {/* HUD overlay */}
          <div
            style={{
              position: "absolute",
              top: 8,
              left: 8,
              right: 8,
              display: "flex",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 13,
              fontWeight: 600,
              pointerEvents: "none",
            }}
          >
            <div style={hudPill()}>SCORE {hud.score}</div>
            <div style={hudPill()}>TIME {hud.time}s</div>
          </div>
          <div
            style={{
              position: "absolute",
              left: 8,
              right: 8,
              bottom: 8,
              pointerEvents: "none",
            }}
          >
            <div
              style={{
                height: 10,
                borderRadius: 6,
                background: "rgba(255,255,255,0.1)",
                overflow: "hidden",
                border: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <div
                style={{
                  width: `${hud.hp}%`,
                  height: "100%",
                  background:
                    hud.hp > 50
                      ? "linear-gradient(90deg,#5cf07a,#34c45a)"
                      : hud.hp > 20
                        ? "linear-gradient(90deg,#ffe46b,#ffaa3a)"
                        : "linear-gradient(90deg,#ff6b8a,#ff3b6b)",
                  transition: "width 0.15s",
                }}
              />
            </div>
            <div style={{ fontSize: 11, opacity: 0.8, marginTop: 4 }}>
              HP {hud.hp}/100
            </div>
          </div>

          {/* Menu overlay */}
          {gameState === "menu" && (
            <div style={overlayStyle()}>
              <div style={{ textAlign: "center", maxWidth: 360 }}>
                <h2 style={{ marginTop: 0, color: "#c9a8ff" }}>Defend the Monad</h2>
                <p style={{ fontSize: 14, opacity: 0.85, lineHeight: 1.5 }}>
                  You are <strong>Chog</strong>. Survive waves of Shramp, Bob,
                  Moncock, and Emonad. Shoot them down. Don&apos;t die.
                </p>
                <button onClick={startGame} style={primaryBtnStyle()}>
                  START GAME
                </button>
              </div>
            </div>
          )}

          {/* Game over overlay */}
          {gameState === "gameover" && (
            <div style={overlayStyle()}>
              <div style={{ textAlign: "center", width: "100%", maxWidth: 360 }}>
                <h2 style={{ marginTop: 0, color: "#ff6b8a" }}>GAME OVER</h2>
                <p style={{ margin: "4px 0", fontSize: 14 }}>
                  Final Score: <strong>{finalScore}</strong>
                </p>
                <p style={{ margin: "4px 0 12px", fontSize: 13, opacity: 0.8 }}>
                  Survived: {finalTime}s
                </p>
                {submitState !== "remote" && submitState !== "local" && (
                  <div
                    style={{
                      display: "flex",
                      gap: 6,
                      justifyContent: "center",
                      marginBottom: 12,
                    }}
                  >
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name"
                      maxLength={16}
                      disabled={submitState === "submitting"}
                      style={inputStyle()}
                    />
                    <button
                      onClick={handleSubmit}
                      style={primaryBtnStyle()}
                      disabled={submitState === "submitting"}
                    >
                      {submitState === "submitting" ? "SAVING..." : "SUBMIT"}
                    </button>
                  </div>
                )}
                {submitState === "remote" && (
                  <p style={{ fontSize: 12, color: "#5cf07a", marginBottom: 12 }}>
                    Score saved to global leaderboard!
                  </p>
                )}
                {submitState === "local" && (
                  <div style={{ marginBottom: 12 }}>
                    <p style={{ fontSize: 12, color: "#ffe46b", margin: "0 0 4px" }}>
                      Saved locally — Firebase write failed.
                    </p>
                    {submitError && (
                      <p
                        style={{
                          fontSize: 10,
                          color: "#ff8aab",
                          opacity: 0.85,
                          margin: 0,
                          wordBreak: "break-word",
                        }}
                      >
                        {submitError}
                      </p>
                    )}
                  </div>
                )}
                {submitState === "rejected" && (
                  <p style={{ fontSize: 12, color: "#ff6b8a", marginBottom: 12 }}>
                    {submitError || "Score rejected."}
                  </p>
                )}
                <button onClick={startGame} style={secondaryBtnStyle()}>
                  PLAY AGAIN
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Leaderboard panel */}
        <aside
          style={{
            width: 240,
            background: "rgba(20,10,40,0.6)",
            border: "1px solid rgba(155,89,255,0.3)",
            borderRadius: 12,
            padding: 16,
            backdropFilter: "blur(8px)",
          }}
        >
          <h3
            style={{
              marginTop: 0,
              marginBottom: 12,
              color: "#c9a8ff",
              fontSize: 16,
              letterSpacing: 1,
            }}
          >
            LEADERBOARD
          </h3>
          {leaderboard.length === 0 ? (
            <p style={{ fontSize: 12, opacity: 0.6 }}>
              No scores yet. Be the first.
            </p>
          ) : (
            <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {leaderboard.map((entry, i) => (
                <li
                  key={`${entry.ts}-${i}`}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    padding: "6px 0",
                    fontSize: 13,
                    borderBottom:
                      i < leaderboard.length - 1
                        ? "1px solid rgba(255,255,255,0.06)"
                        : "none",
                  }}
                >
                  <span style={{ opacity: 0.9 }}>
                    <span style={{ color: "#c9a8ff", marginRight: 6 }}>
                      {i + 1}.
                    </span>
                    {entry.name}
                  </span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>
                    {entry.score}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.08)", fontSize: 11, opacity: 0.6, lineHeight: 1.5 }}>
            {isFirebaseConfigured()
              ? "Global leaderboard powered by Firebase."
              : "Scores save locally. Add VITE_FIREBASE_API_KEY for global scores."}
          </div>
        </aside>
      </div>

      {/* Enemy guide */}
      <div
        style={{
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          justifyContent: "center",
          marginTop: 8,
        }}
      >
        {(
          [
            ["shramp", "Shramp", "Fast · 10pts"],
            ["bob", "Bob", "Zigzag · 20pts"],
            ["moncock", "Moncock", "Dasher · 40pts"],
            ["emonad", "Emonad", "Tracker · 100pts"],
          ] as const
        ).map(([key, label, sub]) => (
          <div
            key={key}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 12px",
              background: "rgba(20,10,40,0.6)",
              border: "1px solid rgba(155,89,255,0.25)",
              borderRadius: 999,
              fontSize: 12,
            }}
          >
            <img
              src={ASSET_URLS[key]}
              alt={label}
              width={28}
              height={28}
              style={{ borderRadius: 4 }}
            />
            <div>
              <div style={{ fontWeight: 600 }}>{label}</div>
              <div style={{ fontSize: 10, opacity: 0.7 }}>{sub}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function hudPill(): React.CSSProperties {
  return {
    background: "rgba(0,0,0,0.55)",
    padding: "4px 10px",
    borderRadius: 999,
    border: "1px solid rgba(155,89,255,0.3)",
    backdropFilter: "blur(4px)",
  };
}

function overlayStyle(): React.CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    background: "rgba(7,3,15,0.85)",
    backdropFilter: "blur(4px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    padding: 20,
  };
}

function primaryBtnStyle(): React.CSSProperties {
  return {
    background: "linear-gradient(135deg,#9b59ff,#6a2dc4)",
    color: "white",
    border: "none",
    padding: "10px 18px",
    borderRadius: 8,
    fontSize: 14,
    fontWeight: 700,
    letterSpacing: 1,
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(155,89,255,0.4)",
  };
}

function secondaryBtnStyle(): React.CSSProperties {
  return {
    background: "transparent",
    color: "#c9a8ff",
    border: "1px solid rgba(155,89,255,0.5)",
    padding: "8px 16px",
    borderRadius: 8,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
  };
}

function inputStyle(): React.CSSProperties {
  return {
    flex: 1,
    background: "rgba(255,255,255,0.05)",
    border: "1px solid rgba(155,89,255,0.4)",
    borderRadius: 8,
    color: "white",
    padding: "8px 12px",
    fontSize: 13,
    outline: "none",
    minWidth: 0,
  };
}
