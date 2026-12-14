// Themed copy (#509). A theme may give the dashboard's ambient text a voice:
// the sidebar tagline, the sign-in subtitle, loading and empty states.
//
// Rules, so a theme never costs an operator anything:
// - Action labels, nav labels, field labels, errors and data meanings stay
//   plain in every theme. A voice only decorates or adds; it never renames
//   what a control does.
// - Decorative lines are aria-hidden where they sit beside plain text, so
//   screen readers hear the same page in every theme.
// - Villain is an homage to MF DOOM. Its lines are original; song and album
//   titles appear only as nods. Never paste lyrics in here.
// - A deployment can add its own lines from a voice pack (#511, LTMS_VOICE_PACK,
//   served at /api/admin/voice-pack). A pack string replaces a built-in line; a
//   pack list adds to a pool. Without a pack, the built-in lines are used.
//
// Keys: "page.<name>" is a page's subtitle (PageHeader's `voice` prop). The
// rest are moments: healthAllClear, chainsOk, chainsBroken, tombstone, error,
// pingAnswered, rateLimited, soundTip.
import { useSyncExternalStore } from "react";
import { currentTheme, onThemeChange } from "./theme.js";

export const VOICES = {
  villain: {
    tagline: "ALL CAPS fleet memory",
    loginLead: "The villain keeps the fleet's memory. Mask on to sign in.",
    signingIn: "Masking up…",
    signedInAs: "Behind the mask: {name}",
    signOut: "Sign out (mask off)",
    loading: [
      "Operation: Doomsday in progress",
      "Squeezing the accordion",
      "Feeding it through the meat grinder",
      "Digging in the crates",
      "Flipping the sample",
      "Warming up the metal fingers",
      "Counting rhymes like dimes",
      "Stacking the money folder",
      "Simmering the next course",
      "Cueing the vaudeville villain",
    ],
    empty: [
      "Quiet in the lair. For now.",
      "Strange ways: nothing here yet.",
      "Empty plate. The next course is coming.",
      "No beef yet. Just the beat.",
      "The villain is patient. Records will come.",
      "Shadows of tomorrow; nothing today.",
      "One beer, zero records.",
    ],

    // Page subtitles (#511): one short line beside each page's plain title.
    "page.overview": "The whole operation, seen from behind the mask.",
    "page.members": "The crew. Every one of them signs their work.",
    "page.health": "Checking every pulse in the lair.",
    "page.volume": "How hard the beat is hitting right now.",
    "page.timeline": "Every move in order. The villain keeps receipts.",
    "page.integrity": "Nobody edits the villain's ledger.",
    "page.audit": "Rapp Snitch Knishes: who read what, and when.",
    "page.export": "Packing the money folder.",
    "page.datasets": "The money folder, sorted and stacked.",
    "page.charter": "House rules. Read them, sign them, live by them.",
    "page.conversation": "The crew, talking amongst themselves.",
    "page.geography": "Signals inbound from all over the map.",
    "page.directives": "Orders from the top of the lair.",
    "page.swarms": "Crews within the crew.",
    "page.access": "Who gets through the door, and how far in.",
    "page.retention": "What stays in the vault, and for how long.",
    "page.settings": "Adjusting the mask.",
    "page.system": "Under the hood of the doomsday device.",
    "page.lessons": "Hard lessons, written down so nobody learns them twice.",
    "page.outcomes": "Every scheme, and how it played out.",
    "page.lrs": "Where the learning records stack up.",

    // Moments (#511).
    healthAllClear: [
      "Smooth as butter. Every pulse checks out.",
      "All green. Suspiciously calm in here.",
      "Great day in the lair.",
    ],
    chainsOk: [
      "Every link holds. The ledger stays clean.",
      "Not one forged signature. The villain approves.",
    ],
    chainsBroken: [
      "A hole in the chain. Somebody's got some explaining to do.",
      "Who touched the ledger? The mask wants a word.",
    ],
    tombstone: "Laid to rest. The hash lives on.",
    error: [
      "A glitch out of nowhere. Even villains get those.",
      "Plot twist.",
      "The doomsday device hiccuped.",
    ],
    pingAnswered: "Called it out; it called back.",
    rateLimited: "Slow your roll. The server is pacing this one.",
    soundTip: "Every record drops a note. Turn it up.",
  },
};

// A deployment's voice pack (#511): { theme: { key: line | [lines] } }.
let PACK = {};
let packVersion = 0;
const PACK_EVENT = "ltms:voice-pack";

/** Use a deployment's voice pack (from /api/admin/voice-pack); null clears it. */
export function applyVoicePack(pack) {
  const next = {};
  for (const [theme, voice] of Object.entries(pack && typeof pack === "object" ? pack : {})) {
    if (!voice || typeof voice !== "object") continue;
    const lines = {};
    for (const [key, v] of Object.entries(voice)) {
      if (typeof v === "string" && v.trim()) lines[key] = v.trim();
      else if (Array.isArray(v)) {
        const pool = v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
        if (pool.length) lines[key] = pool;
      }
    }
    if (Object.keys(lines).length) next[theme] = lines;
  }
  PACK = next;
  packVersion += 1;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(PACK_EVENT));
}

function onPackChange(fn) {
  window.addEventListener(PACK_EVENT, fn);
  return () => window.removeEventListener(PACK_EVENT, fn);
}

/** Every line the theme has for `key`: the pack's, then the built-in ones. */
export function lines(theme, key) {
  const mine = PACK[theme]?.[key];
  const base = VOICES[theme]?.[key];
  if (typeof mine === "string") return [mine];
  return [...(mine || []), ...[].concat(base ?? [])];
}

/** Fill "{name}" style slots. */
function fill(text, vars) {
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** The theme's line for `key`, or `fallback` when the theme has no voice for it. */
export function say(theme, key, fallback, vars = {}) {
  const mine = PACK[theme]?.[key];
  const v = typeof mine === "string" ? mine : VOICES[theme]?.[key];
  return typeof v === "string" ? fill(v, vars) : fallback == null ? fallback : fill(fallback, vars);
}

/** One line from the theme's `key` pool, chosen by `seed` in [0, 1); null if none. */
export function pick(theme, key, seed) {
  const pool = lines(theme, key);
  if (pool.length === 0) return null;
  return pool[Math.min(pool.length - 1, Math.floor(seed * pool.length))];
}

/** The current theme, re-rendering the caller when the admin switches themes. */
export function useThemeName() {
  return useSyncExternalStore(onThemeChange, currentTheme, () => "classic");
}

/** { theme, say(key, fallback, vars), pick(key, seed) } bound to the current theme. */
export function useVoice() {
  const theme = useThemeName();
  useSyncExternalStore(onPackChange, () => packVersion, () => 0); // re-render when a pack arrives
  return {
    theme,
    say: (key, fallback, vars) => say(theme, key, fallback, vars),
    pick: (key, seed) => pick(theme, key, seed),
  };
}
