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

export async function getLeaderboard(): Promise<LeaderboardEntry[]> {
  const db = getDb();
  if (db) {
    try {
      const q = query(
        collection(db, COLLECTION),
        orderBy("score", "desc"),
        limit(MAX_ENTRIES),
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => {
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
    } catch (err) {
      console.error("Firestore getLeaderboard failed, falling back:", err);
      return readLocal();
    }
  }
  return readLocal();
}

export async function submitScore(
  name: string,
  score: number,
  time: number,
): Promise<LeaderboardEntry[]> {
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

  const db = getDb();
  if (db) {
    try {
      await addDoc(collection(db, COLLECTION), {
        name: entry.name,
        score: entry.score,
        time: entry.time,
        ts: serverTimestamp(),
      });
      return getLeaderboard();
    } catch (err) {
      console.error("Firestore submitScore failed, falling back:", err);
    }
  }

  // local fallback
  const next = [...readLocal(), entry]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ENTRIES);
  writeLocal(next);
  return next;
}

export { isFirebaseConfigured };
