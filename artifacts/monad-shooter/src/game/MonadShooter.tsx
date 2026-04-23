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
};

type Particle = {
  pos: Vec;
  vel: Vec;
  life: number;
  maxLife: number;
  color: string;
  size: number;
};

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
  });
  const bulletsRef = useRef<Bullet[]>([]);
  const enemiesRef = useRef<Enemy[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const scoreRef = useRef(0);
  const timeRef = useRef(0);
  const spawnTimerRef = useRef(0);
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
    };
    bulletsRef.current = [];
    enemiesRef.current = [];
    particlesRef.current = [];
    scoreRef.current = 0;
    timeRef.current = 0;
    spawnTimerRef.current = 0;
    setHud({ score: 0, hp: 100, time: 0 });
    setSubmitState("idle");
    setSubmitError(null);
  }

  function startGame() {
    resetGame();
    setGameState("playing");
  }

  function pickEnemyType(t: number): EnemyType {
    // Difficulty windows
    const pool: EnemyType[] = ["shramp"];
    if (t >= 10) pool.push("bob");
    if (t >= 20) pool.push("moncock");
    if (t >= 40) pool.push("emonad");
    // Weight: later enemies less common
    const weights: Record<EnemyType, number> = {
      shramp: 5,
      bob: t >= 10 ? 3 : 0,
      moncock: t >= 20 ? 2 : 0,
      emonad: t >= 40 ? 1 : 0,
    };
    const total = pool.reduce((s, k) => s + weights[k], 0);
    let r = Math.random() * total;
    for (const k of pool) {
      r -= weights[k];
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
    player.pos.x += dx * player.speed * dt;
    player.pos.y += dy * player.speed * dt;
    player.pos.x = Math.max(player.size / 2, Math.min(VIEW_W - player.size / 2, player.pos.x));
    player.pos.y = Math.max(player.size / 2, Math.min(VIEW_H - player.size / 2, player.pos.y));

    // Auto-fire (and faster with space)
    player.fireCooldown -= dt;
    const firing = true; // always auto-fire
    const fireDelay = k.has(" ") ? 0.1 : 0.18;
    if (firing && player.fireCooldown <= 0) {
      bulletsRef.current.push({
        pos: { x: player.pos.x, y: player.pos.y - player.size / 2 },
        vel: { x: 0, y: -680 },
        r: 5,
        alive: true,
      });
      player.fireCooldown = fireDelay;
    }
    if (player.iframes > 0) player.iframes -= dt;

    // Bullets
    for (const b of bulletsRef.current) {
      b.pos.x += b.vel.x * dt;
      b.pos.y += b.vel.y * dt;
      if (b.pos.y < -10) b.alive = false;
    }

    // Spawn
    spawnTimerRef.current -= dt;
    const spawnInterval = Math.max(0.25, 1.1 - t * 0.012);
    if (spawnTimerRef.current <= 0) {
      spawnTimerRef.current = spawnInterval;
      spawnEnemy(pickEnemyType(t));
    }

    // Enemies
    for (const e of enemiesRef.current) {
      if (!e.alive) continue;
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
          if (e.hp <= 0) {
            e.alive = false;
            scoreRef.current += e.score;
            spawnParticles(e.pos.x, e.pos.y, ENEMY_CONFIG[e.type].color, 18);
          } else {
            spawnParticles(b.pos.x, b.pos.y, "#ffffff", 4);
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
          const dmg =
            e.type === "shramp"
              ? 10
              : e.type === "bob"
                ? 18
                : e.type === "moncock"
                  ? 28
                  : 40;
          player.hp -= dmg;
          player.iframes = 0.7;
          spawnParticles(player.pos.x, player.pos.y, "#ff3b6b", 18);
          e.alive = false;
          spawnParticles(e.pos.x, e.pos.y, ENEMY_CONFIG[e.type].color, 12);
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
    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H);
    grad.addColorStop(0, "#0a0517");
    grad.addColorStop(1, "#1a0b3a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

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
      if (e.maxHp > 1) {
        const w = e.size;
        const hpw = (e.hp / e.maxHp) * w;
        ctx.fillStyle = "rgba(0,0,0,0.5)";
        ctx.fillRect(e.pos.x - w / 2, e.pos.y - e.size / 2 - 8, w, 4);
        ctx.fillStyle = "#5cf07a";
        ctx.fillRect(e.pos.x - w / 2, e.pos.y - e.size / 2 - 8, hpw, 4);
      }
    }

    // Particles
    for (const part of particlesRef.current) {
      const a = Math.max(0, part.life / part.maxLife);
      ctx.globalAlpha = a;
      ctx.fillStyle = part.color;
      ctx.fillRect(part.pos.x, part.pos.y, part.size, part.size);
    }
    ctx.globalAlpha = 1;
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
