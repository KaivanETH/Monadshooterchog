import { initializeApp, type FirebaseApp } from "firebase/app";
import { getFirestore, type Firestore } from "firebase/firestore";

const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;

const firebaseConfig = {
  apiKey: apiKey ?? "",
  authDomain: "monad-shooter.firebaseapp.com",
  projectId: "monad-shooter",
  storageBucket: "monad-shooter.firebasestorage.app",
  messagingSenderId: "765532804011",
  appId: "1:765532804011:web:94ca6a7859cf2672d078ee",
  measurementId: "G-WKD5LZ4RWF",
};

let _app: FirebaseApp | null = null;
let _db: Firestore | null = null;

export function isFirebaseConfigured(): boolean {
  return Boolean(apiKey);
}

export function getDb(): Firestore | null {
  if (!isFirebaseConfigured()) return null;
  if (!_app) {
    _app = initializeApp(firebaseConfig);
    _db = getFirestore(_app);
  }
  return _db;
}
