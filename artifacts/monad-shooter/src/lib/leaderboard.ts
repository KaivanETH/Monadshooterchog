export type LeaderboardEntry = {
  name: string;
  score: number;
  time: number;
  ts: number;
};

const STORAGE_KEY = "monad_shooter_leaderboard_v1";
const MAX_ENTRIES = 10;

export function getLeaderboard(): LeaderboardEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LeaderboardEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e) =>
          typeof e?.name === "string" &&
          typeof e?.score === "number" &&
          typeof e?.time === "number",
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function isScoreLegit(score: number, time: number): boolean {
  if (!Number.isFinite(score) || !Number.isFinite(time)) return false;
  if (score < 0 || time < 0) return false;
  if (time < 1 && score > 0) return false;
  const ratio = score / Math.max(time, 1);
  return ratio <= 200;
}

export function submitScore(
  name: string,
  score: number,
  time: number,
): LeaderboardEntry[] {
  const cleanName = (name || "Player").trim().slice(0, 16) || "Player";
  if (!isScoreLegit(score, time)) {
    return getLeaderboard();
  }
  const entry: LeaderboardEntry = {
    name: cleanName,
    score: Math.floor(score),
    time: Math.floor(time),
    ts: Date.now(),
  };
  const current = getLeaderboard();
  const next = [...current, entry]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ENTRIES);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}
