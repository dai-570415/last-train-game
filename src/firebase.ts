import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
    apiKey: "AIzaSyC9_HArxpYlt4zjifmkOzKf1iOBSShjMWs",
    authDomain: "last-train-game.firebaseapp.com",
    projectId: "last-train-game",
    storageBucket: "last-train-game.firebasestorage.app",
    messagingSenderId: "673446161107",
    appId: "1:673446161107:web:a6deaa92fe54daa72bc226",
    measurementId: "G-14VLCEGKQY"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const provider = new GoogleAuthProvider();
export const db = getFirestore(app);
