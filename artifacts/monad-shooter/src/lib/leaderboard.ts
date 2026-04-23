import {
  collection,
  addDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
} from "firebase/firestore";
import { getDb, isFirebaseConfigured } from "./firebase";

export type LeaderboardEntry = {
  name: string;
  score: number;
  time: number;
  ts: number;
};

const STORAGE_KEY = "monad_shooter_leaderboard_v1";
const COLLECTION = "scores";
const MAX_ENTRIES = 10;

function readLocal(): LeaderboardEntry[] {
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

function writeLocal(entries: LeaderboardEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore quota errors
  }
}

export function isScoreLegit(score: number, time: number): boolean {
  if (!Number.isFinite(score) || !Number.isFinite(time)) return false;
  if (score < 0 || time < 0) return false;
  if (time < 1 && score > 0) return false;
  const ratio = score / Math.max(time, 1);
  return ratio <= 200;
}

export type SubmitStatus = "remote" | "local" | "rejected";

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export async function getLeaderboard(): Promise<LeaderboardEntry[]> {
  const db = getDb();
  if (db) {
    try {
      const q = query(
        collection(db, COLLECTION),
        orderBy("score", "desc"),
        limit(MAX_ENTRIES),
      );
      const snap = await withTimeout(getDocs(q), 6000, "Firestore read");
      const remote: LeaderboardEntry[] = snap.docs.map((d) => {
        const data = d.data() as Partial<LeaderboardEntry> & {
          ts?: number | { toMillis?: () => number };
        };
        const tsRaw = data.ts;
        const ts =
          typeof tsRaw === "number"
            ? tsRaw
            : tsRaw && typeof (tsRaw as { toMillis?: () => number }).toMillis === "function"
              ? (tsRaw as { toMillis: () => number }).toMillis()
              : Date.now();
        return {
          name: typeof data.name === "string" ? data.name : "Player",
          score: typeof data.score === "number" ? data.score : 0,
          time: typeof data.time === "number" ? data.time : 0,
          ts,
        };
      });
      // Merge remote + local so local-only entries still appear if Firestore is empty
      const merged = [...remote, ...readLocal()];
      const seen = new Set<string>();
      const unique = merged.filter((e) => {
        const key = `${e.name}|${e.score}|${e.time}|${e.ts}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return unique
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_ENTRIES);
    } catch (err) {
      console.error("[leaderboard] Firestore read failed, using local:", err);
      return readLocal();
    }
  }
  return readLocal();
}

export async function submitScore(
  name: string,
  score: number,
  time: number,
): Promise<{ entries: LeaderboardEntry[]; status: SubmitStatus; error?: string }> {
  const cleanName = (name || "Player").trim().slice(0, 16) || "Player";
  if (!isScoreLegit(score, time)) {
    const entries = await getLeaderboard();
    return { entries, status: "rejected", error: "Score rejected by anti-cheat check." };
  }
  const entry: LeaderboardEntry = {
    name: cleanName,
    score: Math.floor(score),
    time: Math.floor(time),
    ts: Date.now(),
  };

  // 1) Always write to local first so the user immediately sees their score.
  const localNext = [...readLocal(), entry]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ENTRIES);
  writeLocal(localNext);

  const db = getDb();
  if (!db) {
    return { entries: localNext, status: "local" };
  }

  // 2) Try Firestore with a timeout so a hanging request doesn't block the UI.
  try {
    await withTimeout(
      addDoc(collection(db, COLLECTION), {
        name: entry.name,
        score: entry.score,
        time: entry.time,
        ts: serverTimestamp(),
      }),
      8000,
      "Firestore write",
    );
    const entries = await getLeaderboard();
    return { entries, status: "remote" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[leaderboard] Firestore write failed:", err);
    return { entries: localNext, status: "local", error: msg };
  }
}

export { isFirebaseConfigured };
