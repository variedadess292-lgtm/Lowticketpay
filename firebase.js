
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";

import { getAuth } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyChRM0g23uWLWimgH5eD-wNs3UNEykLNHs",
  authDomain: "klikpay-d7e15.firebaseapp.com",
  projectId: "klikpay-d7e15",
  storageBucket: "klikpay-d7e15.firebasestorage.app",
  messagingSenderId: "823615845879",
  appId: "1:823615845879:web:2e32d9d8788aa2ac43eaf2"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);

export const db = getFirestore(app);
