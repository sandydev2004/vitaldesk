/**
 * Centralized Firebase client configuration for VITALDESK.
 * Single source of truth used across all frontend pages (Auth, Firestore, Realtime Database).
 */
(function (global) {
    const firebaseConfig = {
        apiKey: "AIzaSyA4R2K5CZdjxo5WWXzUVe-sq2j74XSn0wE",
        authDomain: "vitaldesk-88ef4.firebaseapp.com",
        databaseURL: "https://vitaldesk-88ef4-default-rtdb.firebaseio.com/",
        projectId: "vitaldesk-88ef4",
        storageBucket: "vitaldesk-88ef4.firebasestorage.app",
        messagingSenderId: "956425941009",
        appId: "1:956425941009:web:9603d6f4006029fe2c01b0",
        measurementId: "G-4JVLRR5L6C"
    };

    global.VITALDESK_FIREBASE_CONFIG = Object.freeze(firebaseConfig);
})(window);
