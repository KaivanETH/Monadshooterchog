# Monad Shooter

A 2D top-down arcade shooter set in the Monad universe. Play as **Chog** and survive waves of Shramp, Bob, Moncock, and Emonad.

## Controls

- **WASD** or **Arrow keys** — move
- **Space** — rapid fire (auto-fire is on by default)

## Difficulty

- 0–10s: Shramp only
- 10–20s: Shramp + Bob
- 20–40s: + Moncock
- 40s+: + Emonad
- Spawn rate increases over time

## Scoring

| Enemy   | Behavior                  | Score |
| ------- | ------------------------- | ----- |
| Shramp  | Fast, straight down       | 10    |
| Bob     | Medium, zig-zag           | 20    |
| Moncock | Tanky, dashes at player   | 40    |
| Emonad  | Boss-tier, tracks player  | 100   |

## Leaderboard

The top-10 leaderboard is stored in your browser's `localStorage` by default — no setup required. A basic anti-cheat check rejects unrealistic score-to-time ratios.

### Optional: Switch to Firebase Firestore

If you want a global leaderboard across all players:

1. Create a Firebase project at https://console.firebase.google.com
2. Enable **Firestore Database** (Native mode)
3. Install Firebase: `pnpm --filter @workspace/monad-shooter add firebase`
4. Create `src/lib/firebase.ts` and paste your config:

   ```ts
   import { initializeApp } from "firebase/app";
   import { getFirestore } from "firebase/firestore";

   const firebaseConfig = {
     apiKey: "YOUR_API_KEY",
     authDomain: "YOUR_PROJECT.firebaseapp.com",
     projectId: "YOUR_PROJECT",
     storageBucket: "YOUR_PROJECT.appspot.com",
     messagingSenderId: "...",
     appId: "...",
   };

   export const app = initializeApp(firebaseConfig);
   export const db = getFirestore(app);
   ```

5. Replace `submitScore` / `getLeaderboard` in `src/lib/leaderboard.ts` to use Firestore:

   ```ts
   import { collection, addDoc, query, orderBy, limit, getDocs } from "firebase/firestore";
   import { db } from "./firebase";

   export async function submitScore(name, score, time) {
     if (!isScoreLegit(score, time)) return getLeaderboard();
     await addDoc(collection(db, "scores"), { name, score, time, ts: Date.now() });
     return getLeaderboard();
   }

   export async function getLeaderboard() {
     const q = query(collection(db, "scores"), orderBy("score", "desc"), limit(10));
     const snap = await getDocs(q);
     return snap.docs.map((d) => d.data());
   }
   ```

6. Set Firestore rules so only valid score writes are allowed.

## Assets

Character images live in `public/assets/`:
- `chog.png` — player
- `shramp.png`, `bob.png`, `moncock.png`, `emonad.png` — enemies

Replace these PNGs with your own art any time. If an image fails to load, the game falls back to colored rectangles labeled with the enemy name.
