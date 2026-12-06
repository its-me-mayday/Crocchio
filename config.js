// Crocchio settings. Change these and push: no build step.

// TURN servers let two browsers talk when a network blocks direct connections
// (strict mobile NATs, some office or school Wi-Fi). Without one, those people
// simply never see each other.
//
// Option A: static servers, e.g. your own coturn:
//   export const TURN_SERVERS = [
//     { urls: "turn:turn.example.com:3478", username: "crocchio", credential: "secret" },
//   ];
//
// Option B: a URL that returns an ICE servers array, e.g. a free Metered / Open Relay
// account (dashboard.metered.ca → TURN Server → API key):
//   export const TURN_CREDENTIALS_URL = "https://YOURAPP.metered.live/api/v1/turn/credentials?apiKey=YOUR_KEY";
//
// Anything here is public, because the page is public: use credentials meant for browsers.

export const TURN_SERVERS = [];
export const TURN_CREDENTIALS_URL = "";

// Largest file a person can send, in bytes. Photos are shrunk before sending.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
